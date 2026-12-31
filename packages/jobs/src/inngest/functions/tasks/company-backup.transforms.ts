// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import {
  groups as companyGroups,
  getGroupId
} from "@carbon/database/seed-data";
import {
  rewriteValueEditRowKeys,
  type ValueEdits
} from "@carbon/documents/template";
import { type Kysely, sql } from "kysely";
import {
  EMBEDDED_ID_COLUMNS,
  ID_REF_COLUMNS,
  ROW_ID_REF_COLUMNS
} from "../../../backups/id-refs";
import {
  type Catalog,
  type ColumnInfo,
  type CompanyBackup,
  type ForeignKey,
  mapWithConcurrency,
  newIdForTable,
  READABLE_ID_TABLES,
  RETAINED_REF_TABLES,
  rewriteStoragePath,
  rewriteToTemplateAssetPath,
  SECRET_TABLES,
  STORAGE_PATH_COLUMNS,
  type TableInfo
} from "./company-backup";

// Referential-closure checks and row-remap transforms for company backup/restore.
// Extracted from company-backup.ts (which keeps catalog introspection, serialization
// and storage). Pure except loadSubstrateIds (a single target probe); unit-tested in
// company-backup.closure.test.ts. Imports one-directionally from company-backup.ts.

/** FKs to these collapse to the importing user when re-stamping a foreign backup. */
export const USER_REF_TABLES = new Set(["user", "employee"]);

/**
 * Tables whose `path` is a file in an Inspection step's upload folder
 * (`{companyId}/job/{operationId}/{stepId}/…`). Left as the source company's
 * path, the nightly cleanup finds the restored object unnamed and deletes it.
 */
const STEP_FILE_TABLES = new Set([
  "jobOperationStepRecordFile",
  "jobOperationStepResultFile"
]);

// Migration rows mix Carbon IDs with immutable source keys and audit evidence.
// Remap only the references that the destination company owns.
const MIGRATION_PROVENANCE_IDS = [
  "inventoryAccountId",
  "itemId",
  "locationId",
  "storageUnitId",
  "projectId",
  "trackedEntityId",
  "purchaseOrderId",
  "receiptId",
  "purchaseOrderLineIds"
];

export type DanglingRef = {
  table: string;
  column: string;
  refTable: string;
  /** false → restore nulls it (warning); true → NOT NULL, restore cannot resolve. */
  fatal: boolean;
  sampleValue: string;
  count: number;
};

/**
 * Find FK values that point at a scoped row the backup does NOT contain — the exact
 * gap that makes a restore dangle. A backup is "referentially closed" when this
 * returns no `fatal` entries. Pure, so the SAME check runs as a unit test AND as
 * the pre-wipe restore guard — one definition of closure, not two that can drift.
 * Skips refs to `RETAINED_REF_TABLES` (resolved by collapse/identity) and to
 * non-scoped global tables (`currency`, `country`, … — stable ids present in every
 * target), since neither is a gap.
 *
 * `knownSubstrateIds` (per table) are ids that exist in the TARGET as substrate
 * (`companyId IS NULL` global rows the backup deliberately omits — e.g. the
 * seeded `material*` reference rows). A ref resolving to one of those is NOT a
 * gap. The restore passes these from a live probe of the target; tests omit them.
 */
