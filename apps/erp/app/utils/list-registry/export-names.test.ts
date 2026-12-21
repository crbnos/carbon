// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { timecardDuration } from "~/modules/people/ui/Timecards/timecard-duration";
import {
  type ExportNameColumn,
  exportNameColumns,
  writeExportNames
} from "./export-names.server";
import { withExportValues } from "./export-values";
import { uncoveredExportColumns } from "./index.server";
import { storageTypesList } from "./inventory.server";
import { purchaseOrdersList } from "./purchasing.server";

const names = new Map([
  ["supplier", new Map([["sup_1", "Acme"]])],
  ["item", new Map([["item_1", "PRT-1.A"]])],
  ["itemName", new Map([["item_1", "Bracket"]])]
] as const);

const column = (key: string, source: ExportNameColumn["source"]) => ({
  key,
  source,
  from: key
});

describe("names in the background CSV export", () => {
  it("joins the names of an id array and keeps an id it cannot name", () => {
    const [row] = writeExportNames(
      [{ suppliers: ["sup_1", "sup_gone"] }],
      [column("suppliers", "supplier")],
      names
    );
    expect(row).toEqual({ suppliers: "Acme, sup_gone" });
  });

  it("writes a name under its own key from another field", () => {
    const first = { itemId: "item_1" };
    const columns = exportNameColumns(
      first,
      { itemId: "item", itemName: { source: "itemName", from: "itemId" } },
      new Set()
    );
    expect(writeExportNames([first], columns, names)).toEqual([
      { itemId: "PRT-1.A", itemName: "Bracket" }
    ]);
  });

  it("looks up a default id column only when the file has it", () => {
    expect(
      exportNameColumns({ supplierId: "sup_1" }, undefined, new Set(), ["name"])
    ).toEqual([]);
  });

  it("keeps a value that holds no id", () => {
    const [row] = writeExportNames(
      [{ code: 42 }],
      [column("code", "supplier")],
      names
    );
    expect(row).toEqual({ code: 42 });
  });

  it("names a purchase order's supplier, shipping method, payment term and people", () => {
    const row = { supplierId: "sup_1", shippingMethodId: "ship_1" };
    expect(
      exportNameColumns(
        row,
        purchaseOrdersList.exportNames,
        new Set(Object.keys(purchaseOrdersList.exportValues ?? {}))
      )
    ).toEqual([
      column("supplierId", "supplier"),
      column("shippingMethodId", "shippingMethod"),
      column("paymentTermId", "paymentTerm"),
      column("updatedBy", "person")
    ]);
  });

  it("writes a purchase order's assignee and its received quantity", () => {
    const [row] = withExportValues(
      [
        {
          assigneeFullName: "Grace Hopper",
          receivedQuantity: 2,
          receivableQuantity: 5
        } as never
      ],
      purchaseOrdersList.exportValues!
    );
    expect(row).toMatchObject({ assignee: "Grace Hopper", received: "2/5" });
  });

  it("writes Non-nettable as the table shows it", () => {
    const [row] = withExportValues(
      [{ nettable: false } as never],
      storageTypesList.exportValues!
    );
    expect(row).toMatchObject({ nettable: true });
  });
});

describe("columns a background export cannot compute", () => {
  it("names a computed column the list has no value or name for", () => {
    expect(
      uncoveredExportColumns({ exportValues: { a: () => 1 } }, [
        { key: "a", computed: true },
        { key: "b", computed: true },
        { key: "c" },
        { key: "supplierId", computed: true }
      ])
    ).toEqual(["b"]);
  });
});

describe("timecard duration", () => {
  it("counts hours and minutes from clock-in to clock-out", () => {
    expect(
      timecardDuration("2026-12-03T08:00:00+00:00", "2026-12-03T16:45:00+00:00")
    ).toBe("8h 45m");
  });

  it("is a dash for a time it cannot read", () => {
    expect(timecardDuration("2026-12-03 08:00:00", null)).toBe("—");
  });

  it("is a dash without a clock-in", () => {
    expect(timecardDuration(null, null)).toBe("—");
  });
});
