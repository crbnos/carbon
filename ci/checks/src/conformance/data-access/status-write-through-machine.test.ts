// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { machineName } from "../../sources/lifecycle-columns";
import { statusWriteThroughMachine } from "./status-write-through-machine";

const FILE = "apps/erp/app/modules/sales/sales.service.ts";

const COLUMN_TYPES = new Map<string, Map<string, string>>([
  [
    "salesOrder",
    new Map([["status", `Database["public"]["Enums"]["salesOrderStatus"]`]])
  ],
  [
    "accountingPeriod",
    new Map([
      ["closeStatus", `Database["public"]["Enums"]["periodCloseStatus"]`]
    ])
  ]
]);

const snippets = (ts: string) =>
  statusWriteThroughMachine
    .find({ files: [{ file: FILE, contents: ts }], columnTypes: COLUMN_TYPES })
    .map((v) => v.snippet);

describe("status-write-through-machine", () => {
  it("names the machine after its table and column", () => {
    expect(machineName("accountingPeriod", "closeStatus")).toBe(
      "accountingPeriodCloseStatus"
    );
  });

  it("status-write-through-machine flags a status write guarded by a hand-written list", () => {
    expect(
      snippets(`export async function closeSalesOrder(client, id) {
  return client
    .from("salesOrder")
    .update({ status: "Closed" })
    .eq("id", id)
    .in("status", ["Confirmed", "In Progress"]);
}
`)
    ).toEqual(["closeSalesOrder: salesOrder.status"]);
  });

  it("passes a supabase write whose predicate is the machine's from-states", () => {
    expect(
      snippets(`export async function closeSalesOrder(client, id) {
  return client
    .from("salesOrder")
    .update({ status: "Closed" })
    .eq("id", id)
    .in("status", salesOrderStatus.from("Closed"));
}
`)
    ).toEqual([]);
  });

  it("passes a Kysely write whose predicate is the machine's from-states", () => {
    expect(
      snippets(`export async function closePeriod(db, id) {
  return db
    .updateTable("accountingPeriod")
    .set({ closeStatus: "Closed" })
    .where("id", "=", id)
    .where("closeStatus", "in", accountingPeriodCloseStatus.from("Closed"))
    .execute();
}
`)
    ).toEqual([]);
  });

  it("passes a write in a function that asked the machine before writing", () => {
    expect(
      snippets(`export async function moveSalesOrder(db, id, to) {
  const locked = await db.selectFrom("salesOrder").select("status").where("id", "=", id).forUpdate().executeTakeFirst();
  if (!salesOrderStatus.can(locked.status, to)) {
    return { error: salesOrderStatus.refusal(locked.status, to) };
  }
  return db.updateTable("salesOrder").set({ status: to }).where("id", "=", id).execute();
}
`)
    ).toEqual([]);
  });

  it("passes a write whose predicate is a local computed from the machine", () => {
    expect(
      snippets(`export async function moveSalesOrder(client, id, to, among) {
  const allowed = salesOrderStatus.from(to);
  return client
    .from("salesOrder")
    .update({ status: to })
    .eq("id", id)
    .in("status", among ? allowed.filter((s) => among.includes(s)) : allowed);
}
`)
    ).toEqual([]);
  });

  it("status-write-through-machine flags a blind write beside a guarded one in the same function", () => {
    expect(
      snippets(`export async function cancelAndClose(client, id) {
  await client.from("salesOrder").update({ status: "Cancelled" }).eq("id", id).in("status", salesOrderStatus.from("Cancelled"));
  return client.from("salesOrder").update({ status: "Closed" }).eq("id", id);
}
`)
    ).toEqual(["cancelAndClose: salesOrder.status"]);
  });

  it("status-write-through-machine flags a write made before the machine is asked", () => {
    expect(
      snippets(`export async function moveSalesOrder(db, id, to, current) {
  await db.updateTable("salesOrder").set({ status: to }).where("id", "=", id).execute();
  return salesOrderStatus.can(current, to);
}
`)
    ).toEqual(["moveSalesOrder: salesOrder.status"]);
  });

  it("flags a write when only another column's machine was asked", () => {
    expect(
      snippets(`export async function closeBoth(client, id) {
  await client.from("accountingPeriod").update({ closeStatus: "Closed" }).in("closeStatus", accountingPeriodCloseStatus.from("Closed"));
  return client.from("salesOrder").update({ status: "Closed" }).eq("id", id);
}
`)
    ).toEqual(["closeBoth: salesOrder.status"]);
  });

  it("passes an updateRowsById handed the column's machine", () => {
    expect(
      snippets(`export async function postShipment(db, companyId, updates) {
  const rows = [];
  rows.push({ id: "a", data: { status: "Closed", quantity: 1 } });
  await updateRowsById(db, "salesOrder", companyId, rows, salesOrderStatus);
}
`)
    ).toEqual([]);
  });

  it("status-write-through-machine flags an updateRowsById that sets a status with no machine", () => {
    expect(
      snippets(`export async function postShipment(db, companyId) {
  const rows = [];
  rows.push({ id: "a", data: { status: "Closed", quantity: 1 } });
  await updateRowsById(db, "salesOrder", companyId, rows);
}
`)
    ).toEqual(["postShipment: salesOrder.status"]);
  });
});