export function findDanglingReferences(
  catalog: Catalog,
  dataByTable: Record<string, Array<{ [col: string]: unknown }>>,
  knownSubstrateIds?: Map<string, Set<unknown>>
): DanglingRef[] {
  const catalogNames = new Set(catalog.tables.map((t) => t.name));
  // Secret tables (credentials/tokens) are never written to a backup and never
  // loaded on restore, so they can be neither a row source nor a resolvable ref
  // target here. An OLDER backup made before a table joined SECRET_TABLES may
  // still carry its rows (e.g. `apiKeyRateLimit` → the stripped `apiKey`) — those
  // are ignored on load, so the preflight must ignore them too rather than report
  // a gap that can't exist for the restore.
  const secret = new Set<string>(SECRET_TABLES);
  const idsByTable = new Map<string, Set<unknown>>();
  for (const t of catalog.tables) {
    // FKs are only ever checked against `refColumn === "id"` below, so any table
    // with an `id` column can be a referenced parent — NOT only those whose PK is
    // exactly `id` (`hasId`). Most Carbon tables key on `id` alone, but ~25 use a
    // composite `("id", "companyId")` PK (stockTransfer, supplierPart, …); gating
    // on `hasId` left those untracked, so every child row pointing at them was
    // falsely reported as dangling and refused the restore.
    if (!t.columns.some((c) => c.name === "id")) continue;
    const ids = new Set<unknown>();
    for (const row of dataByTable[t.name] ?? []) ids.add(row.id);
    idsByTable.set(t.name, ids);
  }

  const found = new Map<string, DanglingRef>();
  for (const t of catalog.tables) {
    const rows = dataByTable[t.name];
    if (!rows?.length) continue;
    if (secret.has(t.name)) continue; // not loaded → its refs are moot
    const colByName = new Map(t.columns.map((c) => [c.name, c]));
    for (const fk of t.foreignKeys) {
      if (fk.refColumn !== "id") continue;
      if (secret.has(fk.refTable)) continue; // parent never present in any backup
      if (RETAINED_REF_TABLES.has(fk.refTable)) continue;
      if (!catalogNames.has(fk.refTable)) continue; // non-scoped global → stable ids
      const col = colByName.get(fk.column);
      if (!col) continue;
      const refIds = idsByTable.get(fk.refTable) ?? new Set();
      const substrateIds = knownSubstrateIds?.get(fk.refTable);
      for (const row of rows) {
        const v = row[fk.column];
        if (v == null) continue;
        if (refIds.has(v)) continue;
        if (substrateIds?.has(v)) continue;
        const key = `${t.name}.${fk.column}->${fk.refTable}`;
        const existing = found.get(key);
        if (existing) {
          existing.count++;
        } else {
          found.set(key, {
            table: t.name,
            column: fk.column,
            refTable: fk.refTable,
            fatal: !col.isNullable,
            sampleValue: String(v),
            count: 1
          });
        }
      }
    }
  }
  return [...found.values()];
}

/**
 * Pre-wipe restore guard: refuse a backup that isn't referentially closed. A
 * NOT-NULL FK pointing at a missing row would commit under relaxed FK checks and
 * corrupt the restore, so this reports EVERY fatal gap at once — the whole list is
 * surfaced before any data is touched, instead of one throw at a time mid-load.
 */
export function assertReferentiallyClosed(
  catalog: Catalog,
  backup: CompanyBackup,
  knownSubstrateIds?: Map<string, Set<unknown>>
): { ok: true } | { ok: false; reason: string } {
  const fatal = findDanglingReferences(
    catalog,
    backup.data,
    knownSubstrateIds
  ).filter((d) => d.fatal);
  if (fatal.length === 0) return { ok: true };
  const lines = fatal
    .map(
      (d) =>
        `  ${d.table}.${d.column} → ${d.refTable} (${d.count} row${
          d.count === 1 ? "" : "s"
        }, e.g. ${d.sampleValue})`
    )
    .join("\n");
  return {
    ok: false,
    reason: `the backup is not self-contained — ${fatal.length} reference${
      fatal.length === 1 ? "" : "s"
    } point at rows it doesn't include:\n${lines}`
  };
}

/**
 * Load the TARGET's substrate ids — the `companyId IS NULL` (global) rows that a
 * company backup deliberately omits because they're seeded into every
 * environment (e.g. the global `material*` reference rows). Returns a per-table
 * `id` set for every catalog table that (a) is the target of a NOT-NULL FK from
 * data the backup carries and (b) has a direct scope column that could hold a
 * global row. A company row's FK into one of these resolves against the target's
 * own seed, not the backup — so feeding this to {@link assertReferentiallyClosed}
 * stops it flagging that legitimate cross-boundary ref, while still catching a
 * ref to a row that exists in neither the backup nor the target.
 *
 * List-free and data-driven: it probes the actual target, so it can't drift from
 * a hand-maintained set of "reference tables". Tables with no global rows simply
 * return an empty set. One query per referenced table.
 */
