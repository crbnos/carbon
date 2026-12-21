// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type {
  SnapshotFieldEntry,
  TableConfig
} from "@carbon/database/audit.config";
import {
  getAuditableTableNames,
  getCreateFields,
  getEntityConfigsForTable,
  getSnapshotFields,
  isAuditableTable,
  isChildTable,
  isExtensionTable,
  isIndirectTable,
  isRootTable
} from "@carbon/database/audit.config";
import type {
  AuditDiff,
  CreateAuditLogEntry
} from "@carbon/database/audit.types";
import { getLogger } from "@carbon/logger";
import { groupBy } from "@carbon/utils/object";
import { NonRetriableError } from "inngest";
import { z } from "zod";
import { inngest } from "../../client";
import { computeCreateDiff, computeDiff } from "./diff";
import type { FkMap, FkMapRow, SnapshotSpec } from "./fk-snapshots";
import { parseFkMapRows, resolveSnapshotSpec } from "./fk-snapshots";

const log = getLogger("jobs", "audit");

const AuditRecordSchema = z.object({
  event: z.object({
    table: z.string(),
    operation: z.enum(["INSERT", "UPDATE", "DELETE", "TRUNCATE"]),
    recordId: z.string(),
    new: z.record(z.string(), z.any()).nullable(),
    old: z.record(z.string(), z.any()).nullable(),
    timestamp: z.string()
  }),
  companyId: z.string(),
  actorId: z.string().nullish(),
  handlerConfig: z.record(z.string(), z.any())
});

const AuditPayloadSchema = z.object({
  records: z.array(AuditRecordSchema)
});

export type AuditPayload = z.infer<typeof AuditPayloadSchema>;

type AuditRecord = AuditPayload["records"][number];

type AuditRpcClient = {
  rpc(
    fn: "insert_audit_log_batch",
    params: { p_company_id: string; p_entries: object[] }
  ): Promise<{ data: number | null; error: any }>;
};

/** A read the entries need failed: retried, where a bad record is skipped. */
class AuditReadError extends Error {}

/**
 * Writes the audit entries of one company's changes, in one insert. A failed
 * read or write throws, so the step runs again: an entry is only ever skipped
 * for what the record says.
 */
