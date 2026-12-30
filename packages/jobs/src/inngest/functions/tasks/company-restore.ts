// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { MIGRATION_INTEGRATION_PREFIX } from "@carbon/database/migration-batch";
import {
  CHANGE_LOGGED_TABLES,
  REALTIME_TABLES
} from "@carbon/database/realtime-tables";
import { requireBackupsEntitlement } from "@carbon/ee/backups.server";
import type { Events } from "@carbon/lib/events";
import { getLogger } from "@carbon/logger";
import { chunkArray } from "@carbon/utils/arrays";
import { NonRetriableError, staticSchema } from "inngest";
import { sql } from "kysely";
import { clearCompanyAccessCaches } from "../../../backups/access-cache";
import {
  assertBankRegisterCurrency,
  ensureBankingDefaults
} from "../../../backups/banking";
import {
  groupConflictClause,
  rebuildDerivedGroups
} from "../../../backups/derived-groups";
import { openMissingJobPauses } from "../../../backups/derived-job-pauses";
import {
  refreshReceiptInspectionStatuses,
  restoreZeroCostJobReceipts
} from "../../../backups/derived-receipts";
import { applyTableRenames } from "../../../backups/renames";
import { removeBucketPrefix } from "../../../backups/storage";
import { getJobDatabaseClient, type JobDatabase } from "../../../db";
import { inngest } from "../../client";
import type { Catalog, CompanyBackup, JobProgress } from "./company-backup";
import {
  assertBackupImportable,
  assertWipeSafe,
  backupAssetsDir,
  backupDir,
  backupNameFromSource,
  bindValue,
  canSetReplicationRole,
  deleteDanglingRows,
  ExportScopeViolationError,
  getCompanyTableCatalog,
  isUserScopedIdentityTable,
  RESTORE_INTEGRATION,
  readBackup,
  restoreAssetsFromBackup,
  type ScopeViolation,
  SECRET_TABLES,
  selectWipeableTables,
  throttleProgress,
  withMigrationMappingsOnly,
  wipeScopedData,
  writeBackupManifest
} from "./company-backup";
import {
  assertReferentiallyClosed,
  buildIdMaps,
  buildRowTransforms,
  loadSubstrateIds
} from "./company-backup.transforms";
import { buildCompanyBackup } from "./company-export";

const INSERT_CHUNK_SIZE = 200;

const log = getLogger("jobs", "company-restore");

type ServiceRole = ReturnType<typeof getCarbonServiceRole>;

/** What a restore step reports to: the Inngest step's logger. */
type Logger = Record<"info" | "warn" | "error", (...args: unknown[]) => void>;

/**
 * Wipe the company's restorable tables and reload them from `backup`. Two modes:
 * - `remap=false` (own backup / snapshot): ids and scope already belong to this
 *   company, so rows load verbatim.
 * - `remap=true` (foreign backup): the data belongs to another company, so every
 *   id is remapped and companyId/group/FKs are re-stamped onto this company —
 *   including the chart of accounts (group-scoped), which is why `includeGroup`
 *   is set for foreign restores.
 * Runs in one transaction with FK enforcement relaxed when possible.
 *
 * Exported: `company-template.ts` is a second caller — a demo template's revert
 * reloads its pre-apply snapshot through exactly this path.
 */