export async function loadSubstrateIds(
  db: Kysely<KyselyDatabase>,
  catalog: Catalog,
  dataByTable: Record<string, Array<{ [col: string]: unknown }>>
): Promise<Map<string, Set<unknown>>> {
  const byName = new Map(catalog.tables.map((t) => [t.name, t]));
  // Per ref table pointed at by a NOT-NULL FK from carried data: its scope column
  // and the distinct ids referenced (so the probe only loads ids we actually need).
  const wanted = new Map<string, { scopeColumn: string; ids: Set<unknown> }>();
  for (const t of catalog.tables) {
    const rows = dataByTable[t.name];
    if (!rows?.length) continue;
    const colByName = new Map(t.columns.map((c) => [c.name, c]));
    for (const fk of t.foreignKeys) {
      if (fk.refColumn !== "id") continue;
      const ref = byName.get(fk.refTable);
      if (!ref || ref.scope.kind !== "direct") continue; // only directly-scoped tables hold global rows
      // A NOT-NULL scope column can't contain a `companyId IS NULL` row, so the
      // probe would always be empty — skip it. (This is a sound optimization from
      // the DB constraint, NOT a guess: a non-nullable column literally cannot
      // hold the global rows we'd be looking for.)
      const refScopeCol = ref.columns.find((c) => c.name === ref.scope.column);
      if (!refScopeCol?.isNullable) continue;
      const col = colByName.get(fk.column);
      if (!col || col.isNullable) continue; // nullable → restore nulls a missing ref
      const entry = wanted.get(fk.refTable) ?? {
        scopeColumn: ref.scope.column,
        ids: new Set<unknown>()
      };
      for (const row of rows) {
        const v = row[fk.column];
        if (v != null) entry.ids.add(v);
      }
      wanted.set(fk.refTable, entry);
    }
  }

  const result = new Map<string, Set<unknown>>();
  await mapWithConcurrency([...wanted.keys()], 6, async (refTable) => {
    const { scopeColumn, ids } = wanted.get(refTable)!;
    const idList = [...ids];
    if (idList.length === 0) return;
    const present = await sql<{ id: unknown }>`
      SELECT ${sql.id("id")} AS id
      FROM ${sql.id(refTable)}
      WHERE ${sql.id(scopeColumn)} IS NULL
        AND ${sql.id("id")} IN (${sql.join(idList.map((v) => sql`${v}`))})
    `.execute(db);
    result.set(refTable, new Set(present.rows.map((r) => r.id)));
  });
  return result;
}

/**
 * Assign a fresh id to every row of every id-bearing table, so a foreign load can
 * rewrite ids and the FKs pointing at them in one pass. Shared by the restore and
 * the reseed/import so the two can't drift.
 *
 * Keyed on having a text/uuid `id` COLUMN, not on `hasId` (PK exactly `id`): ~25
 * Carbon tables key on `("id", "companyId")` yet still carry a global `UNIQUE (id)`
 * so children can FK to them, and gating on `hasId` left their source ids in place —
 * which collides with the source company's own live rows on a cross-company restore.
 * Int/serial ids are still skipped (a nanoid doesn't fit, and the table is wiped
 * first so the original values are free to reuse verbatim).
 *
 * A 1:1 extension table keys itself BY its parent (`purchaseOrderDelivery.id ->
 * purchaseOrder.id`, `partner.id -> supplierLocation.id`), so it SHARES the parent's
 * map rather than minting its own — two independent ids would split the pair and
 * `session_replication_role='replica'` would let the break commit. `tables` must be
 * topologically sorted (parents first); both call sites derive from the sorted catalog.
 */
