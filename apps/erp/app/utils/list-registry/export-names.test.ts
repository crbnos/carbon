// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { timecardDuration } from "~/modules/people/ui/Timecards/timecard-duration";
import { withExportNames } from "./export-names.server";
import {
  exportListRows,
  type ListRowsContext,
  uncoveredExportColumns
} from "./index.server";
import { storageTypesList } from "./inventory.server";
import { purchaseOrdersList } from "./purchasing.server";

const tables: Record<string, Record<string, string>[]> = {
  supplier: [{ id: "sup_1", name: "Acme" }],
  employees: [{ id: "user_1", name: "Ada Lovelace" }],
  shippingMethod: [{ id: "ship_1", name: "Courier" }],
  item: [{ id: "item_1", name: "Bracket", readableIdWithRevision: "PRT-1.A" }]
};

function context(queries: string[] = []): ListRowsContext {
  const client = {
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        in: (_column: string, ids: string[]) => {
          queries.push(table);
          return Promise.resolve({
            data: (tables[table] ?? []).filter((row) => ids.includes(row.id!)),
            error: null
          });
        }
      };
      return query;
    }
  };
  return { client: client as never, companyId: "company_1", userId: "user_1" };
}

describe("names in the background CSV export", () => {
  it("writes the name for an id the browser also swaps, without an entry", async () => {
    const [row] = await withExportNames(
      [{ supplierId: "sup_1", itemId: "item_1" }],
      undefined,
      new Set(),
      context()
    );
    expect(row).toMatchObject({ supplierId: "Acme", itemId: "Bracket" });
  });

  it("joins the names of an id array and keeps an id it cannot name", async () => {
    const [row] = await withExportNames(
      [{ suppliers: ["sup_1", "sup_gone"] }],
      { suppliers: "supplier" },
      new Set(),
      context()
    );
    expect(row).toMatchObject({ suppliers: "Acme, sup_gone" });
  });

  it("writes a name under its own key from another field", async () => {
    const [row] = await withExportNames(
      [{ itemId: "item_1" }],
      { itemId: "item", itemName: { source: "itemName", from: "itemId" } },
      new Set(),
      context()
    );
    expect(row).toMatchObject({ itemId: "PRT-1.A", itemName: "Bracket" });
  });

  it("leaves a column to the list's export value of the same key", async () => {
    const [row] = await withExportNames(
      [{ customerId: "cus_1" }],
      undefined,
      new Set(["customerId"]),
      context()
    );
    expect(row).toMatchObject({ customerId: "cus_1" });
  });

  it("looks up a default id column only when the file has it", async () => {
    const queries: string[] = [];
    const [row] = await withExportNames(
      [{ supplierId: "sup_1" }],
      undefined,
      new Set(),
      context(queries),
      ["name"]
    );
    expect(row).toMatchObject({ supplierId: "sup_1" });
    expect(queries).toEqual([]);
  });

  it("keeps a value that holds no id", async () => {
    const [row] = await withExportNames(
      [{ code: 42 }],
      { code: "supplier" },
      new Set(),
      context()
    );
    expect(row).toMatchObject({ code: 42 });
  });

  it("reads each name table once per page", async () => {
    const queries: string[] = [];
    await withExportNames(
      [{ supplierId: "sup_1" }, { supplierId: "sup_1" }],
      undefined,
      new Set(),
      context(queries)
    );
    expect(queries).toEqual(["supplier"]);
  });

  it("writes a purchase order's supplier, shipping method and people by name", async () => {
    const [row] = await exportListRows(
      purchaseOrdersList,
      [
        {
          supplierId: "sup_1",
          shippingMethodId: "ship_1",
          updatedBy: "user_1",
          assigneeFullName: "Grace Hopper",
          receivedQuantity: 2,
          receivableQuantity: 5
        } as never
      ],
      context()
    );
    expect(row).toMatchObject({
      supplierId: "Acme",
      shippingMethodId: "Courier",
      updatedBy: "Ada Lovelace",
      assignee: "Grace Hopper",
      received: "2/5"
    });
  });

  it("writes Non-nettable as the table shows it", async () => {
    const [row] = await exportListRows(
      storageTypesList,
      [{ nettable: false } as never],
      context()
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