export async function writeCompanyAudit(
  client: ReturnType<typeof getCarbonServiceRole>,
  companyId: string,
  records: AuditRecord[]
) {
  const stepResults = { inserted: 0, skipped: 0, failed: 0 };

  const company = await client
    .from("company")
    .select("auditLogEnabled")
    .eq("id", companyId)
    .maybeSingle();
  if (company.error) {
    throw new Error("Failed to read the company", { cause: company.error });
  }

  if (!company.data?.auditLogEnabled) {
    log.info("Skipping records: audit logging is disabled", {
      count: records.length,
      companyId
    });
    stepResults.skipped += records.length;
    return stepResults;
  }

  const entries: CreateAuditLogEntry[] = [];

  for (const record of records) {
    const tableName = record.event.table;

    if (!isAuditableTable(tableName)) {
      log.info("Skipping a table that is not auditable", {
        tableName
      });
      stepResults.skipped++;
      continue;
    }

    if (record.event.operation === "TRUNCATE") {
      log.info("Skipping a TRUNCATE, which is not meaningful", {
        tableName
      });
      stepResults.skipped++;
      continue;
    }

    try {
      const actorId =
        record.actorId ??
        record.event.new?.updatedBy ??
        record.event.new?.createdBy ??
        record.event.old?.updatedBy ??
        record.event.old?.createdBy;

      let diff: AuditDiff | null = null;
      if (
        record.event.operation === "UPDATE" &&
        record.event.old &&
        record.event.new
      ) {
        diff = computeDiff(
          record.event.old as Record<string, unknown>,
          record.event.new as Record<string, unknown>
        );

        if (!diff) {
          log.info("Skipping an UPDATE with no meaningful diff", {
            tableName,
            recordId: record.event.recordId,
            companyId
          });
          stepResults.skipped++;
          continue;
        }
      }

      const operation = record.event
        .operation as CreateAuditLogEntry["operation"];
      const entryActorId = (actorId as string) ?? null;
      const entryMetadata = record.handlerConfig.metadata ?? null;

      const entityConfigs = getEntityConfigsForTable(tableName);

      if (entityConfigs.length === 0) {
        log.info("Skipping a table with no entity config", {
          tableName
        });
        stepResults.skipped++;
        continue;
      }

      let entriesCreatedForRecord = 0;

      for (const entityEntry of entityConfigs) {
        const { entityType, tableConfig } = entityEntry;

        // An extension row is created with its parent (1:1), so its
        // INSERT would only repeat the parent's "Created". Every other
        // INSERT is logged: adding a line is part of a document's history.
        if (
          record.event.operation === "INSERT" &&
          isExtensionTable(tableConfig)
        ) {
          log.info("Skipping an INSERT on an extension table", {
            tableName,
            entityType
          });
          continue;
        }

        const effectiveDiff =
          record.event.operation === "INSERT" && record.event.new
            ? computeCreateDiff(
                record.event.new as Record<string, unknown>,
                getCreateFields(tableConfig)
              )
            : diff;

        if (isRootTable(tableConfig)) {
          entries.push({
            tableName,
            entityType,
            entityId: record.event.recordId,
            recordId: record.event.recordId,
            operation,
            actorId: entryActorId,
            diff: effectiveDiff,
            metadata: entryMetadata,
            createdAt: record.event.timestamp
          });
          entriesCreatedForRecord++;
        } else if (isExtensionTable(tableConfig)) {
          entries.push({
            tableName,
            entityType,
            entityId: record.event.recordId,
            recordId: record.event.recordId,
            operation,
            actorId: entryActorId,
            diff: effectiveDiff,
            metadata: entryMetadata,
            createdAt: record.event.timestamp
          });
          entriesCreatedForRecord++;
        } else if (isChildTable(tableConfig)) {
          const recordData = record.event.new ?? record.event.old;
          const columns = (
            Array.isArray(tableConfig.entityIdColumn)
              ? tableConfig.entityIdColumn
              : [tableConfig.entityIdColumn]
          ) as readonly string[];
          // One entry per distinct parent the row names.
          const entityIds = [
            ...new Set(
              columns
                .map((column) => recordData?.[column])
                .filter((value) => value !== null && value !== undefined)
                .map(String)
            )
          ];

          if (entityIds.length === 0) {
            log.warning("Skipping a record: could not resolve its entity ID", {
              columns,
              tableName,
              recordId: record.event.recordId,
              companyId
            });
            continue;
          }

          for (const entityId of entityIds) {
            entries.push({
              tableName,
              entityType,
              entityId,
              recordId: record.event.recordId,
              operation,
              actorId: entryActorId,
              diff: effectiveDiff,
              metadata: entryMetadata,
              createdAt: record.event.timestamp
            });
            entriesCreatedForRecord++;
          }
        } else if (isIndirectTable(tableConfig)) {
          const { junction, fk, entityIdColumn } = tableConfig.resolve;

          const junctionRead = await (client as any)
            .from(junction)
            .select(entityIdColumn)
            .eq(fk, record.event.recordId)
            .limit(1)
            .maybeSingle();

          if (junctionRead.error) {
            throw new AuditReadError("Failed to read a record's parent", {
              cause: junctionRead.error
            });
          }
          const row = junctionRead.data as Record<string, unknown> | null;
          if (row && row[entityIdColumn]) {
            entries.push({
              tableName,
              entityType,
              entityId: String(row[entityIdColumn]),
              recordId: record.event.recordId,
              operation,
              actorId: entryActorId,
              diff: effectiveDiff,
              metadata: entryMetadata,
              createdAt: record.event.timestamp
            });
            entriesCreatedForRecord++;
          } else {
            log.info(
              "Skipping a record: no parent entity found via the junction",
              {
                junction,
                tableName,
                recordId: record.event.recordId,
                entityType,
                companyId
              }
            );
          }
        }
      }

      if (entriesCreatedForRecord === 0) {
        log.warning("Skipping a record: could not resolve any entity", {
          tableName,
          recordId: record.event.recordId,
          companyId
        });
        stepResults.skipped++;
      }
    } catch (error) {
      if (error instanceof AuditReadError) throw error;
      log.error("Failed to process audit record", {
        error,
        record
      });
      stepResults.failed++;
    }
  }

  // Snapshot FK target display values into each diff before insert.
  // Frozen at write time — renames/deletes of the FK target do not
  // rewrite history.
  await applyFkSnapshots(client, companyId, entries);

  // Batch insert entries using RPC
  if (entries.length > 0) {
    const { data: insertedCount, error } = await (
      client as unknown as AuditRpcClient
    ).rpc("insert_audit_log_batch", {
      p_company_id: companyId,
      p_entries: entries
    });

    if (error) {
      throw new Error("Failed to insert audit log entries", { cause: error });
    }
    stepResults.inserted += insertedCount ?? entries.length;
  }

  return stepResults;
}