export function buildIdMaps(
  tables: TableInfo[],
  dataByTable: Record<string, Array<{ [col: string]: unknown }>>,
  companies?: GroupRemap
): Map<string, Map<string, string>> {
  const idMaps = new Map<string, Map<string, string>>();
  let groupTable: TableInfo | undefined;
  for (const table of tables) {
    // Mapped last: a derived group takes the new id of the row it mirrors.
    if (table.name === "group") {
      groupTable = table;
      continue;
    }
    // A readable-id table's `id` is a part number other rows match by value
    // (`item."readableId"`), not an identifier — minting a fresh one orphans
    // every row from its item. Skipped in BOTH the restore and the reseed/import
    // path: the restore wipes the target first so the original values are free,
    // and on an additive reseed a genuine duplicate hits the composite PK and
    // fails loudly rather than silently corrupting the readable key.
    if (READABLE_ID_TABLES.has(table.name)) continue;
    const idType = table.columns.find((c) => c.name === "id")?.udtName;
    if (idType !== "uuid" && idType !== "text") continue;
    const idFk = table.foreignKeys.find(
      (f) => f.column === "id" && f.refColumn === "id"
    );
    if (idFk) {
      // No parent map (`terms.id -> company`, `employeeJob.id -> user`) means the
      // id follows a column transform instead, so leave it unmapped.
      const parent = idMaps.get(idFk.refTable);
      if (parent) idMaps.set(table.name, parent);
      continue;
    }
    const map = new Map<string, string>();
    for (const row of dataByTable[table.name] ?? []) {
      if (typeof row.id === "string") map.set(row.id, newIdForTable(table));
    }
    idMaps.set(table.name, map);
  }
  if (groupTable) {
    idMaps.set(
      "group",
      mapGroupIds(groupTable, dataByTable.group ?? [], idMaps, companies)
    );
  }
  return idMaps;
}

/**
 * Groups the database derives from another row (`sync_create_*_group`): the
 * group's id IS that row's id, which is how a membership, an approver group or
 * a notification group reaches the customer, supplier or type behind it.
 */
const MIRRORED_GROUPS = [
  ["isCustomerOrgGroup", "customer"],
  ["isSupplierOrgGroup", "supplier"],
  ["isCustomerTypeGroup", "customerType"],
  ["isSupplierTypeGroup", "supplierType"],
  ["isEmployeeTypeGroup", "employeeType"]
] as const;

/** What a foreign load needs to give a backup's groups their target ids. */
export type GroupRemap = {
  source: string;
  target: string;
  /** The target's own employee types by name: a restore keeps them, so the
   *  backup's employee type groups map onto the same-named kept type. */
  employeeTypeIdsByName?: ReadonlyMap<string, string>;
};

/**
 * New ids for a foreign backup's groups. A derived group follows the row it
 * mirrors, an employee type group the same-named kept type, and a company-wide
 * group the target company, so the ids stay equal to what the database derives
 * and approver or notification groups naming them stay connected; a group of
 * the person's own gets a fresh id. One with nothing to follow gets a fresh id
 * too, and `rebuildDerivedGroups` removes it after the load.
 */
function mapGroupIds(
  table: TableInfo,
  rows: Array<{ [col: string]: unknown }>,
  idMaps: Map<string, Map<string, string>>,
  companies?: GroupRemap
): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of rows) {
    if (typeof row.id !== "string") continue;
    const id = row.id;
    const companyWide = companies
      ? companyGroups.find(
          (g) => id === getGroupId(g.idPrefix, companies.source)
        )
      : undefined;
    const mirrored =
      MIRRORED_GROUPS.map(([flag, entity]) =>
        row[flag] === true ? idMaps.get(entity)?.get(id) : undefined
      ).find(Boolean) ??
      (row.isEmployeeTypeGroup === true && typeof row.name === "string"
        ? companies?.employeeTypeIdsByName?.get(row.name)
        : undefined);
    map.set(
      id,
      companyWide && companies
        ? getGroupId(companyWide.idPrefix, companies.target)
        : (mirrored ?? newIdForTable(table))
    );
  }
  return map;
}

export type RowTransform = (value: unknown) => unknown;

/**
 * Per-column transforms for re-stamping a FOREIGN backup onto this company —
 * shared by the in-place restore (wipe + reload) and the reseed/template import
 * (additive). Every id is remapped, companyId/companyGroupId point at the target,
 * FKs follow the id remap, user refs collapse to the importing user, and storage
 * paths are rewritten. For an OWN backup (remap=false) every column is identity.
 * Pure (no DB), so it lives here with the other catalog helpers and is
 * unit-tested directly. The optional `ctx` fields are the import/reseed-only
 * policies; omit them and the behavior is the restore path's, unchanged.
 */
