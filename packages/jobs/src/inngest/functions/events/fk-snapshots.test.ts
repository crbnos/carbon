// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  SnapshotFieldEntry,
  TableConfig
} from "@carbon/database/audit.config";
import {
  auditConfig,
  fkDisplayHops,
  fkDisplayRegistry,
  getSnapshotFields
} from "@carbon/database/audit.config";
import { describe, expect, it } from "vitest";
import type { FkMapRow } from "./fk-snapshots";
import { parseFkMapRows, resolveSnapshotSpec } from "./fk-snapshots";

// resolveSnapshotSpec is the single decision point for "does this changed
// column get a human-readable snapshot, and from where" — these tests pin
// its precedence (override > schema FK + registry > nothing) so audit rows
// don't silently lose or misattribute snapshots.

const NO_OVERRIDES: ReadonlyMap<string, SnapshotFieldEntry> = new Map();

function fkMapOf(...rows: FkMapRow[]) {
  return parseFkMapRows(rows);
}

describe("resolveSnapshotSpec — automatic path (schema FK + registry)", () => {
  it("propagates hasCompanyId=false for global targets like user", () => {
    const fkMap = fkMapOf({
      tableName: "salesOrder",
      columnName: "assignee",
      targetTable: "user",
      targetHasCompanyId: false
    });
    expect(
      resolveSnapshotSpec("salesOrder", "assignee", NO_OVERRIDES, fkMap)
    ).toEqual({
      table: "user",
      displayColumns: ["fullName"],
      hasCompanyId: false
    });
  });

  it("returns null when the FK target has no registry entry", () => {
    const fkMap = fkMapOf({
      tableName: "job",
      columnName: "someObscureId",
      targetTable: "tableNobodyRegistered",
      targetHasCompanyId: true
    });
    expect(
      resolveSnapshotSpec("job", "someObscureId", NO_OVERRIDES, fkMap)
    ).toBeNull();
  });

  it("returns null for nested diff keys", () => {
    const fkMap = fkMapOf({
      tableName: "purchaseOrder",
      columnName: "supplierId",
      targetTable: "supplier",
      targetHasCompanyId: true
    });
    expect(
      resolveSnapshotSpec(
        "purchaseOrder",
        "notes.supplierId",
        NO_OVERRIDES,
        fkMap
      )
    ).toBeNull();
  });
});

describe("resolveSnapshotSpec — junction hops (fkDisplayHops)", () => {
  it("resolves a contact-junction FK to a two-stage hop spec", () => {
    // invoiceSupplierContactId → supplierContact (a link row with no name);
    // the display value is contact.fullName, one hop away.
    const fkMap = fkMapOf({
      tableName: "purchaseInvoice",
      columnName: "invoiceSupplierContactId",
      targetTable: "supplierContact",
      targetHasCompanyId: true
    });
    expect(
      resolveSnapshotSpec(
        "purchaseInvoice",
        "invoiceSupplierContactId",
        NO_OVERRIDES,
        fkMap
      )
    ).toEqual({
      table: "supplierContact",
      displayColumns: ["fullName"],
      hasCompanyId: true,
      // "contact" has no FK entry in this map, so tenancy defaults to
      // scoped — correct, contact is tenant-scoped.
      hop: { column: "contactId", table: "contact", hasCompanyId: true }
    });
  });
});

describe("resolveSnapshotSpec — overrides (declared snapshotFields)", () => {
  const override: SnapshotFieldEntry = {
    column: "supplierId",
    table: "supplier",
    displayColumns: ["name", "readableId"]
  };
  const overrides = new Map([["supplierId", override]]);

  it("defaults to tenant-scoped when the override target disagrees with the schema FK", () => {
    const fkMap = fkMapOf({
      tableName: "purchaseOrder",
      columnName: "supplierId",
      targetTable: "someOtherTable",
      targetHasCompanyId: false
    });
    const spec = resolveSnapshotSpec(
      "purchaseOrder",
      "supplierId",
      overrides,
      fkMap
    );
    expect(spec?.table).toBe("supplier");
    expect(spec?.hasCompanyId).toBe(true);
  });
});

describe("fkDisplayHops / fkDisplayRegistry invariants", () => {
  const hopTables = Object.keys(fkDisplayHops);

  it("no table appears in both the hops and the registry", () => {
    // Resolution checks hops before the registry, so a table in both would
    // leave the registry entry as silently-dead config.
    for (const table of hopTables) {
      expect(
        (fkDisplayRegistry as Record<string, unknown>)[table],
        `"${table}" is in fkDisplayHops AND fkDisplayRegistry — hops win, so the registry entry is dead config; remove one of the two`
      ).toBeUndefined();
    }
  });

  it("no snapshotFields override targets a hop table", () => {
    // Overrides are single-hop: one pointing at a junction would freeze the
    // junction's raw columns, and its column set could collide with the
    // hop's in the same batched lookup. Point overrides at tables whose
    // display columns are reachable in one hop.
    for (const entity of Object.values(auditConfig.entities)) {
      for (const [tableName, tableConfig] of Object.entries(entity.tables)) {
        for (const snap of getSnapshotFields(tableConfig as TableConfig)) {
          expect(
            hopTables,
            `snapshotFields override ${tableName}.${snap.column} targets hop table "${snap.table}"`
          ).not.toContain(snap.table);
        }
      }
    }
  });
});