export async function wipeAndLoad(
  db: JobDatabase,
  catalog: Catalog,
  sourceBackup: CompanyBackup,
  opts: {
    companyId: string;
    userId: string;
    remap: boolean;
    includeGroup: boolean;
    targetGroupId: string | null;
    /** Target substrate ids (global rows the backup omits); only consulted on a
     *  remap (foreign/template) load so a FK into a seeded global row is kept
     *  verbatim instead of treated as a dangling gap. */
    substrateIds?: Map<string, Set<unknown>>;
    /** Live phase progress (`wipe` then `load`). Throttled by the caller. */
    onProgress?: (p: JobProgress) => Promise<void>;
  }
): Promise<{ rows: number; idRewrite: Map<string, string> }> {
  const {
    companyId,
    userId,
    remap,
    includeGroup,
    targetGroupId,
    substrateIds,
    onProgress
  } = opts;

  const backup = withMigrationMappingsOnly(sourceBackup, companyId);
  // Refuse if the schema would let a kept row dangle once we wipe (drift guard).
  const safe = assertWipeSafe(catalog);
  if (!safe.ok) {
    throw new Error(`Restore is unsafe for this schema: ${safe.reason}.`);
  }

  // Wipe every restorable table (so tables empty in the backup end up empty);
  // reload only those the backup actually has rows for. On a foreign restore the
  // wipe set also includes user-scoped identity tables (so their stale rows can't
  // dangle at remapped parents — cascade won't clear them under replica mode), but
  // they are NEVER reloaded: their source rows belong to the source's users.
  const byName = new Map(catalog.tables.map((t) => [t.name, t]));
  const wipeTables = selectWipeableTables(catalog, { includeGroup });
  const loadTables = wipeTables.filter(
    (t) =>
      !SECRET_TABLES.includes(t.name) &&
      !(remap && isUserScopedIdentityTable(t)) &&
      (backup.data[t.name]?.length ?? 0) > 0
  );
  const mappings = byName.get("externalIntegrationMapping");
  if (mappings && backup.data.externalIntegrationMapping?.length)
    loadTables.push(mappings);
  const backupColumns = new Map(
    backup.manifest.tables.map((t) => [t.name, new Set(t.columns)])
  );

  // Foreign: assign a fresh id to every id-bearing row up front so FKs (and the
  // ids embedded in storage paths) can be rewritten in a single pass. See
  // `buildIdMaps` for what qualifies and why.
  const keptEmployeeTypes = remap
    ? await db
        .selectFrom("employeeType")
        .select(["id", "name"])
        .where("companyId", "=", companyId)
        .execute()
    : [];
  const idMaps = remap
    ? buildIdMaps(loadTables, backup.data, {
        source: backup.manifest.sourceCompanyId,
        target: companyId,
        employeeTypeIdsByName: new Map(
          keptEmployeeTypes.map((t) => [t.name, t.id])
        )
      })
    : new Map<string, Map<string, string>>();
  const idRewrite = new Map<string, string>();
  if (remap) {
    for (const map of idMaps.values()) {
      for (const [oldId, newId] of map) idRewrite.set(oldId, newId);
    }
  }

  const replicaMode = await canSetReplicationRole(db);
  let inserted = 0;

  await db.transaction().execute(async (trx) => {
    await assertBankRegisterCurrency(trx, companyId, backup.data.bankAccount);
    if (replicaMode) {
      await sql`SET LOCAL session_replication_role = 'replica'`.execute(trx);
    }
    await sql`SET LOCAL app.inspection_release = 'on'`.execute(trx);
    // The triggers that fill a document line's part number display choice
    // leave a backup's values as they are, also when replica mode is off.
    await sql`SET LOCAL app.backup_load = 'on'`.execute(trx);

    // The company's groups before the wipe: memberships survive an own
    // restore, and any left pointing at a group that doesn't come back go.
    const wipedGroups = await trx
      .selectFrom("group")
      .select("id")
      .where("companyId", "=", companyId)
      .execute();

    await onProgress?.({ phase: "wipe", done: 0, total: wipeTables.length });
    // Consent stays live. A removed binding must release its provider account ID.
    await trx
      .deleteFrom("externalIntegrationMapping")
      .where("companyId", "=", companyId)
      .where((eb) =>
        eb.or([
          eb("integration", "like", `${MIGRATION_INTEGRATION_PREFIX}%`),
          eb("entityType", "=", "bankFeed")
        ])
      )
      .execute();
    await wipeScopedData(
      trx,
      wipeTables,
      byName,
      { companyId, companyGroupId: targetGroupId },
      onProgress
        ? (done, total) => onProgress({ phase: "wipe", done, total })
        : undefined
    );

    for (let t = 0; t < loadTables.length; t++) {
      const table = loadTables[t]!;
      const backupCols =
        backupColumns.get(table.name) ??
        new Set(Object.keys(backup.data[table.name]![0] ?? {}));
      const columns = table.columns.filter(
        (c) => !c.isGenerated && backupCols.has(c.name)
      );
      if (columns.length === 0) continue;

      // Hot path. Plain indexed loops (no per-row `forEach` closure), packed
      // output array, and `out` keys assigned in a fixed column order so every
      // row of a table shares one hidden class. Own restore skips transforms
      // entirely (verbatim copy) — that call site would otherwise be megamorphic
      // across the per-column closures.
      const sourceRows = backup.data[table.name]!;
      const colCount = columns.length;
      const rows: Record<string, unknown>[] = [];
      if (remap) {
        const transforms = buildRowTransforms(table, columns, {
          remap,
          companyId,
          userId,
          targetGroupId,
          sourceCompanyId: backup.manifest.sourceCompanyId,
          idMaps,
          idRewrite,
          substrateIds
        });
        for (let r = 0; r < sourceRows.length; r++) {
          const row = sourceRows[r]!;
          const out: Record<string, unknown> = {};
          for (let c = 0; c < colCount; c++) {
            out[columns[c]!.name] = transforms[c]!(row[columns[c]!.name]);
          }
          rows.push(out);
        }
      } else {
        for (let r = 0; r < sourceRows.length; r++) {
          const row = sourceRows[r]!;
          const out: Record<string, unknown> = {};
          for (let c = 0; c < colCount; c++) {
            const name = columns[c]!.name;
            out[name] = row[name];
          }
          rows.push(out);
        }
      }

      for (const batch of chunkArray(rows, INSERT_CHUNK_SIZE)) {
        await sql`
          INSERT INTO ${sql.id(table.name)}
            (${sql.join(columns.map((c) => sql.id(c.name)))})
          VALUES ${sql.join(
            batch.map(
              (row) =>
                sql`(${sql.join(
                  columns.map((c) => sql`${bindValue(row[c.name], c)}`)
                )})`
            )
          )}${groupConflictClause(table.name)}
        `.execute(trx);
      }
      inserted += rows.length;
      await onProgress?.({
        phase: "load",
        done: t + 1,
        total: loadTables.length
      });
    }

    // Kept identity rows whose parent the wipe removed (replica mode skipped the
    // cascade) would fail every later export. A foreign restore already wiped them.
    if (!remap) {
      const dangling = await deleteDanglingRows(
        trx,
        catalog.tables.filter(
          (t) => isUserScopedIdentityTable(t) && t.scopeColumn === "companyId"
        ),
        byName,
        companyId,
        targetGroupId
      );
      if (dangling.length > 0) {
        log.warning(
          "Restore: removed identity rows left dangling by the wipe",
          {
            companyId,
            deleted: dangling
          }
        );
      }
    }

    await rebuildDerivedGroups(
      trx,
      companyId,
      wipedGroups.map((g) => g.id)
    );
    await refreshReceiptInspectionStatuses(trx, companyId);
    await restoreZeroCostJobReceipts(trx, companyId);
    await openMissingJobPauses(trx, companyId);
    await ensureBankingDefaults(trx, companyId);

    // Every list an open client keeps a copy of has just been replaced. With
    // triggers off nothing logged that, so say it here: a null row id tells
    // the client to read the whole table again.
    await trx
      .insertInto("tableChange")
      .values(
        CHANGE_LOGGED_TABLES.map((table) => ({ companyId, table, rowId: null }))
      )
      .execute();

    // The log only answers a client that asks, and an open tab asks when a
    // broadcast tells it to. With triggers off none was sent: after a template
    // was reverted, a tab kept the reverted parts in its pickers for up to an
    // hour, and creating a job with one of them failed. Say on every table's
    // topic that it changed in bulk (null ids): a list reads the log again and
    // a page reloads. Sent with the transaction, so nothing hears of a restore
    // that rolled back.
    const realtime = await sql<{ present: boolean }>`
      SELECT to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL AS present
    `.execute(trx);
    if (realtime.rows[0]?.present) {
      await sql`
        SELECT realtime.send(
          jsonb_build_object('table', t, 'op', 'UPDATE', 'ids', NULL, 'parents', NULL),
          'UPDATE',
          'company:' || ${companyId} || ':' || t,
          true
        )
        FROM unnest(${[...REALTIME_TABLES]}::text[]) AS t
      `.execute(trx);
    }
  });

  // Access rows are kept, but the app's cached claims must not outlive the
  // data they were read next to.
  await clearCompanyAccessCaches(db, companyId);

  return { rows: inserted, idRewrite };
}