export function buildRowTransforms(
  table: TableInfo,
  columns: ColumnInfo[],
  ctx: {
    remap: boolean;
    companyId: string;
    userId: string;
    targetGroupId: string | null;
    sourceCompanyId: string;
    idMaps: Map<string, Map<string, string>>;
    idRewrite: Map<string, string>;
    /** Per-table ids that exist in the TARGET as shared substrate (global
     *  `companyId IS NULL` rows the backup omits). A remapped FK whose value is
     *  one of these is kept verbatim — the stable id resolves against the
     *  target's own seed. From the same probe the closure guard uses. */
    substrateIds?: Map<string, Set<unknown>>;
    /** Reseed only: an onboarding demo template references shared assets at
     *  `_templates/<industryId>/` instead of per-company files — rewrite storage
     *  paths there (ids kept) rather than to `{companyId}/`. */
    templateIndustryId?: string;
    /** Reseed only: tenant tables NOT imported (skipped/secret). A nullable FK
     *  into one is nulled — its source id has no row in the target. */
    skippedRefTables?: ReadonlySet<string>;
    /** Reseed only: names of all catalog (tenant) tables, so a FK into a tenant
     *  table that wasn't imported is distinguished from one into a global
     *  reference table (whose ids are stable and kept verbatim). */
    catalogTableNames?: ReadonlySet<string>;
    /** Reseed only: called for a NON-nullable FK whose target row is in neither
     *  the backup nor the target (a soft warning instead of the restore-path
     *  throw — the reseed surfaces the whole list afterward). */
    onUnresolvedRef?: (desc: string) => void;
    /** Reseed only: rewrite an email value (a copied template's emails never
     *  belong to the target's people). */
    scrubEmail?: (value: string) => string;
  }
): RowTransform[] {
  const identity: RowTransform = (v) => v;
  if (!ctx.remap) return columns.map(() => identity);

  // A statement line's bankAccountId also pins it to its statement's account.
  // Only the reference to bankAccount.id supplies the replacement id.
  const fkByColumn = new Map<string, ForeignKey>();
  for (const fk of table.foreignKeys) {
    const current = fkByColumn.get(fk.column);
    if (fk.refColumn === "id" || current?.refColumn !== "id") {
      fkByColumn.set(fk.column, fk);
    }
  }

  // A company-singleton (one row per company) keys itself by `id -> company`, so
  // its `id` IS the company id. On remap it must follow the company, not mint a
  // fresh id (which would orphan the row and dangle the id->company FK).
  const isCompanySingleton = fkByColumn.get("id")?.refTable === "company";

  const build = (col: ColumnInfo): RowTransform => {
    const fk = fkByColumn.get(col.name);
    if (col.name === "id" && isCompanySingleton) {
      return (v) => (v === ctx.sourceCompanyId ? ctx.companyId : v);
    }
    // Only id-keyed tables with a text/uuid id get an idMap (int/serial ids reuse
    // verbatim — see idMaps build). Gate on the map's presence, not `hasId`, or an
    // int-id table dereferences an undefined map.
    const idMap = ctx.idMaps.get(table.name);
    if (col.name === "id" && idMap) {
      return (v) => idMap.get(v as string) ?? v;
    }
    if (col.name === "companyId") return () => ctx.companyId;
    if (col.name === "companyGroupId") return () => ctx.targetGroupId;
    // A step photo's or result file's `path` is matched by table:
    // STORAGE_PATH_COLUMNS is keyed by column name, and "path" there would
    // rewrite every table's `path`.
    if (
      STORAGE_PATH_COLUMNS.has(col.name) ||
      (STEP_FILE_TABLES.has(table.name) && col.name === "path")
    ) {
      const { sourceCompanyId, companyId, idRewrite, templateIndustryId } = ctx;
      return (v) => {
        if (typeof v !== "string") return v;
        return templateIndustryId
          ? rewriteToTemplateAssetPath(v, sourceCompanyId, templateIndustryId)
          : rewriteStoragePath(v, sourceCompanyId, companyId, idRewrite);
      };
    }
    if (col.name === "photoCaptures") {
      const { sourceCompanyId, companyId, idRewrite, templateIndustryId } = ctx;
      return (v) =>
        rewritePhotoCaptureImages(v, (path) =>
          templateIndustryId
            ? rewriteToTemplateAssetPath(
                path,
                sourceCompanyId,
                templateIndustryId
              )
            : rewriteStoragePath(path, sourceCompanyId, companyId, idRewrite)
        );
    }
    if (
      table.name === "externalIntegrationMapping" &&
      col.name === "metadata"
    ) {
      const rewrite = (id: unknown) =>
        typeof id === "string" ? (ctx.idRewrite.get(id) ?? id) : id;
      return (value) => {
        if (!value || typeof value !== "object") return value;
        if ("dispositions" in value && Array.isArray(value.dispositions)) {
          const dispositions = value.dispositions.map((row) =>
            row && typeof row === "object" && "entityId" in row
              ? { ...row, entityId: rewrite(row.entityId) }
              : row
          );
          return { ...value, dispositions };
        }
        if (
          "provenance" in value &&
          value.provenance &&
          typeof value.provenance === "object" &&
          !Array.isArray(value.provenance)
        ) {
          const provenance: Record<string, unknown> = { ...value.provenance };
          for (const key of MIGRATION_PROVENANCE_IDS) {
            if (!(key in provenance)) continue;
            const ref = provenance[key];
            provenance[key] = Array.isArray(ref)
              ? ref.map(rewrite)
              : rewrite(ref);
          }
          return { ...value, provenance };
        }
        return value;
      };
    }
    if (table.name === "documentEdit" && col.name === "settings") {
      return (v) => rewriteDocumentEditRowKeys(v, ctx.idRewrite);
    }
    if (EMBEDDED_ID_COLUMNS[table.name] === col.name) {
      return (v) => rewriteIds(v, ctx.idRewrite);
    }
    // The key is in the vault under the source company and route ids, which a
    // backup never carries: a remapped route has no key to point at.
    if (table.name === "printerRoute" && col.name === "hasApiKey") {
      return () => false;
    }
    if (!fk && ID_REF_COLUMNS[table.name]?.includes(col.name)) {
      const { idRewrite } = ctx;
      const unmapped =
        col.isNullable && ROW_ID_REF_COLUMNS[table.name]?.includes(col.name)
          ? () => null
          : (id: string) => id;
      const rewrite = (id: unknown) =>
        typeof id === "string" ? (idRewrite.get(id) ?? unmapped(id)) : id;
      return (v) => (Array.isArray(v) ? v.map(rewrite) : rewrite(v));
    }
    if (fk) {
      if (USER_REF_TABLES.has(fk.refTable)) {
        return (v) => (v == null ? v : ctx.userId);
      }
      if (fk.refTable === "company") {
        return (v) => (v === ctx.sourceCompanyId ? ctx.companyId : v);
      }
      if (fk.refTable === "companyGroup") {
        return (v) => (v == null ? v : ctx.targetGroupId);
      }
      if (ctx.skippedRefTables?.has(fk.refTable) && col.isNullable) {
        return () => null;
      }
      if (fk.refColumn === "id") {
        const map = ctx.idMaps.get(fk.refTable);
        const substrate = ctx.substrateIds?.get(fk.refTable);
        // A "tenant" ref needs a row in the target (its id was/should-be
        // remapped); a global-reference ref (country, currency, …) has stable
        // ids kept verbatim. Map presence proves tenant; catalogTableNames
        // (reseed) also flags a tenant table that simply wasn't imported here.
        const isTenantRef =
          map !== undefined ||
          (ctx.catalogTableNames?.has(fk.refTable) ?? false);
        if (!map && !substrate && !isTenantRef) return identity;
        const refTable = fk.refTable;
        const colName = col.name;
        const nullable = col.isNullable;
        const onUnresolvedRef = ctx.onUnresolvedRef;
        return (v) => {
          if (v == null) return v;
          const mapped = map?.get(v as string);
          if (mapped) return mapped;
          if (substrate?.has(v)) return v;
          if (!isTenantRef) return v; // global-reference id, stable across envs
          // A tenant row in neither the backup nor the target.
          if (nullable) return null;
          if (onUnresolvedRef) {
            onUnresolvedRef(`${table.name}.${colName} -> ${refTable}`);
            return v;
          }
          throw new Error(
            `Backup is inconsistent: ${table.name}.${colName} references a ` +
              `${refTable} (${String(v)}) that isn't in the backup or the target.`
          );
        };
      }
    }
    return identity;
  };

  return columns.map((col) => {
    const base = build(col);
    if (ctx.scrubEmail && /email/i.test(col.name)) {
      const scrub = ctx.scrubEmail;
      return (v) => {
        const value = base(v);
        return typeof value === "string" && value.includes("@")
          ? scrub(value)
          : value;
      };
    }
    return base;
  });
}

