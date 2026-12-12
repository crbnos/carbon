// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
import { KANBAN_REPLENISHMENT_NOTE_PREFIX } from "@carbon/database/stock-transfer";
import { type Kanban, createKanban } from "@tests/helpers/kanban";
import { expect, test } from "@tests/helpers/test";
import { replenishKanban } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

async function replenish(
  f: Kanban,
  input:
    | { mode: "scan"; kanbanId: string }
    | { mode: "level"; kanbanIds: string[] }
) {
  const result = await invokePosting(
    { db: f.db, companyId: f.companyId, userId: "system" },
    "kanban-replenish",
    input,
    replenishKanban
  );
  if (result.error) throw result.error;
  return result.data;
}

function transfers(f: Kanban) {
  return f.db
    .selectFrom("stockTransfer")
    .select(["id", "kanbanId", "status", "createdBy", "notes"])
    .where("companyId", "=", f.companyId)
    .orderBy("stockTransferId")
    .execute();
}

function lines(f: Kanban, stockTransferId: string) {
  return f.db
    .selectFrom("stockTransferLine")
    .select(["id", "fromStorageUnitId", "toStorageUnitId", "quantity"])
    .where("companyId", "=", f.companyId)
    .where("stockTransferId", "=", stockTransferId)
    .execute();
}

function first<T>(rows: T[]): T {
  const [row] = rows;
  if (row === undefined) throw new Error("expected at least one row");
  return row;
}

function noteText(notes: unknown): string {
  const doc = (typeof notes === "string" ? JSON.parse(notes) : notes) as {
    content: { content: { text: string }[] }[];
  };
  return first(first(doc.content).content).text;
}

test("level mode at or above the level writes nothing", async ({ db }) => {
  const kanban = await createKanban(db);
  await kanban.adjustToBin(12);
  const { results } = await replenish(kanban, {
    mode: "level",
    kanbanIds: [kanban.kanbanId]
  });
  expect(results).toEqual([
    { kanbanId: kanban.kanbanId, outcome: "at-level", projectedQuantity: 12 }
  ]);
  expect(await transfers(kanban)).toHaveLength(0);
});

test("level mode below the level creates one Released kanban transfer", async ({
  db
}) => {
  const kanban = await createKanban(db);
  await kanban.adjustToBin(9);
  const { results } = await replenish(kanban, {
    mode: "level",
    kanbanIds: [kanban.kanbanId]
  });
  expect(results).toHaveLength(1);
  expect(first(results).outcome).toBe("created");

  const all = await transfers(kanban);
  expect(all).toHaveLength(1);
  const transfer = first(all);
  expect(transfer.kanbanId).toBe(kanban.kanbanId);
  expect(transfer.status).toBe("Released");
  expect(transfer.createdBy).toBe("system");
  expect(noteText(transfer.notes)).toBe(
    `${KANBAN_REPLENISHMENT_NOTE_PREFIX} — KB-TEST-ITEM, A → B, 5 EA. Signal: level 10 (projected 9).`
  );

  expect(await lines(kanban, transfer.id)).toEqual([
    expect.objectContaining({
      fromStorageUnitId: kanban.fromId,
      toStorageUnitId: kanban.toId,
      quantity: 5
    })
  ]);
});

test("picking the transfer in full does not re-fire, a further draw-down does", async ({
  db
}) => {
  const kanban = await createKanban(db);
  await kanban.adjustToBin(9);
  await replenish(kanban, { mode: "level", kanbanIds: [kanban.kanbanId] });
  const transfer = first(await transfers(kanban));
  const line = first(await lines(kanban, transfer.id));

  await db
    .updateTable("stockTransferLine")
    .set({ pickedQuantity: 5 })
    .where("id", "=", line.id)
    .where("companyId", "=", kanban.companyId)
    .execute();
  await kanban.adjustFromBin(-5);
  await kanban.adjustToBin(5);

  const afterPick = await replenish(kanban, {
    mode: "level",
    kanbanIds: [kanban.kanbanId]
  });
  expect(afterPick.results).toEqual([
    { kanbanId: kanban.kanbanId, outcome: "at-level", projectedQuantity: 14 }
  ]);

  await kanban.adjustToBin(-6);
  const afterDrawDown = await replenish(kanban, {
    mode: "level",
    kanbanIds: [kanban.kanbanId]
  });
  expect(first(afterDrawDown.results).outcome).toBe("created");
  expect(await transfers(kanban)).toHaveLength(2);
});

test("scan mode creates a transfer even above the level", async ({ db }) => {
  const kanban = await createKanban(db);
  await kanban.adjustToBin(12);
  const { results } = await replenish(kanban, {
    mode: "scan",
    kanbanId: kanban.kanbanId
  });
  expect(first(results).outcome).toBe("created");

  const transfer = first(await transfers(kanban));
  expect(transfer.kanbanId).toBe(kanban.kanbanId);
  expect(noteText(transfer.notes)).toContain("Signal: scan by");
});

