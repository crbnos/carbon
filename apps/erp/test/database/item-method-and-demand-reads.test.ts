// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import { sql, type Transaction } from "kysely";
import { expect } from "vitest";
import {
  duplicateMethodOperationStep,
  getItemDemand,
  getUnreleasedChangeOrderIssue,
  getUnreleasedChangeOrderItems,
  upsertMethodMaterial
} from "~/modules/items/items.service";
import {
  alwaysPostFixture,
  type Fixture,
  seed,
  USER
} from "./fixtures/always-post";
import { postgrestTest } from "./fixtures/local-supabase";
import { seedPlanningWeeks } from "./fixtures/planning";

type Client = Parameters<Parameters<typeof postgrestTest>[1]>[0];

/** `seed`, answering what it wrote. */
async function seeded<T>(
  f: Fixture,
  write: (trx: Transaction<KyselyDatabase>) => Promise<T>
): Promise<T> {
  let written: T;
  await seed(f, async (trx) => {
    written = await write(trx);
  });
  return written!;
}

const twoCompanies = (
  name: string,
  run: (client: Client, f: Fixture, other: Fixture) => Promise<void>
) =>
  postgrestTest(name, async (client) => {
    const f = await alwaysPostFixture();
    const other = await alwaysPostFixture();
    try {
      await run(client, f, other);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  });

async function changeOrder(
  f: Fixture,
  status: "Draft" | "Implementation" | "Done"
) {
  const id = `${f.prefix}-${status}`;
  await seed(f, (trx) =>
    trx
      .insertInto("changeOrder")
      .values({
        id,
        changeOrderId: id,
        name: id,
        status,
        openDate: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

const ownItem = (f: Fixture, itemId: string, changeOrderId: string | null) =>
  seed(f, async (trx) => {
    // The order may be another company's, which no write would save.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .updateTable("item")
      .set({ changeOrderId })
      .where("id", "=", itemId)
      .execute();
  });

twoCompanies(
  "an item is held by its own company's change order until that order is Done",
  async (client, f, other) => {
    const items = (itemIds: string[], companyId = f.companyId) =>
      getUnreleasedChangeOrderItems(client, { itemIds, companyId });
    const open = await changeOrder(f, "Implementation");
    const done = await changeOrder(f, "Done");
    const theirs = await changeOrder(other, "Draft");
    const all = [f.partId, f.assemblyId, f.serviceId];
    expect(await items(all)).toEqual({ data: [], error: null });

    // Release keeps the link: only the status says whether it is a draft.
    await ownItem(f, f.assemblyId, done);
    await ownItem(f, f.partId, open);
    await ownItem(f, f.serviceId, theirs);
    const { readableIdWithRevision } = await f.db
      .selectFrom("item")
      .select("readableIdWithRevision")
      .where("id", "=", f.partId)
      .executeTakeFirstOrThrow();
    expect(await items(all)).toEqual({
      data: [
        {
          itemId: f.partId,
          itemName: readableIdWithRevision,
          changeOrderReadableId: open
        }
      ],
      error: null
    });
    expect(await items(all, other.companyId)).toEqual({
      data: [],
      error: null
    });

    const issue = (itemId: string) =>
      getUnreleasedChangeOrderIssue(client, { itemId, companyId: f.companyId });
    expect(await issue(f.partId)).toContain(open);
    expect(await issue(f.assemblyId)).toBeNull();
    // `active` is not this guard's to judge.
    await seed(f, (trx) =>
      trx
        .updateTable("item")
        .set({ active: false })
        .where("id", "=", f.assemblyId)
        .execute()
    );
    expect(await issue(f.assemblyId)).toBeNull();
  }
);

twoCompanies(
  "a held item past one response page is found",
  async (client, f) => {
    const open = await changeOrder(f, "Draft");
    const ids = Array.from({ length: 1200 }, (_, n) => `${f.prefix}-many-${n}`);
    await seed(f, async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await sql`INSERT INTO "item" ("id", "readableId", "name", "type", "itemTrackingType", "replenishmentSystem", "companyId", "createdBy")
        SELECT id, id, id, 'Part', 'Inventory', 'Buy', ${f.companyId}, ${USER} FROM unnest(${ids}::text[]) AS id`.execute(
        trx
      );
    });
    await ownItem(f, ids[1100]!, open);
    const result = await getUnreleasedChangeOrderItems(client, {
      itemIds: ids,
      companyId: f.companyId
    });
    expect(result.error).toBeNull();
    expect(result.data.map(({ itemId }) => itemId)).toEqual([ids[1100]]);
  }
);

twoCompanies(
  "an item's demand is its own company's, at the location and in the periods asked for",
  async (client, f, other) => {
    const { weeks, cleanup } = await seedPlanningWeeks(f, 3, "2095-01-03");
    try {
      const at = {
        itemId: f.partId,
        locationId: f.locationId,
        periodId: weeks[0]!.id,
        companyId: f.companyId
      };
      const places = [
        at,
        { ...at, periodId: weeks[1]!.id },
        { ...at, periodId: weeks[2]!.id },
        { ...at, locationId: f.otherLocationId },
        { ...at, itemId: f.assemblyId },
        { ...at, companyId: other.companyId }
      ];
      await seed(f, async (trx) => {
        await sql`SET LOCAL session_replication_role = replica`.execute(trx);
        const by = { createdBy: USER, updatedBy: USER };
        for (const [index, place] of places.entries()) {
          const quantity = index + 1;
          await trx
            .insertInto("demandActual")
            .values({
              ...place,
              ...by,
              // No company in the primary key: theirs differs in another column.
              sourceType:
                place.companyId === f.companyId
                  ? "Sales Order"
                  : "Job Material",
              actualQuantity: quantity
            })
            .execute();
          // Every second place has no forecast or projection of its own.
          if (index === 1) continue;
          await trx
            .insertInto("demandForecast")
            .values({
              ...place,
              ...by,
              planningSegmentId:
                place.companyId === f.companyId ? "" : "theirs",
              forecastQuantity: 10 * quantity
            })
            .execute();
          if (place.companyId !== f.companyId) continue;
          await trx
            .insertInto("demandProjection")
            .values({ ...place, ...by, forecastQuantity: 100 * quantity })
            .execute();
        }
      });
      const demand = await getItemDemand(client, {
        itemId: f.partId,
        locationId: f.locationId,
        companyId: f.companyId,
        periods: [weeks[0]!.id, weeks[1]!.id]
      });
      expect(demand.error).toBeNull();
      expect(demand.actuals.map((row) => row.actualQuantity).sort()).toEqual([
        1, 2
      ]);
      expect(demand.forecasts.map((row) => row.forecastQuantity)).toEqual([10]);
      expect(demand.projections.map((row) => row.forecastQuantity)).toEqual([
        100
      ]);
      expect(
        await getItemDemand(client, {
          itemId: f.serviceId,
          locationId: f.locationId,
          companyId: f.companyId,
          periods: [weeks[0]!.id]
        })
      ).toEqual({ actuals: [], forecasts: [], projections: [], error: null });
    } finally {
      await cleanup();
    }
  }
);

/** The assembly's method with one operation and one material. */
async function method(f: Fixture) {
  const makeMethod = await f.db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", f.assemblyId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const processId = `${f.prefix}-process`;
  return seeded(f, async (trx) => {
    const created = { companyId: f.companyId, createdBy: USER };
    await trx
      .insertInto("process")
      .values({
        ...created,
        id: processId,
        name: "Assemble",
        defaultStandardFactor: "Hours/Piece"
      })
      .execute();
    const operation = await trx
      .insertInto("methodOperation")
      .values({
        ...created,
        makeMethodId: makeMethod.id,
        processId,
        description: "Assemble"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const material = await trx
      .insertInto("methodMaterial")
      .values({
        ...created,
        makeMethodId: makeMethod.id,
        itemId: f.partId,
        itemType: "Part",
        quantity: 2,
        unitOfMeasureCode: "EA"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return {
      makeMethodId: makeMethod.id,
      operationId: operation.id!,
      materialId: material.id!
    };
  });
}

postgrestTest(
  "a duplicated step goes last and keeps its slides, tools and materials",
  async (client) => {
    const f = await alwaysPostFixture();
    try {
      const { operationId, materialId } = await method(f);
      const created = { companyId: f.companyId, createdBy: USER };
      const { stepId, toolId } = await seeded(f, async (trx) => {
        const [step] = await trx
          .insertInto("methodOperationStep")
          .values(
            [
              { name: "Deburr", sortOrder: 2 },
              { name: "Wash", sortOrder: 5 }
            ].map((row) => ({
              ...created,
              ...row,
              operationId,
              type: "Task" as const
            }))
          )
          .returning("id")
          .execute();
        await trx
          .insertInto("methodOperationStepSlide")
          .values({
            ...created,
            stepId: step!.id!,
            imagePath: `${f.companyId}/x.png`,
            caption: "Both edges",
            sortOrder: 1
          })
          .execute();
        const tool = await trx
          .insertInto("methodOperationTool")
          .values({ ...created, operationId, toolId: f.partId })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("methodOperationToolStep")
          .values({
            methodOperationToolId: tool.id!,
            methodOperationStepId: step!.id!
          })
          .execute();
        await trx
          .insertInto("methodMaterialStep")
          .values({
            methodMaterialId: materialId,
            methodOperationStepId: step!.id!,
            quantity: 5
          })
          .execute();
        return { stepId: step!.id!, toolId: tool.id! };
      });

      const result = await duplicateMethodOperationStep(client, {
        id: stepId,
        companyId: f.companyId,
        createdBy: USER
      });
      expect(result.error).toBeNull();
      const copyId = result.data!.id;
      expect(
        await f.db
          .selectFrom("methodOperationStep")
          .select(["name", "operationId", "sortOrder", "companyId"])
          .where("id", "=", copyId)
          .execute()
      ).toEqual([
        {
          name: "Deburr (copy)",
          operationId,
          sortOrder: 6,
          companyId: f.companyId
        }
      ]);
      expect(
        await f.db
          .selectFrom("methodOperationStepSlide")
          .select(["imagePath", "caption", "companyId"])
          .where("stepId", "=", copyId)
          .execute()
      ).toEqual([
        {
          imagePath: `${f.companyId}/x.png`,
          caption: "Both edges",
          companyId: f.companyId
        }
      ]);
      expect(
        await f.db
          .selectFrom("methodOperationToolStep")
          .select("methodOperationToolId")
          .where("methodOperationStepId", "=", copyId)
          .execute()
      ).toEqual([{ methodOperationToolId: toolId }]);
      expect(
        await f.db
          .selectFrom("methodMaterialStep")
          .select(["methodMaterialId", "quantity"])
          .where("methodOperationStepId", "=", copyId)
          .execute()
      ).toEqual([{ methodMaterialId: materialId, quantity: 5 }]);
    } finally {
      await f.cleanup();
    }
  }
);

postgrestTest(
  "a method material keeps its storage units when an edit leaves them out, and drops them on null",
  async (client) => {
    const f = await alwaysPostFixture();
    try {
      const { makeMethodId } = await method(f);
      const base = {
        id: `${f.prefix}-material`,
        makeMethodId,
        order: 1,
        itemType: "Part" as const,
        itemId: f.partId,
        methodType: "Pull from Inventory" as const,
        sourcingType: "Specified" as const,
        quantity: 2,
        unitOfMeasureCode: "EA"
      };
      const write = (row: Record<string, unknown>) =>
        upsertMethodMaterial(client, { ...base, ...row } as never);
      const stored = async (id = base.id) =>
        (
          await f.db
            .selectFrom("methodMaterial")
            .select("storageUnitIds")
            .where("id", "=", id)
            .executeTakeFirst()
        )?.storageUnitIds;
      const create = { companyId: f.companyId, createdBy: USER };
      const update = { updatedBy: USER };

      for (const [suffix, storageUnitIds, expected] of [
        ["omitted", undefined, {}],
        ["null", null, {}],
        ["map", { loc1: "su1" }, { loc1: "su1" }]
      ] as const) {
        const id = `${base.id}-${suffix}`;
        const row = { ...create, id, storageUnitIds };
        expect((await write(row)).error).toBeNull();
        expect(await stored(id)).toEqual(expected);
      }

      await write({ ...create, storageUnitIds: { loc1: "su1" } });
      for (const [storageUnitIds, expected] of [
        [undefined, { loc1: "su1" }],
        [{ loc2: "su2" }, { loc2: "su2" }],
        [null, {}],
        [{ loc1: "su1" }, { loc1: "su1" }],
        // An operation sent a bare string, which spread into its characters.
        ["false", {}],
        [{ loc1: "su1" }, { loc1: "su1" }],
        [{}, {}]
      ] as const) {
        expect((await write({ ...update, storageUnitIds })).error).toBeNull();
        expect(await stored()).toEqual(expected);
      }

      // A blank id was stored as "", and the next blank create collided.
      const blank = async () =>
        f.db
          .selectFrom("methodMaterial")
          .select("id")
          .where("companyId", "=", f.companyId)
          .where("id", "in", ["", "   "])
          .execute();
      for (const id of ["", "   "])
        for (const by of [create, update])
          expect((await write({ ...by, id })).error).not.toBeNull();
      expect(await blank()).toEqual([]);
    } finally {
      await f.cleanup();
    }
  }
);