/**
 * Reseed drops tables the target already populated (`filterUnpopulated`) — but a
 * dropped table whose ids the kept rows still REFERENCE cannot simply vanish:
 * with no id map, every FK into it is nulled (nullable) or left dangling at the
 * source company's row (NOT NULL, committed under replica mode). That is how
 * creating a company from a backup detached every workCenter and job from its
 * location — onboarding had inserted one "Headquarters" row, so the backup's
 * whole `location` table was dropped as "already populated".
 *
 * Returns the dropped tables that must be imported anyway: those referenced via
 * an `id` FK from any kept table, transitively (a re-added table's own FK
 * targets may also have been dropped). Colliding rows are handled separately —
 * see `mapCollidingRows`.
 */
export function referencedDroppedTables(
  kept: TableInfo[],
  dropped: TableInfo[]
): TableInfo[] {
  const droppedByName = new Map(dropped.map((t) => [t.name, t]));
  const included = new Set(kept.map((t) => t.name));
  const readded = new Map<string, TableInfo>();
  const queue = [...kept];
  while (queue.length > 0) {
    const table = queue.pop()!;
    for (const fk of table.foreignKeys) {
      if (fk.refColumn !== "id") continue;
      if (included.has(fk.refTable) || readded.has(fk.refTable)) continue;
      const target = droppedByName.get(fk.refTable);
      if (!target) continue;
      readded.set(target.name, target);
      queue.push(target);
    }
  }
  return [...readded.values()];
}