test("the database refuses a Transfer kanban whose From equals its To", async ({
  db
}) => {
  const kanban = await createKanban(db);
  await expect(
    db
      .updateTable("kanban")
      .set({ fromStorageUnitId: kanban.toId })
      .where("id", "=", kanban.kanbanId)
      .where("companyId", "=", kanban.companyId)
      .execute()
  ).rejects.toMatchObject({
    code: "23514",
    cause: { constraint: "kanban_transfer_distinct_storage_units_check" }
  });
});

test("a kanban id outside the company gets no outcome and no transfer", async ({
  db
}) => {
  const kanban = await createKanban(db);
  const { results } = await replenish(kanban, {
    mode: "level",
    kanbanIds: ["kb-not-in-this-company"]
  });
  expect(results).toEqual([]);
  expect(await transfers(kanban)).toHaveLength(0);
});

test("a storage unit at another location is refused (CWE-639)", async ({
  db
}) => {
  const kanban = await createKanban(db);
  await db
    .insertInto("location")
    .values({
      id: `${kanban.companyId}-elsewhere`,
      name: "Elsewhere",
      addressLine1: "2 Test Way",
      city: "Testville",
      postalCode: "00000",
      timezone: "America/New_York",
      companyId: kanban.companyId,
      createdBy: "system"
    })
    .execute();
  await db
    .updateTable("storageUnit")
    .set({ locationId: `${kanban.companyId}-elsewhere` })
    .where("id", "=", kanban.fromId)
    .where("companyId", "=", kanban.companyId)
    .execute();

  const { results } = await replenish(kanban, {
    mode: "scan",
    kanbanId: kanban.kanbanId
  });
  expect(results).toEqual([
    {
      kanbanId: kanban.kanbanId,
      outcome: "invalid",
      reason: "Storage unit does not belong to the kanban location"
    }
  ]);
  expect(await transfers(kanban)).toHaveLength(0);
});

test("a level far above the quantity is reached in one signal", async ({
  db
}) => {
  const kanban = await createKanban(db);
  await db
    .updateTable("kanban")
    .set({ replenishmentLevel: 20 })
    .where("id", "=", kanban.kanbanId)
    .where("companyId", "=", kanban.companyId)
    .execute();

  const initial = await replenish(kanban, {
    mode: "level",
    kanbanIds: [kanban.kanbanId]
  });
  expect(first(initial.results).outcome).toBe("created");
  const transfer = first(await transfers(kanban));
  expect(await lines(kanban, transfer.id)).toEqual([
    expect.objectContaining({ quantity: 20 })
  ]);
  expect(noteText(transfer.notes)).toContain(
    "20 EA. Signal: level 20 (projected 0)."
  );

  const second = await replenish(kanban, {
    mode: "level",
    kanbanIds: [kanban.kanbanId]
  });
  expect(second.results).toEqual([
    { kanbanId: kanban.kanbanId, outcome: "at-level", projectedQuantity: 20 }
  ]);
});

test("two kanbans on one item and To storage unit share the supply", async ({
  db
}) => {
  const kanban = await createKanban(db);
  const secondKanbanId = `${kanban.kanbanId}-2`;
  await db
    .insertInto("kanban")
    .values({
      id: secondKanbanId,
      itemId: kanban.itemId,
      replenishmentSystem: "Transfer",
      quantity: 5,
      replenishmentLevel: 10,
      locationId: kanban.locationId,
      fromStorageUnitId: kanban.fromId,
      storageUnitId: kanban.toId,
      companyId: kanban.companyId,
      createdBy: "system"
    })
    .execute();

  const { results } = await replenish(kanban, {
    mode: "level",
    kanbanIds: [kanban.kanbanId, secondKanbanId]
  });
  expect(results.map((r) => r.outcome).sort()).toEqual(["at-level", "created"]);
  // One transfer covers both: two kanban quantities of 5 reach level 10.
  const all = await transfers(kanban);
  expect(all).toHaveLength(1);
  expect(await lines(kanban, first(all).id)).toEqual([
    expect.objectContaining({ quantity: 10 })
  ]);
});

test("a kanban transfer reopened to Draft still counts as supply", async ({
  db
}) => {
  const kanban = await createKanban(db);
  await kanban.adjustToBin(9);
  await replenish(kanban, { mode: "level", kanbanIds: [kanban.kanbanId] });
  const transfer = first(await transfers(kanban));
  await db
    .updateTable("stockTransfer")
    .set({ status: "Draft" })
    .where("id", "=", transfer.id)
    .where("companyId", "=", kanban.companyId)
    .execute();

  const { results } = await replenish(kanban, {
    mode: "level",
    kanbanIds: [kanban.kanbanId]
  });
  expect(results).toEqual([
    { kanbanId: kanban.kanbanId, outcome: "at-level", projectedQuantity: 14 }
  ]);
  expect(await transfers(kanban)).toHaveLength(1);
});