type Step = { run<T>(id: string, work: () => Promise<T>): Promise<T> };

/**
 * Writes the entries of an event's records, a step per company. A company whose
 * step used up its retries does not stop the next one's; the run then fails.
 */
export async function writeAuditEvent(
  client: ReturnType<typeof getCarbonServiceRole>,
  records: AuditRecord[],
  step: Step
) {
  const results = { inserted: 0, skipped: 0, failed: 0 };
  const unwritten: string[] = [];

  const byCompany = groupBy(records, (r) => r.companyId);
  for (const [companyId, ofCompany] of Object.entries(byCompany) as [
    string,
    AuditRecord[]
  ][]) {
    if (!companyId || companyId === "undefined") {
      log.info("Skipping records with no companyId", {
        count: ofCompany.length
      });
      results.skipped += ofCompany.length;
      continue;
    }

    try {
      const companyResult = await step.run(`audit-${companyId}`, () =>
        writeCompanyAudit(client, companyId, ofCompany)
      );
      results.inserted += companyResult.inserted;
      results.skipped += companyResult.skipped;
      results.failed += companyResult.failed;
    } catch (error) {
      log.error("Audit entries were not written", {
        error,
        companyId,
        count: ofCompany.length
      });
      unwritten.push(companyId);
    }
  }

  if (unwritten.length > 0) {
    throw new NonRetriableError(
      `Audit entries were not written for ${unwritten.join(", ")}`
    );
  }
  return results;
}

export const auditFunction = inngest.createFunction(
  {
    id: "event-handler-audit",
    retries: 3,
    triggers: { event: "carbon/event-audit" }
  },
  async ({ event, step, logger }) => {
    const payload = AuditPayloadSchema.parse(event.data);

    logger.info("Processing audit log events", {
      count: payload.records.length
    });

    const results = await writeAuditEvent(
      getCarbonServiceRole(),
      payload.records,
      step as Step
    );

    logger.info("Audit function completed", results);

    return results;
  }
);

/**
 * FK topology of the audited tables, fetched once per process from the
 * `get_foreign_key_map` RPC (which reads pg_constraint). Cached forever:
 * schema only changes on deploys, which restart the worker. Failures are
 * not cached, so the next batch retries the fetch.
 */
let fkMapCache: FkMap | null = null;