type RestoreStatus = "running" | "ready" | "failed" | "reverting";
type RestoreMeta = {
  restoreRunId: string;
  status: RestoreStatus;
  snapshotPath?: string | null;
  rows?: number;
  label?: string | null;
  error?: string | null;
  /** ISO timestamp of the first heartbeat — the UI shows elapsed time from it. */
  startedAt?: string;
  /** Current phase + done/total; updated as the run progresses (throttled). */
  progress?: JobProgress;
  /** True when the restored backup came from another company (its rows were
   *  re-stamped onto this one). */
  foreign?: boolean;
  /** True when the run touched group-scoped data (chart of accounts, currencies,
   *  dimensions) — only when this company is its group's sole member. A revert
   *  must wipe + reload the same scope. */
  includeGroup?: boolean;
  /** The backup being restored + file choice — kept so a recovery action can
   *  restart the same restore. */
  filePath?: string;
  includeStorage?: "none" | "all";
  /** Set when the pre-restore snapshot refused because the LIVE data has rows
   *  whose NOT-NULL FK escapes company scope. */
  reason?: "scope-violations";
  /** Per FK EDGE — the breakdown, never summable into a row count. */
  violations?: ScopeViolation[];
  /** DISTINCT rows involved, per table — what the user is told. */
  violationRowsByTable?: Array<{ table: string; rows: number }>;
};

