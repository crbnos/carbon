// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { Catalog, ColumnInfo, TableInfo } from "./schema";
import { exportableColumns, selectExportableTables } from "./schema";

const col = (name: string, over: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name,
  dataType: "text",
  udtName: "text",
  isNullable: false,
  isGenerated: false,
  hasDefault: false,
  ...over
});

const table = (
  name: string,
  columns: ColumnInfo[] = [col("id")]
): TableInfo => ({
  name,
  columns,
  scope: { kind: "direct", column: "companyId" },
  scopeColumn: "companyId",
  pkColumns: ["id", "companyId"],
  uniqueColumns: [],
  hasId: false,
  foreignKeys: []
});

const catalog = (tables: TableInfo[]): Catalog => ({
  schemaVersion: "20260825075035",
  tables
});

describe("selectExportableTables", () => {
  it("splits the catalog into what travels and what does not", () => {
    // An invite code is mailed only to the invitee; a backup that carried it
    // would hand another company a live invite.
    const { exportable, excludedTables } = selectExportableTables(
      catalog([table("job"), table("apiKey"), table("invite"), table("item")])
    );
    expect(exportable.map((t) => t.name)).toEqual(["job", "item"]);
    expect(excludedTables).toEqual(["apiKey", "invite"]);
  });

  // The old duplicated copy in check-backups.ts listed the whole SECRET_TABLES
  // constant regardless of the catalog, which would name a table the backup was
  // never going to contain.
});

describe("exportableColumns", () => {
  it("drops generated columns, which the database recomputes on load", () => {
    const t = table("job", [
      col("id"),
      col("total", { isGenerated: true }),
      col("companyId")
    ]);
    expect(exportableColumns(t).map((c) => c.name)).toEqual([
      "id",
      "companyId"
    ]);
  });
});
