// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { KyselyDatabase } from "@carbon/database/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clientRefusing } from "@tests/helpers/callers";
import {
  type Company,
  seed,
  seedBatch,
  unwrap,
  USER
} from "@tests/helpers/company";
import { seedPlanningWeeks } from "@tests/helpers/planning";
import { expect, test } from "@tests/helpers/test";
import { sql, type Transaction } from "kysely";
import * as items from "~/modules/items/items.server";
import {
  getItemDemand,
  getUnreleasedChangeOrderIssue,
  getUnreleasedChangeOrderItems
} from "~/modules/items/items.service";

type Client = SupabaseClient<Database>;

/** `seed`, answering what it wrote. */
async function seeded<T>(
  company: Company,
  write: (trx: Transaction<KyselyDatabase>) => Promise<T>
): Promise<T> {
  let written: T;
  await seed(company, async (trx) => {
    written = await write(trx);
  });
  return written!;
}

const twoCompanies = (
  name: string,
  run: (client: Client, f: Company, other: Company) => Promise<void>
) =>
  test(name, async ({ client, company, otherCompany }) => {
    await run(client, company, otherCompany);
  });

async function changeOrder(
  company: Company,
  status: "Draft" | "Implementation" | "Done"
) {
  const id = `${company.prefix}-${status}`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("changeOrder")
      .values({
        id,
        changeOrderId: id,
        name: id,
        status,
        openDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

const ownItem = (
  company: Company,
  itemId: string,
  changeOrderId: string | null
) =>
  seedBatch(company, async (trx) => {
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
    await seedBatch(f, (trx) =>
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
    await seedBatch(f, async (trx) => {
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
    const weeks = await seedPlanningWeeks(f, 3, "2095-01-03");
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
    await seedBatch(f, async (trx) => {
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
              place.companyId === f.companyId ? "Sales Order" : "Job Material",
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
            planningSegmentId: place.companyId === f.companyId ? "" : "theirs",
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
  }
);

// A read that did not answer says nothing about the item.
test.for([
  "demandActual",
  "demandForecast",
  "demandProjection",
  "itemPlanning"
])(
  "a failed read of %s is an error, not an item with no demand",
  async (table, { company }) => {
    const demand = await getItemDemand(
      clientRefusing(({ path }) => path === table),
      {
        itemId: company.partId,
        locationId: company.locationId,
        companyId: company.companyId,
        periods: [`${company.prefix}-period`]
      }
    );

    expect(demand.error).toMatchObject({ message: "refused" });
  }
);

test.for([
  ["items", "item"],
  ["their change orders", "changeOrder"]
])(
  "the change order check blocks the write when the read of %s fails",
  async ([, table], { company }) => {
    await ownItem(company, company.partId, await changeOrder(company, "Draft"));
    const client = clientRefusing(({ path }) => path === table);
    const args = { itemId: company.partId, companyId: company.companyId };

    const checked = await getUnreleasedChangeOrderItems(client, {
      itemIds: [args.itemId],
      companyId: args.companyId
    });

    expect(checked).toEqual({
      data: [],
      error: "These items could not be checked against their change orders."
    });
    expect(await getUnreleasedChangeOrderIssue(client, args)).toBe(
      checked.error
    );
  }
);

/** The assembly's method with one operation and one material. */
async function method(company: Company) {
  const makeMethod = await company.db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", company.assemblyId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const processId = `${company.prefix}-process`;
  return seeded(company, async (trx) => {
    const created = { companyId: company.companyId, createdBy: USER };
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
        // A part links only to steps of the operation it is on.
        methodOperationId: operation.id,
        itemId: company.partId,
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

test("a duplicated step goes last and keeps its slides, tools and materials", async ({
  as,
  company,
  db
}) => {
  const { operationId, materialId } = await method(company);
  const created = { companyId: company.companyId, createdBy: USER };
  const { stepId, toolId } = await seeded(company, async (trx) => {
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
        imagePath: `${company.companyId}/x.png`,
        caption: "Both edges",
        sortOrder: 1
      })
      .execute();
    const tool = await trx
      .insertInto("methodOperationTool")
      .values({ ...created, operationId, toolId: company.partId })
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

  const result = await items.duplicateMethodOperationStep(as.system(), {
    id: stepId
  });
  const copyId = unwrap(result).id;
  expect(
    await db
      .selectFrom("methodOperationStep")
      .select(["name", "operationId", "sortOrder", "companyId"])
      .where("id", "=", copyId)
      .execute()
  ).toEqual([
    {
      name: "Deburr (copy)",
      operationId,
      sortOrder: 6,
      companyId: company.companyId
    }
  ]);
  expect(
    await db
      .selectFrom("methodOperationStepSlide")
      .select(["imagePath", "caption", "companyId"])
      .where("stepId", "=", copyId)
      .execute()
  ).toEqual([
    {
      imagePath: `${company.companyId}/x.png`,
      caption: "Both edges",
      companyId: company.companyId
    }
  ]);
  expect(
    await db
      .selectFrom("methodOperationToolStep")
      .select("methodOperationToolId")
      .where("methodOperationStepId", "=", copyId)
      .execute()
  ).toEqual([{ methodOperationToolId: toolId }]);
  expect(
    await db
      .selectFrom("methodMaterialStep")
      .select(["methodMaterialId", "quantity"])
      .where("methodOperationStepId", "=", copyId)
      .execute()
  ).toEqual([{ methodMaterialId: materialId, quantity: 5 }]);
});

test("a method material keeps its storage units when an edit leaves them out, and drops them on null", async ({
  as,
  company,
  db
}) => {
  const { makeMethodId } = await method(company);
  // Real ids: a method change refuses a location or storage unit it cannot find.
  const loc1 = company.locationId;
  const loc2 = company.otherLocationId;
  const su1 = `${company.prefix}-su1`;
  const su2 = `${company.prefix}-su2`;
  await db
    .insertInto("storageUnit")
    .values([
      {
        id: su1,
        name: "A1",
        locationId: loc1,
        companyId: company.companyId,
        createdBy: USER
      },
      {
        id: su2,
        name: "B1",
        locationId: loc2,
        companyId: company.companyId,
        createdBy: USER
      }
    ])
    .execute();
  const base = {
    id: `${company.prefix}-material`,
    makeMethodId,
    order: 1,
    itemType: "Part" as const,
    itemId: company.partId,
    methodType: "Pull from Inventory" as const,
    sourcingType: "Specified" as const,
    quantity: 2,
    unitOfMeasureCode: "EA"
  };
  const create = (row: Record<string, unknown>) =>
    items.createMethodMaterial(as.system(), { ...base, ...row } as never);
  const update = (row: Record<string, unknown>) =>
    items.updateMethodMaterial(as.system(), { ...base, ...row } as never);
  const stored = async (id = base.id) =>
    (
      await db
        .selectFrom("methodMaterial")
        .select("storageUnitIds")
        .where("id", "=", id)
        .executeTakeFirst()
    )?.storageUnitIds;

  for (const [suffix, storageUnitIds, expected] of [
    ["omitted", undefined, {}],
    ["null", null, {}],
    ["map", { [loc1]: su1 }, { [loc1]: su1 }]
  ] as const) {
    const id = `${base.id}-${suffix}`;
    unwrap(await create({ id, storageUnitIds }));
    expect(await stored(id)).toEqual(expected);
  }

  await create({ storageUnitIds: { [loc1]: su1 } });
  for (const [storageUnitIds, expected] of [
    [undefined, { [loc1]: su1 }],
    [{ [loc2]: su2 }, { [loc2]: su2 }],
    [null, {}],
    [{ [loc1]: su1 }, { [loc1]: su1 }],
    [{}, {}]
  ] as const) {
    unwrap(await update({ storageUnitIds }));
    expect(await stored()).toEqual(expected);
  }

  // A blank id was stored as "", and the next blank create collided.
  const blank = async () =>
    db
      .selectFrom("methodMaterial")
      .select("id")
      .where("companyId", "=", company.companyId)
      .where("id", "in", ["", "   "])
      .execute();
  for (const id of ["", "   "]) {
    expect(await create({ id })).toMatchObject({
      error: { category: "validation" }
    });
  }
  expect(await blank()).toEqual([]);
});