/** Exported: also used by `company-template.ts` when reverting a demo template. */
export async function getCompanyGroupId(
  client: ServiceRole,
  companyId: string
): Promise<string | null> {
  const company = await client
    .from("company")
    .select("companyGroupId")
    .eq("id", companyId)
    .single();
  if (company.error) throw new Error(company.error.message);
  return company.data?.companyGroupId ?? null;
}

/**
 * Which scope a wipe-and-load should cover for this company. Group-scoped data
 * (chart of accounts, currencies, dimensions) is shared by every company in the
 * group, so we only wipe/reload it when this company is the group's SOLE member —
 * then the group is effectively this company's. In a multi-company group it is
 * left untouched and managed at the group level.
 *
 * Exported: shared by the restore path and the demo-template path so the two can
 * never disagree about what a revert is allowed to touch.
 */
export async function resolveRestoreScope(
  client: ServiceRole,
  companyId: string
): Promise<{ targetGroupId: string | null; includeGroup: boolean }> {
  const targetGroupId = await getCompanyGroupId(client, companyId);
  const groupCompanyCount = targetGroupId
    ? ((
        await client
          .from("company")
          .select("id", { count: "exact", head: true })
          .eq("companyGroupId", targetGroupId)
      ).count ?? 1)
    : 0;
  return { targetGroupId, includeGroup: groupCompanyCount === 1 };
}

async function readRestoreMarker(
  client: ServiceRole,
  companyId: string,
  restoreRunId: string
): Promise<{ id: string; metadata: RestoreMeta } | null> {
  const marker = await client
    .from("externalIntegrationMapping")
    .select("id, metadata")
    .eq("integration", RESTORE_INTEGRATION)
    .eq("companyId", companyId)
    .filter("metadata->>restoreRunId", "eq", restoreRunId)
    .maybeSingle();
  // An unread marker is not an absent one: read as absent, a retry would
  // snapshot the restored data over the pre-restore copy.
  if (marker.error) {
    throw new Error(
      `Failed to read the restore marker: ${marker.error.message}`
    );
  }
  if (!marker.data) return null;
  return {
    id: marker.data.id,
    metadata: (marker.data.metadata ?? {}) as RestoreMeta
  };
}

/**
 * Upsert the restore marker, merging `patch` into its metadata. The marker is
 * the single source of truth for the restore's lifecycle — the status route and
 * the UI read `metadata.status` (running → ready, or failed with an error).
 */
