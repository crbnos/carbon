// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Applying Transfer and Borrow planning actions: each claimed action becomes
// one Draft project stock transfer, or the whole batch changes nothing.
import { expect, it } from "vitest";
import { applyTransferPlanningActions } from "~/modules/projects/projects.service";
import {
  alwaysPostFixture,
  seed,
  USER
} from "./fixtures/always-post";
import {
  connectLocalTestDatabase,
  hasLocalDatabase
} from "./fixtures/local-database";
import { seedPlanningAction, seedPlanningWeeks } from "./fixtures/planning";

async function planningFixture() {
  const f = await alwaysPostFixture();
  const { weeks, cleanup } = await seedPlanningWeeks(f, 1, "2094-01-04");
  const projectA = `${f.prefix}-project-a`;
  const projectB = `${f.prefix}-project-b`;
  await seed(f, async (trx) => {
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
        .execute(),
    async cleanup() {
      await cleanup();
      await f.cleanup();
    }
  };
}

type PlanningFixture = Awaited<ReturnType<typeof planningFixture>>;
const planningTest = (
  name: string,
  run: (f: PlanningFixture) => Promise<void>
) =>
  it.skipIf(!hasLocalDatabase)(
    name,
    async () => {
      const f = await planningFixture();
      try {
        await run(f);
      } finally {
        await f.cleanup();
      }
    },
    60_000
  );

planningTest(
  "each action becomes a Draft transfer with one line, linked to it",
  async (f) => {
    const transfer = await f.action("1-transfer");
    const borrow = await f.borrow("2-borrow");
    const result = await f.apply([transfer, borrow]);
    const rows = await f.transfers();
    const shared = {
      id: expect.any(String),
      projectStockTransferId: expect.stringMatching(/^PST-/),
      status: "Draft",
      toProjectId: f.projectA,
      locationId: f.locationId,
      itemId: f.partId,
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
        fromProjectId: f.projectB,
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
    expect(await f.actions()).toEqual(
      rows.map((row) => ({
        id: row.planningActionId,
        status: "Actioned",
        projectStockTransferId: row.id
      }))
    );
  }
);

planningTest(
  "an action that cannot become a transfer leaves the whole batch open",
  async (f) => {
    const good = await f.action("1-good");
    const refused: [string, RegExp][] = [
      [
        await f.borrow("2-no-payback", { triggerValues: null }),
        /no payback date/
      ],
      [
        await f.action("3-nothing", {
          suggestedQuantity: 0,
          toProjectId: f.projectB
        }),
        /no quantity/
      ],
      [
        await f.action("4-order", { type: "Order", toProjectId: null }),
        /not a Transfer or a Borrow/
      ]
    ];
    const before = await f.actions();
    for (const [id, message] of refused) {
      const result = await f.apply([good, id]);
      expect(result).toEqual({
        applied: [],
        transfers: [],
        errors: [expect.stringMatching(message)]
      });
      expect(await f.actions()).toEqual(before);
      expect(await f.transfers()).toEqual([]);
    }
    const denied = await f.apply([good], { canEditProjects: false });
    expect(denied.errors).toHaveLength(1);
    expect(await f.actions()).toEqual(before);
  }
);

planningTest(
  "an action is applied once, and only in its own company",
  async (f) => {
    const other = await planningFixture();
    try {
      const id = await f.action("a");
      const again = {
        applied: [],
        transfers: [],
        errors: [`Planning action ${id} was already applied`]
      };
      expect(await f.apply([id], { companyId: other.companyId })).toEqual(
        again
      );
      expect(await f.transfers()).toEqual([]);
      expect(await f.actions()).toMatchObject([{ status: "Open" }]);

      expect((await f.apply([id])).applied).toEqual([id]);
      expect(await f.apply([id])).toEqual(again);
      expect(await f.transfers()).toHaveLength(1);
    } finally {
      await other.cleanup();
    }
  }
);

planningTest(
  "two people applying one action at the same time create one transfer",
  async (f) => {
    const id = await f.action("a");
    const second = await connectLocalTestDatabase();
    try {
      const results = await Promise.all([
        f.apply([id]),
        f.apply([id], { db: second })
      ]);
      expect(results.map((result) => result.applied).sort()).toEqual([
        [],
        [id]
      ]);
      expect(await f.transfers()).toHaveLength(1);
    } finally {
      await second.destroy();
    }
  }
);