async function getFkMap(
  client: ReturnType<typeof getCarbonServiceRole>
): Promise<FkMap> {
  if (fkMapCache) return fkMapCache;
  try {
    const { data, error } = await (client as any).rpc("get_foreign_key_map", {
      p_table_names: getAuditableTableNames()
    });
    if (error || !data) {
      log.error(
        "get_foreign_key_map failed; only declared snapshotFields will resolve",
        { error }
      );
      return new Map();
    }
    fkMapCache = parseFkMapRows(data as FkMapRow[]);
    return fkMapCache;
  } catch (err) {
    log.error(
      "get_foreign_key_map threw; only declared snapshotFields will resolve",
      {
        error: err
      }
    );
    return new Map();
  }
}

/**
 * For every FK column that changed, look up the FK target's display columns
 * and freeze them onto the diff entry under `snapshot.old` / `snapshot.new`.
 * FK columns are discovered from the schema (`getFkMap`) with display
 * columns from `fkDisplayRegistry`; per-column `snapshotFields` overrides
 * win. One batched query per target table — proportional to distinct FK
 * targets, not to entries.
 */
async function applyFkSnapshots(
  client: ReturnType<typeof getCarbonServiceRole>,
  companyId: string,
  entries: CreateAuditLogEntry[]
): Promise<void> {
  type Ref = {
    diffEntry: {
      old?: unknown;
      new?: unknown;
      snapshot?: {
        old?: Record<string, unknown>;
        new?: Record<string, unknown>;
      };
    };
    table: string;
    displayColumns: readonly string[];
  };

  const refs: Ref[] = [];
  const idsByTable = new Map<string, Set<string>>();
  const colsByTable = new Map<string, Set<string>>();
  const companyScopedByTable = new Map<string, boolean>();
  const hopByTable = new Map<string, NonNullable<SnapshotSpec["hop"]>>();
  const fkMap = await getFkMap(client);

  for (const entry of entries) {
    if (!entry.diff) continue;

    const overrides = new Map<string, SnapshotFieldEntry>();
    const configs = getEntityConfigsForTable(entry.tableName).filter(
      (c) => c.entityType === entry.entityType
    );
    for (const { tableConfig } of configs) {
      for (const snap of getSnapshotFields(tableConfig as TableConfig)) {
        overrides.set(snap.column, snap);
      }
    }

    for (const [column, change] of Object.entries(entry.diff)) {
      if (!change) continue;
      const spec = resolveSnapshotSpec(
        entry.tableName,
        column,
        overrides,
        fkMap
      );
      if (!spec) continue;

      refs.push({
        diffEntry: change,
        table: spec.table,
        displayColumns: spec.displayColumns
      });

      const ids = idsByTable.get(spec.table) ?? new Set<string>();
      if (typeof change.old === "string") ids.add(change.old);
      if (typeof change.new === "string") ids.add(change.new);
      idsByTable.set(spec.table, ids);

      const cols = colsByTable.get(spec.table) ?? new Set<string>();
      for (const c of spec.displayColumns) cols.add(c);
      colsByTable.set(spec.table, cols);

      companyScopedByTable.set(spec.table, spec.hasCompanyId);
      if (spec.hop) hopByTable.set(spec.table, spec.hop);
    }
  }

  if (refs.length === 0) return;

  // (table, id) → { col: value, ... } — full snapshot row per id
  const lookup = new Map<string, Record<string, unknown>>();

  const fetchRows = async (
    table: string,
    selectCols: Iterable<string>,
    ids: readonly string[],
    tenantScoped: boolean
  ): Promise<Array<Record<string, unknown>> | null> => {
    try {
      let query = (client as any)
        .from(table)
        .select(["id", ...selectCols].join(", "))
        .in("id", ids);
      // Tenant-scope the lookup unless the target table has no companyId
      // (e.g. "user" — global identity).
      if (tenantScoped) {
        query = query.eq("companyId", companyId);
      }
      const { data, error } = await query;
      if (error || !data) {
        // A rejected query (e.g. a tenancy filter on a table without
        // companyId) silently degrades the affected diffs to raw ids —
        // make that visible.
        log.error('FK snapshot lookup failed for table "{table}"', {
          table,
          error,
          tenantScoped
        });
        return null;
      }
      return data as Array<Record<string, unknown>>;
    } catch (err) {
      log.error('FK snapshot lookup failed for table "{table}"', {
        table,
        error: err
      });
      return null;
    }
  };

  for (const [table, ids] of idsByTable) {
    if (ids.size === 0) continue;
    const cols = colsByTable.get(table);
    if (!cols || cols.size === 0) continue;
    const tenantScoped = companyScopedByTable.get(table) !== false;
    const hop = hopByTable.get(table);

    if (hop) {
      // Junction target: the row the FK points at has no display columns of
      // its own. Stage 1 reads the hop column off the junction rows; stage 2
      // fetches the display columns from the hop table. Keyed in `lookup` by
      // the junction id so the ref loop below works unchanged.
      const junctionRows = await fetchRows(
        table,
        [hop.column],
        Array.from(ids),
        tenantScoped
      );
      if (!junctionRows) continue;

      const displayIds = new Set<string>();
      for (const row of junctionRows) {
        const displayId = row[hop.column];
        if (typeof displayId === "string") displayIds.add(displayId);
      }
      if (displayIds.size === 0) continue;

      const displayRows = await fetchRows(
        hop.table,
        cols,
        Array.from(displayIds),
        hop.hasCompanyId
      );
      if (!displayRows) continue;

      const displayById = new Map<string, Record<string, unknown>>();
      for (const row of displayRows) {
        if (typeof row.id === "string") displayById.set(row.id, row);
      }

      for (const junctionRow of junctionRows) {
        const junctionId = junctionRow.id;
        const displayId = junctionRow[hop.column];
        if (typeof junctionId !== "string" || typeof displayId !== "string") {
          continue;
        }
        const display = displayById.get(displayId);
        if (!display) continue;
        const snapshot: Record<string, unknown> = {};
        for (const col of cols) snapshot[col] = display[col];
        lookup.set(`${table}::${junctionId}`, snapshot);
      }
      continue;
    }

    const data = await fetchRows(table, cols, Array.from(ids), tenantScoped);
    if (!data) continue;

    for (const row of data) {
      const rowId = row?.id;
      if (typeof rowId !== "string") continue;
      const snapshot: Record<string, unknown> = {};
      for (const col of cols) snapshot[col] = row[col];
      lookup.set(`${table}::${rowId}`, snapshot);
    }
  }

  // Pick only the columns this ref asked for. Multiple refs can share a
  // target table but request different subsets; per-ref filtering keeps
  // each diff entry's snapshot scoped to what the config declared.
  const pickSnapshot = (
    fullSnapshot: Record<string, unknown> | undefined,
    displayColumns: readonly string[]
  ): Record<string, unknown> | undefined => {
    if (!fullSnapshot) return undefined;
    const picked: Record<string, unknown> = {};
    for (const col of displayColumns) {
      if (col in fullSnapshot) picked[col] = fullSnapshot[col];
    }
    return Object.keys(picked).length > 0 ? picked : undefined;
  };

  for (const ref of refs) {
    const oldVal = ref.diffEntry.old;
    const newVal = ref.diffEntry.new;
    const oldSnap =
      typeof oldVal === "string"
        ? pickSnapshot(
            lookup.get(`${ref.table}::${oldVal}`),
            ref.displayColumns
          )
        : undefined;
    const newSnap =
      typeof newVal === "string"
        ? pickSnapshot(
            lookup.get(`${ref.table}::${newVal}`),
            ref.displayColumns
          )
        : undefined;
    if (oldSnap || newSnap) {
      ref.diffEntry.snapshot = {
        ...(oldSnap && { old: oldSnap }),
        ...(newSnap && { new: newSnap })
      };
    }
  }
}