async function writeRestoreMarker(
  client: ServiceRole,
  args: {
    companyId: string;
    restoreRunId: string;
    patch: Partial<RestoreMeta>;
    /** Required only when the marker doesn't exist yet (first write). */
    userId?: string;
  }
): Promise<void> {
  const { companyId, userId, restoreRunId, patch } = args;
  const existing = await readRestoreMarker(client, companyId, restoreRunId);
  const metadata: RestoreMeta = {
    restoreRunId,
    status: "running",
    ...existing?.metadata,
    ...patch
  };

  const written = existing
    ? await client
        .from("externalIntegrationMapping")
        .update({
          metadata,
          externalId: metadata.snapshotPath ?? ""
        })
        .eq("id", existing.id)
        .eq("companyId", companyId)
    : await client.from("externalIntegrationMapping").insert({
        entityType: "restore",
        entityId: restoreRunId,
        integration: RESTORE_INTEGRATION,
        externalId: metadata.snapshotPath ?? "",
        metadata,
        companyId,
        createdBy: userId ?? ""
      });
  // The marker holds the snapshot path a revert needs: a lost write must stop
  // the restore before the wipe, not be found out at revert time.
  if (written.error) {
    throw new Error(
      `Failed to record the restore's state: ${written.error.message}`
    );
  }
}

/** A terminal "failed" write from an error path: never hides the error itself. */
async function markRestoreFailed(
  client: ServiceRole,
  args: Parameters<typeof writeRestoreMarker>[1]
): Promise<void> {
  try {
    await writeRestoreMarker(client, args);
  } catch (markerErr) {
    log.error("Failed to mark the restore failed", {
      restoreRunId: args.restoreRunId,
      error: markerErr
    });
  }
}

// The marker write is a separate connection, so this is safe to call inside the
// wipe+load transaction.
function makeProgressReporter(
  client: ServiceRole,
  companyId: string,
  restoreRunId: string
): (p: JobProgress) => Promise<void> {
  // Progress is a nicety: a failed write is logged, never fails the restore.
  return throttleProgress((progress) =>
    writeRestoreMarker(client, {
      companyId,
      restoreRunId,
      patch: { progress }
    }).catch((err) =>
      log.warning("Failed to record restore progress", {
        restoreRunId,
        error: err
      })
    )
  );
}

async function deleteRestoreMarker(
  client: ServiceRole,
  companyId: string,
  restoreRunId: string
): Promise<void> {
  await client
    .from("externalIntegrationMapping")
    .delete()
    .eq("integration", RESTORE_INTEGRATION)
    .eq("companyId", companyId)
    .filter("metadata->>restoreRunId", "eq", restoreRunId);
}

/**
 * In-place restore. Snapshots the company's current state to a hidden
 * `_pre-restore` file, wipes the company's data, then loads the backup. A
 * marker row records the snapshot path so the restore can be kept or reverted.
 */
/** Replaces the company's data with a backup in place, after snapshotting
 *  it so a revert can undo it. Idempotent: a run already applied is skipped. */
