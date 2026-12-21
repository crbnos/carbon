// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Applying Transfer and Borrow planning actions: each claimed action becomes
// one Draft project stock transfer, or the whole batch changes nothing.
import { createCompany, USER, seedBatch } from "@tests/helpers/company";
import { type Db } from "@tests/helpers/database";
import { seedPlanningAction, seedPlanningWeeks } from "@tests/helpers/planning";
import { expect, test } from "@tests/helpers/test";
import { applyTransferPlanningActions } from "~/modules/projects/projects.service";

async function createPlanning(db: Db) {
  const f = await createCompany(db);
  const weeks = await seedPlanningWeeks(f, 1, "2094-01-04");
  const projectA = `${f.prefix}-project-a`;
  const projectB = `${f.prefix}-project-b`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("project")
      .values(
        [projectA, projectB].map((id) => ({
          id,
          name: id,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("sequence")
      .values({
        table: "projectStockTransfer",
        name: "Project stock transfer",
        prefix: "PST-",
        companyId: f.companyId
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  });
  const action = (
    key: string,
    row: Partial<Parameters<typeof seedPlanningAction>[1]> = {}
  ) =>
    seedPlanningAction(f, {
      key,
      type: "Transfer",
      periodId: weeks[0]!.id,
      toProjectId: projectA,
      suggestedQuantity: 8,
      reason: "Common stock not needed within the horizon",
      ...row
    });
  return {
    ...f,
    projectA,
    projectB,
    action,
    borrow: (key: string, row: Parameters<typeof action>[1] = {}) =>
      action(key, {
        type: "Borrow",
        fromProjectId: projectB,
        suggestedQuantity: 4,
        triggerValues: JSON.stringify({ paybackDueDate: "2094-01-28" }),
        ...row
      }),
    apply: (
      planningActionIds: string[],
      { db = f.db, companyId = f.companyId, canEditProjects = true } = {}
    ) =>
      applyTransferPlanningActions({
        db,
        companyId,
        userId: USER,
        planningActionIds,
        canEditProjects
      }),
    actions: () =>
      f.db
        .selectFrom("planningAction")
        .select(["id", "status", "projectStockTransferId"])
        .where("companyId", "=", f.companyId)
        .orderBy("id")
        .execute(),
    transfers: () =>
      f.db
        .selectFrom("projectStockTransfer as header")
        .innerJoin(
          "projectStockTransferLine as line",
          "line.projectStockTransferId",
          "header.id"
        )
        .select([
          "header.id",
          "header.projectStockTransferId",
          "header.planningActionId",
          "header.type",
          "header.status",
          "header.fromProjectId",
          "header.toProjectId",
          "header.paybackDueDate",
          "header.locationId",
          "header.reason",
          "line.itemId",
          "line.quantity"
        ])
        .where("header.companyId", "=", f.companyId)
        .where("line.companyId", "=", f.companyId)
        .orderBy("header.planningActionId")
        .execute()
  };
}

test("each action becomes a Draft transfer with one line, linked to it", async ({
  db
}) => {
  const planning = await createPlanning(db);
  const transfer = await planning.action("1-transfer");
  const borrow = await planning.borrow("2-borrow");
  const result = await planning.apply([transfer, borrow]);
  const rows = await planning.transfers();
  const shared = {
    id: expect.any(String),
    projectStockTransferId: expect.stringMatching(/^PST-/),
    status: "Draft",
    toProjectId: planning.projectA,
    locationId: planning.locationId,
    itemId: planning.partId,
    reason: "Common stock not needed within the horizon"
  };
  expect(rows).toEqual([
    {
      ...shared,
      planningActionId: transfer,
      type: "Transfer",
      fromProjectId: null,
      paybackDueDate: null,
      quantity: 8
    },
    {
      ...shared,
      planningActionId: borrow,
      type: "Borrow",
      fromProjectId: planning.projectB,
      paybackDueDate: "2094-01-28",
      quantity: 4
    }
  ]);
  expect(result).toEqual({
    applied: expect.arrayContaining([transfer, borrow]),
    transfers: expect.arrayContaining(
      rows.map(({ id, projectStockTransferId }) => ({
        id,
        projectStockTransferId
      }))
    ),
    errors: []
  });
  expect(await planning.actions()).toEqual(
    rows.map((row) => ({
      id: row.planningActionId,
      status: "Actioned",
      projectStockTransferId: row.id
    }))
  );
});

test("an action that cannot become a transfer leaves the whole batch open", async ({
  db
}) => {
  const planning = await createPlanning(db);
  const good = await planning.action("1-good");
  const refused: [string, RegExp][] = [
    [
      await planning.borrow("2-no-payback", { triggerValues: null }),
      /no payback date/
    ],
    [
      await planning.action("3-nothing", {
        suggestedQuantity: 0,
        toProjectId: planning.projectB
      }),
      /no quantity/
    ],
    [
      await planning.action("4-order", { type: "Order", toProjectId: null }),
      /not a Transfer or a Borrow/
    ]
  ];
  const before = await planning.actions();
  for (const [id, message] of refused) {
    const result = await planning.apply([good, id]);
    expect(result).toEqual({
      applied: [],
      transfers: [],
      errors: [expect.stringMatching(message)]
    });
    expect(await planning.actions()).toEqual(before);
    expect(await planning.transfers()).toEqual([]);
  }
  const denied = await planning.apply([good], { canEditProjects: false });
  expect(denied.errors).toHaveLength(1);
  expect(await planning.actions()).toEqual(before);
});

test("an action is applied once, and only in its own company", async ({
  db
}) => {
  const planning = await createPlanning(db);
  const otherCompany = await createCompany(db);
  const id = await planning.action("a");
  const again = {
    applied: [],
    transfers: [],
    errors: [`Planning action ${id} was already applied`]
  };
  expect(
    await planning.apply([id], { companyId: otherCompany.companyId })
  ).toEqual(again);
  expect(await planning.transfers()).toEqual([]);
  expect(await planning.actions()).toMatchObject([{ status: "Open" }]);

  expect((await planning.apply([id])).applied).toEqual([id]);
  expect(await planning.apply([id])).toEqual(again);
  expect(await planning.transfers()).toHaveLength(1);
});

test("two people applying one action at the same time create one transfer", async ({
  connect,
  db
}) => {
  const planning = await createPlanning(db);
  const id = await planning.action("a");
  const second = await connect();
  const results = await Promise.all([
    planning.apply([id]),
    planning.apply([id], { db: second })
  ]);
  expect(results.map((result) => result.applied).sort()).toEqual([[], [id]]);
  expect(await planning.transfers()).toHaveLength(1);
});