/**
 * Unique index column groups usable for matching a backup row onto an EXISTING
 * target row before insert. The scope column is dropped from each group (it is
 * re-stamped to the target, so it matches by construction); a group left empty,
 * or containing `id` or any FK column, is unusable — those values are remapped
 * on load, so comparing raw backup values against target rows would be wrong.
 */
export function matchableUniqueGroups(
  groups: string[][],
  table: TableInfo
): string[][] {
  const remapped = new Set(table.foreignKeys.map((fk) => fk.column));
  remapped.add("id");
  const scopeColumn = table.scope.kind === "direct" ? table.scope.column : null;
  const usable: string[][] = [];
  for (const group of groups) {
    const cols = group.filter((c) => c !== scopeColumn);
    if (cols.length === 0) continue;
    if (cols.some((c) => remapped.has(c))) continue;
    usable.push(cols);
  }
  return usable;
}

export type CollisionResolution = {
  /** Source ids of backup rows NOT to insert — the target already has them. */
  skippedSourceIds: Set<string>;
  /** source id → the existing target row's id, applied onto the table's id map
   *  so every FK into the skipped row lands on the target's own row. */
  overrides: Map<string, string>;
};

/**
 * Match backup rows against the target's existing rows on the given unique
 * column groups. A re-added table (see `referencedDroppedTables`) is by
 * definition already populated in the target, and inserting a backup row that
 * shares a unique key with an existing one would abort the whole load — unique
 * constraints stay enforced even under replica mode. The canonical case: both
 * sides carry a "Headquarters" location (onboarding names its first location
 * that), and the backup's must MAP onto the target's, not fight it.
 *
 * NULL never matches (Postgres unique treats NULLs as distinct); the first
 * matching group wins.
 */