export async function restoreCompanyFromBackup(
  {
    companyId,
    userId,
    filePath,
    restoreRunId,
    label,
    includeStorage
  }: {
    companyId: string;
    userId: string;
    filePath: string;
    restoreRunId: string;
    label?: string | null;
    includeStorage: "none" | "all";
  },
  logger: Logger
) {
  const client = getCarbonServiceRole();
  const db = getJobDatabaseClient();

  // Idempotency — a retry after the run already reached a terminal state
  // must not wipe again.
  const existing = await readRestoreMarker(client, companyId, restoreRunId);
  if (existing && existing.metadata.status === "ready") {
    logger.info("Restore already applied, skipping", { restoreRunId });
    return { restoreRunId, skipped: true };
  }

  // Marker exists from the first heartbeat onward, so the UI can tell
  // "running" from "failed" rather than inferring from absence.
  await writeRestoreMarker(client, {
    companyId,
    userId,
    restoreRunId,
    patch: {
      status: "running",
      label: label ?? null,
      filePath,
      includeStorage,
      startedAt: existing?.metadata.startedAt ?? new Date().toISOString()
    }
  });
  const report = makeProgressReporter(client, companyId, restoreRunId);

  try {
    const name = backupNameFromSource(filePath);
    const raw = await readBackup(client, companyId, name);
    const { targetGroupId, includeGroup } = await resolveRestoreScope(
      client,
      companyId
    );

    // A backup from ANOTHER company must re-stamp the chart of accounts onto
    // this group, so it's only allowed when the group is this company's alone.
    const foreign = raw.manifest.sourceCompanyId !== companyId;
    if (foreign && !includeGroup) {
      throw new Error(
        !targetGroupId
          ? "This backup is from a different company and carries a chart of " +
              "accounts, but this company has no group to receive it."
          : "This backup belongs to a different company. Restoring it " +
              "replaces shared data (chart of accounts) used by the other " +
              "companies in this group, so it's only allowed in a " +
              "single-company environment."
      );
    }

    const catalog = await getCompanyTableCatalog(db);
    // Move renamed tables onto their current names BEFORE the gate, so the
    // gate, the closure preflight and the load all agree on what this backup
    // contains. An unmapped missing table survives this and the gate refuses it.
    const backup = applyTableRenames(catalog, raw);
    const compatibility = assertBackupImportable(catalog, backup);
    if (!compatibility.ok) {
      throw new Error(
        `This backup can't be restored: ${compatibility.reason}.`
      );
    }

    // Referential-closure preflight — BEFORE the snapshot/wipe so a backup
    // that would dangle a NOT-NULL FK fails with the complete list of gaps
    // and leaves the company's data untouched, rather than throwing on the
    // first bad row partway through the load. A company row's FK into shared
    // substrate (global `material*`/currency rows the backup omits) is not a
    // gap when the row exists in THIS target's seed — loadSubstrateIds probes
    // the live target for exactly those ids so the guard doesn't false-flag
    // them, while still catching a ref present in neither backup nor target.
    const substrateIds = await loadSubstrateIds(db, catalog, backup.data);
    const closure = assertReferentiallyClosed(catalog, backup, substrateIds);
    if (!closure.ok) {
      throw new Error(`This backup can't be restored: ${closure.reason}`);
    }

    // 1. Snapshot current state (incl. storage) so a revert can undo this.
    //    IDEMPOTENT: if a prior attempt already recorded a snapshot, reuse
    //    it — never re-snapshot, or a retry after the wipe committed would
    //    capture the WIPED state and overwrite the real pre-restore copy.
    let snapshotPath = existing?.metadata.snapshotPath ?? undefined;
    if (!snapshotPath) {
      await report({ phase: "snapshot", done: 0, total: 1 });
      // buildCompanyBackup writes the snapshot's table files; the manifest is
      // written last (its presence marks the snapshot complete). The marker
      // stores the folder name.
      snapshotPath = `_pre-restore-${restoreRunId}`;
      const snapshot = await buildCompanyBackup(client, db, {
        companyId,
        userId,
        label: `Pre-restore ${restoreRunId}`,
        includeStorage: "all",
        name: snapshotPath
      });
      await writeBackupManifest(
        client,
        companyId,
        snapshotPath,
        snapshot.manifest
      );
      await writeRestoreMarker(client, {
        companyId,
        userId,
        restoreRunId,
        patch: { snapshotPath, foreign, includeGroup }
      });
      await report({ phase: "snapshot", done: 1, total: 1 });
    }

    // 2. Wipe + load (atomic). If this throws, the transaction rolls back —
    //    the company's data is untouched and the marker goes to "failed".
    //    Re-running on retry is safe: the wipe clears before the load, so a
    //    second pass produces the same result. Foreign backups remap ids +
    //    scope (and the group-scoped accounts).
    const { rows, idRewrite } = await wipeAndLoad(db, catalog, backup, {
      companyId,
      userId,
      remap: foreign,
      includeGroup,
      targetGroupId,
      substrateIds,
      onProgress: report
    });

    // 3. Files (best-effort, non-transactional) — copied BEFORE marking ready
    //    so the progress dialog only reports "complete" once the data AND the
    //    files are actually in place, never sooner. The data txn already
    //    committed above and the copy never throws (per-file warnings only),
    //    so a storage hiccup still can't flip a committed restore to "failed".
    //    A revert restores files from the snapshot.
    if (includeStorage === "all") {
      const fileCount =
        backup.manifest.storage?.filter((f) => f.included).length ?? 0;
      try {
        await report({ phase: "files", done: 0, total: fileCount });
        await restoreAssetsFromBackup(
          client,
          {
            files: backup.manifest.storage,
            srcBucket: companyId,
            srcPrefix: backupAssetsDir(name),
            sourceCompanyId: backup.manifest.sourceCompanyId,
            companyId,
            idRewrite
          },
          (done, total) => report({ phase: "files", done, total })
        );
      } catch (storageErr) {
        logger.warn("Restore: file restore failed (data is intact)", {
          restoreRunId,
          error: storageErr
        });
      }
    }

    // 4. Terminal: data committed and files copied — the run is fully done.
    await writeRestoreMarker(client, {
      companyId,
      userId,
      restoreRunId,
      patch: { status: "ready", rows }
    });

    logger.info("Company restore complete — pending keep/revert", {
      companyId,
      restoreRunId,
      rows,
      foreign,
      snapshotPath
    });
    return { restoreRunId, rows, snapshotPath };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markRestoreFailed(client, {
      companyId,
      userId,
      restoreRunId,
      patch: {
        status: "failed",
        error: message,
        ...(err instanceof ExportScopeViolationError
          ? {
              reason: "scope-violations",
              violations: err.violations,
              violationRowsByTable: err.rowsByTable
            }
          : {})
      }
    });
    logger.error("Company restore failed", {
      companyId,
      restoreRunId,
      error: message
    });
    // The snapshot guard's verdict is deterministic; a retry re-fails and
    // flickers the marker running → failed under the user's recovery button.
    if (err instanceof ExportScopeViolationError) {
      throw new NonRetriableError(message, { cause: err });
    }
    throw err;
  }
}

