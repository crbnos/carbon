// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  sql
} from "kysely";
import { describe, expect, it } from "vitest";
import type { JobDatabase } from "../db";
import type { ColumnInfo, ForeignKey, TableInfo } from "./catalog";
import {
  anyOf,
  buildScopeFilter,
  formatScopeViolations,
  referenceEdges,
  scopeEdges
} from "./scope";

// ── Compile-only Kysely (no connection) ─────────────────────────────────────
// The builders here are pure query shape, so the tests pin the SQL text a
// `skipCorrupted` export / purge runs — a wrong predicate would either leak the
// rows the guard refused on, or drop rows that were never in violation.
const db = new Kysely<never>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (i) => new PostgresIntrospector(i),
    createQueryCompiler: () => new PostgresQueryCompiler()
  }
}) as unknown as JobDatabase;

function col(name: string, opts: { nullable?: boolean } = {}): ColumnInfo {
  return {
    name,
    dataType: "text",
    udtName: "text",
    isNullable: opts.nullable ?? false,
    isGenerated: false,
    hasDefault: false
  };
}

function table(
  name: string,
  columns: ColumnInfo[],
  foreignKeys: ForeignKey[] = []
): TableInfo {
  const pkColumns = columns.some((c) => c.name === "id") ? ["id"] : [];
  return {
    name,
    columns,
    scope: { kind: "direct", column: "companyId" },
    scopeColumn: "companyId",
    pkColumns,
    uniqueColumns: pkColumns,
    hasId: pkColumns.length === 1,
    foreignKeys
  };
}

function fk(column: string, refTable: string): ForeignKey {
  return { column, refTable, refColumn: "id" };
}

const item = table("item", [col("id"), col("companyId")]);
const job = table("job", [col("id"), col("companyId")]);
const jobOperation = table(
  "jobOperation",
  [col("id"), col("companyId"), col("jobId")],
  [fk("jobId", "job")]
);
// Mirrors the prod shape: NO `id` column, composite PK, three NOT-NULL FKs.
const jobOperationDependency = table(
  "jobOperationDependency",
  [col("operationId"), col("dependsOnId"), col("jobId"), col("companyId")],
  [
    fk("operationId", "jobOperation"),
    fk("dependsOnId", "jobOperation"),
    fk("jobId", "job")
  ]
);
const pickMethod = table(
  "pickMethod",
  [
    col("itemId"),
    col("locationId"),
    col("companyId"),
    col("createdBy"),
    col("defaultStorageUnitId", { nullable: true })
  ],
  [
    fk("itemId", "item"),
    fk("createdBy", "user"),
    fk("defaultStorageUnitId", "storageUnit")
  ]
);

const all = [item, job, jobOperation, jobOperationDependency, pickMethod];
const byName = new Map(all.map((t) => [t.name, t]));
const exportableNames = new Set(all.map((t) => t.name));

// Which rows are left out, purged and dropped is in the ERP's database tests
// (backup-scope.test.ts).

describe("scopeEdges", () => {
  it("keeps NOT-NULL FKs to exportable, non-retained tables", () => {
    const edges = scopeEdges(jobOperationDependency, exportableNames, byName);
    expect(edges.map((e) => `${e.column}→${e.parent.name}`)).toEqual([
      "operationId→jobOperation",
      "dependsOnId→jobOperation",
      "jobId→job"
    ]);
  });
});

describe("formatScopeViolations / ExportScopeViolationError", () => {
  it("reproduces the exact refusal message the export has always used", () => {
    expect(
      formatScopeViolations("C", [
        { table: "pickMethod", column: "itemId", refTable: "item", rows: 1 },
        {
          table: "jobOperationDependency",
          column: "jobId",
          refTable: "job",
          rows: 3
        }
      ])
    ).toBe(
      "Refusing to export C: 2 NOT-NULL reference(s) escape company scope, so the backup could never be restored:\n" +
        "  pickMethod.itemId → item (1 row)\n" +
        "  jobOperationDependency.jobId → job (3 rows)"
    );
  });
});

describe("intercompany transactions", () => {
  const journalLine = table("journalLine", [col("id"), col("companyId")]);
  const ict = {
    ...table(
      "intercompanyTransaction",
      [
        col("id"),
        col("companyGroupId"),
        col("sourceCompanyId"),
        col("targetCompanyId"),
        col("sourceJournalLineId")
      ],
      [fk("sourceJournalLineId", "journalLine")]
    ),
    scope: { kind: "direct", column: "companyGroupId" },
    scopeColumn: "companyGroupId"
  } as TableInfo;
  const names = new Map([journalLine, ict].map((t) => [t.name, t]));

  it("scopes a company to the transactions it is a party to", () => {
    const { sql: text, parameters } = sql`SELECT 1 WHERE ${buildScopeFilter(
      ict,
      names,
      "C",
      "G"
    )}`.compile(db);
    expect(text).toContain(
      `"companyGroupId" = $1 AND $2 IN ("sourceCompanyId", "targetCompanyId")`
    );
    expect(parameters).toEqual(["G", "C"]);
  });

  it("never treats the counterparty's journal line as escaping scope", () => {
    expect(scopeEdges(ict, new Set(names.keys()), names)).toEqual([]);
    expect(referenceEdges(ict, names)).toEqual([]);
  });
});

describe("referenceEdges", () => {
  it("checks nullable refs too, and never retained or global ones", () => {
    const edges = referenceEdges(pickMethod, byName);
    // defaultStorageUnitId targets a table outside this catalog (global).
    expect(edges.map((e) => `${e.column}→${e.parent.name}`)).toEqual([
      "itemId→item"
    ]);
    const withStorage = new Map(byName).set(
      "storageUnit",
      table("storageUnit", [col("id"), col("companyId")])
    );
    expect(
      referenceEdges(pickMethod, withStorage).map((e) => e.column)
    ).toEqual(["itemId", "defaultStorageUnitId"]);
  });
});

describe("anyOf", () => {
  it("binds one array, cast to the id column's type", () => {
    const ids = Array.from({ length: 70_000 }, (_, i) => `id${i}`);
    const compiled = sql`SELECT 1 WHERE ${anyOf("id", ids, "uuid")}`.compile(
      db
    );
    expect(compiled.sql).toBe(`SELECT 1 WHERE "id" = ANY($1::uuid[])`);
    expect(compiled.parameters).toHaveLength(1);
  });
});