export function mapCollidingRows(
  groups: string[][],
  backupRows: Array<{ [col: string]: unknown }>,
  targetRows: Array<{ [col: string]: unknown }>
): CollisionResolution {
  const skippedSourceIds = new Set<string>();
  const overrides = new Map<string, string>();

  const keyFor = (
    row: { [col: string]: unknown },
    cols: string[]
  ): string | null => {
    const values: unknown[] = [];
    for (const col of cols) {
      const v = row[col];
      if (v == null) return null;
      values.push(v);
    }
    return JSON.stringify(values);
  };

  const targetByKey = groups.map((cols) => {
    const index = new Map<string, string>();
    for (const row of targetRows) {
      if (typeof row.id !== "string") continue;
      const key = keyFor(row, cols);
      if (key !== null && !index.has(key)) index.set(key, row.id);
    }
    return index;
  });

  for (const row of backupRows) {
    if (typeof row.id !== "string") continue;
    for (let g = 0; g < groups.length; g++) {
      const key = keyFor(row, groups[g]!);
      if (key === null) continue;
      const targetId = targetByKey[g]!.get(key);
      if (targetId !== undefined) {
        skippedSourceIds.add(row.id);
        overrides.set(row.id, targetId);
        break;
      }
    }
  }

  return { skippedSourceIds, overrides };
}

/**
 * Composite unique index column groups of one table, for `mapCollidingRows`.
 * Primary keys are excluded (ids are minted fresh); partial and expression
 * indexes are excluded (their uniqueness is predicate/expression-dependent, so
 * raw column equality over-detects collisions).
 */
export async function getUniqueColumnGroups(
  db: Kysely<KyselyDatabase>,
  tableName: string
): Promise<string[][]> {
  const result = await sql<{ cols: string[] }>`
    -- attname is the "name" type; cast so the driver parses a real text[]
    SELECT array_agg(a.attname::text ORDER BY x.ordinality) AS cols
    FROM pg_index ix
    JOIN pg_class t ON t.oid = ix.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    CROSS JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS x(attnum, ordinality)
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = x.attnum
    WHERE n.nspname = 'public'
      AND t.relname = ${tableName}
      AND ix.indisunique
      AND NOT ix.indisprimary
      AND ix.indexprs IS NULL
      AND ix.indpred IS NULL
    GROUP BY ix.indexrelid
  `.execute(db);
  return result.rows.map((r) => r.cols);
}

/**
 * Rewrites every id a JSON value or a text holds, wherever it stands: a whole
 * string (`{"Job": id}`), part of one (`receipt:<id>`) or part of a key
 * (`{"Operation <id>": …}`). For columns that hold ids no FK can remap.
 */
export function rewriteIds(
  value: unknown,
  idRewrite: ReadonlyMap<string, string>
): unknown {
  if (typeof value === "string") {
    return value.replace(/[\w-]+/g, (word) => idRewrite.get(word) ?? word);
  }
  if (Array.isArray(value)) {
    return value.map((item) => rewriteIds(item, idRewrite));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        rewriteIds(key, idRewrite),
        rewriteIds(item, idRewrite)
      ])
    );
  }
  return value;
}

/**
 * An Inspection step's `photoCaptures` (`{ items: [{ referenceImagePath }] }`)
 * names storage paths inside JSON, which no column rule reaches. Each
 * reference image moves with the company, as a storage path column does.
 */
export function rewritePhotoCaptureImages(
  photoCaptures: unknown,
  rewritePath: (path: string) => string
): unknown {
  const parsed =
    typeof photoCaptures === "string"
      ? JSON.parse(photoCaptures)
      : photoCaptures;
  const items = (parsed as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return photoCaptures;
  const next = {
    ...(parsed as object),
    items: items.map((item) =>
      item && typeof item.referenceImagePath === "string"
        ? { ...item, referenceImagePath: rewritePath(item.referenceImagePath) }
        : item
    )
  };
  return typeof photoCaptures === "string" ? JSON.stringify(next) : next;
}

/** A document's changed row values are keyed by record ids that a restore changes. */
export function rewriteDocumentEditRowKeys(
  settings: unknown,
  idRewrite: ReadonlyMap<string, string>
): unknown {
  const parsed = typeof settings === "string" ? JSON.parse(settings) : settings;
  const edits = (parsed as { valueEdits?: ValueEdits } | null)?.valueEdits;
  if (!edits?.rows) return settings;
  const next = {
    ...(parsed as object),
    valueEdits: rewriteValueEditRowKeys(edits, (id) => idRewrite.get(id) ?? id)
  };
  return typeof settings === "string" ? JSON.stringify(next) : next;
}