/** Keeps an in-place restore: drops its pre-restore snapshot and marker. */
export async function keepCompanyRestore(
  { companyId, restoreRunId }: { companyId: string; restoreRunId: string },
  logger: Logger
) {
  const client = getCarbonServiceRole();
  const marker = await readRestoreMarker(client, companyId, restoreRunId);
  const snapshotPath = marker?.metadata.snapshotPath;

  if (snapshotPath) {
    await removeBucketPrefix(client, companyId, backupDir(snapshotPath));
  }
  await deleteRestoreMarker(client, companyId, restoreRunId);

  logger.info("Company restore kept", { companyId, restoreRunId });
  return { restoreRunId, kept: true };
}

/** Undoes an in-place restore: wipes again and reloads the pre-restore
 *  snapshot, then drops it and the marker. */
export async function revertCompanyRestore(
  { companyId, restoreRunId }: { companyId: string; restoreRunId: string },
  logger: Logger
) {
  const client = getCarbonServiceRole();
  const db = getJobDatabaseClient();

  const marker = await readRestoreMarker(client, companyId, restoreRunId);
  const snapshotPath = marker?.metadata.snapshotPath;
  if (!snapshotPath) {
    logger.info("Nothing to revert — no snapshot on marker", {
      restoreRunId
    });
    return { restoreRunId, reverted: false };
  }

  // Flag the run as reverting so the progress modal can show it live.
  await writeRestoreMarker(client, {
    companyId,
    restoreRunId,
    patch: { status: "reverting", startedAt: new Date().toISOString() }
  });
  const report = makeProgressReporter(client, companyId, restoreRunId);

  try {
    // The snapshot is THIS company's own pre-restore data — ids and scope
    // already belong here, so it loads verbatim (no remap, no ownership
    // check). Wipe + reload the SAME scope the forward restore touched so the
    // undo is exact — including group data (chart of accounts) when the
    // forward run covered it.
    const rawSnapshot = await readBackup(client, companyId, snapshotPath);
    const targetGroupId = await getCompanyGroupId(client, companyId);
    const catalog = await getCompanyTableCatalog(db);
    // A snapshot predates any migration deployed since the restore it undoes.
    const snapshot = applyTableRenames(catalog, rawSnapshot);
    const { rows, idRewrite } = await wipeAndLoad(db, catalog, snapshot, {
      companyId,
      userId: "",
      remap: false,
      includeGroup: marker?.metadata.includeGroup ?? false,
      targetGroupId,
      onProgress: report
    });
    const fileCount =
      snapshot.manifest.storage?.filter((f) => f.included).length ?? 0;
    await report({ phase: "files", done: 0, total: fileCount });
    await restoreAssetsFromBackup(
      client,
      {
        files: snapshot.manifest.storage,
        srcBucket: companyId,
        srcPrefix: backupAssetsDir(snapshotPath),
        sourceCompanyId: companyId,
        companyId,
        idRewrite
      },
      (done, total) => report({ phase: "files", done, total })
    );

    await removeBucketPrefix(client, companyId, backupDir(snapshotPath));
    await deleteRestoreMarker(client, companyId, restoreRunId);

    logger.info("Company restore reverted", {
      companyId,
      restoreRunId,
      rows
    });
    return { restoreRunId, reverted: true, rows };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Leave the marker (with the snapshot still set) so the user can retry
    // the revert; surface the failure.
    await markRestoreFailed(client, {
      companyId,
      restoreRunId,
      patch: { status: "failed", error: `Revert failed: ${message}` }
    });
    logger.error("Company restore revert failed", {
      companyId,
      restoreRunId,
      error: message
    });
    throw err;
  }
}

