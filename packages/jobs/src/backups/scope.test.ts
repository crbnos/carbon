// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { ColumnInfo, ForeignKey, TableInfo } from "./schema";
import {
  ExportScopeViolationError,
  formatScopeViolations,
  scopeEdges,
  totalExcludedRows
} from "./scope";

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

  it("skips nullable FKs, retained tables and non-exportable targets", () => {
    // `createdBy → user` is retained; `defaultStorageUnitId` is nullable AND
    // its target is not exportable — only `itemId → item` may exclude a row.
    const edges = scopeEdges(pickMethod, exportableNames, byName);
    expect(edges.map((e) => e.column)).toEqual(["itemId"]);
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

  it("exposes the structured violations on the error", () => {
    const violations = [
      { table: "pickMethod", column: "itemId", refTable: "item", rows: 1 }
    ];
    const err = new ExportScopeViolationError("C", violations);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("ExportScopeViolationError");
    expect(err.violations).toEqual(violations);
    expect(err.message.startsWith("Refusing to export C: 1 NOT-NULL")).toBe(
      true
    );
  });
});

describe("totalExcludedRows", () => {
  it("is the rows of every table", () => {
    expect(
      totalExcludedRows([
        { table: "pickMethod", rows: 1 },
        { table: "jobOperationDependency", rows: 3 }
      ])
    ).toBe(4);
    expect(totalExcludedRows([])).toBe(0);
  });
});