export const companyRestoreFunction = inngest.createFunction(
  {
    id: "company-restore",
    retries: 1,
    concurrency: {
      // Shared across restore/finalize/revert (env scope + common key) so the
      // three never run concurrently for the same company.
      key: "'company-restore-' + event.data.companyId",
      scope: "env",
      limit: 1
    },
    triggers: {
      event: "carbon/company-restore",
      schema: staticSchema<Events["carbon/company-restore"]["data"]>()
    }
  },
  async ({ event, step, logger }) => {
    await requireBackupsEntitlement(event.data.companyId);

    return await step.run("restore-company", () =>
      restoreCompanyFromBackup(event.data, logger)
    );
  }
);

/** Keep an in-place restore — delete the pre-restore snapshot + marker. */
export const companyRestoreFinalizeFunction = inngest.createFunction(
  {
    id: "company-restore-finalize",
    retries: 1,
    concurrency: {
      // Shared across restore/finalize/revert (env scope + common key) so the
      // three never run concurrently for the same company.
      key: "'company-restore-' + event.data.companyId",
      scope: "env",
      limit: 1
    },
    triggers: {
      event: "carbon/company-restore-finalize",
      schema: staticSchema<Events["carbon/company-restore-finalize"]["data"]>()
    }
  },
  async ({ event, step, logger }) => {
    // No entitlement gate here: finalize only RESOLVES an already-started (and
    // already-gated) restore. If BACKUPS lapsed while the restore sat "ready",
    // gating this would strand it — marker stuck "ready", snapshot orphaned,
    // with no recovery path (retries: 1). The lock is on companyRestoreFunction.
    return await step.run("finalize-restore", () =>
      keepCompanyRestore(event.data, logger)
    );
  }
);

/** Undo an in-place restore — wipe again and reload the pre-restore snapshot. */
export const companyRestoreRevertFunction = inngest.createFunction(
  {
    id: "company-restore-revert",
    retries: 1,
    concurrency: {
      // Shared across restore/finalize/revert (env scope + common key) so the
      // three never run concurrently for the same company.
      key: "'company-restore-' + event.data.companyId",
      scope: "env",
      limit: 1
    },
    triggers: {
      event: "carbon/company-restore-revert",
      schema: staticSchema<Events["carbon/company-restore-revert"]["data"]>()
    }
  },
  async ({ event, step, logger }) => {
    // No entitlement gate here (see finalize): revert must always be able to
    // undo a pending restore and return the pre-restore snapshot, even if
    // BACKUPS lapsed while it sat "ready" — blocking it would strand the company
    // mid-restore. The lock is on companyRestoreFunction (the start).
    return await step.run("revert-restore", () =>
      revertCompanyRestore(event.data, logger)
    );
  }
);
