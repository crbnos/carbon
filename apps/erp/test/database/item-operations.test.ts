// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them. What
// the published item operations write, and refuse, read back from the rows.

import { type Insertable, sql } from "kysely";
import type { KyselyDatabase } from "@carbon/database/client";
import { describe, expect } from "vitest";
import * as items from "~/modules/items/items.server";
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { twoCompanyTest } from "./two-companies";

/** The saved row's id: the operation is typed for one row or several. */
const idOf = (data: { id: string } | { id: string }[] | null) =>
  [data ?? []].flat()[0]!.id;

type ItemRow = Insertable<KyselyDatabase["item"]>;

const PARTS_EDIT = { "parts.parts": "all" } as const;

/** An item of the company, its id also its number. */
async function seedItem(f: Fixture, key: string, row: Partial<ItemRow> = {}) {
  const id = `${f.prefix}-${key}`;
  await seed(f, (trx) =>
    trx
      .insertInto("item")
      .values({
        readableId: id,
        name: "Gloves",
        type: "Part",
        itemTrackingType: "Inventory",
        unitOfMeasureCode: "EA",
        createdBy: USER,
        ...row,
        id,
        companyId: f.companyId
      })
      .execute()
  );
  return id;
}

const itemOf = (f: Fixture, id: string) =>
  f.db
    .selectFrom("item")
    .select(["readableId", "type", "name", "active"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

const costsOf = (f: Fixture) =>
  f.db
    .selectFrom("itemCost")
    .select(["itemId", "itemPostingGroupId", "unitCost"])
    .where("companyId", "=", f.companyId)
    .orderBy("itemId")
    .execute();

async function seedPostingGroup(f: Fixture) {
  const id = `${f.prefix}-ipg`;
  await seed(f, (trx) =>
    trx
      .insertInto("itemPostingGroup")
      .values({ id, name: "Raw", companyId: f.companyId, createdBy: USER })
      .execute()
  );
  return id;
}

describe("setting an item's group", () => {
  twoCompanyTest("saves it on items with and without a cost row", async ({ ours, as }) => {
    const group = await seedPostingGroup(ours);
    await seed(ours, (trx) =>
      trx.deleteFrom("itemCost").where("itemId", "=", ours.assemblyId).execute()
    );

    const result = await items.setItemPostingGroup(as.employee(PARTS_EDIT), {
      ids: [ours.partId, ours.assemblyId],
      itemPostingGroupId: group
    });

    expect(result.error).toBeNull();
    // The part keeps its cost; the assembly's new row costs nothing.
    expect(
      (await costsOf(ours)).filter((row) => row.itemId !== ours.serviceId)
    ).toEqual([
      { itemId: ours.assemblyId, itemPostingGroupId: group, unitCost: 0 },
      { itemId: ours.partId, itemPostingGroupId: group, unitCost: 10 }
    ]);
  });

  twoCompanyTest("refuses another company's item", async ({ ours, theirs, as }) => {
    const before = await costsOf(theirs);

    const result = await items.setItemPostingGroup(as.employee(PARTS_EDIT), {
      ids: [theirs.partId],
      itemPostingGroupId: await seedPostingGroup(ours)
    });

    expect(result.error?.category).toBe("notFound");
    expect(await costsOf(theirs)).toEqual(before);
  });
});

describe("activating an item", () => {
  twoCompanyTest("is refused while the change notice that made it is unreleased", async ({ ours, as }) => {
    const notice = `${ours.prefix}-ECO`;
    await seed(ours, (trx) =>
      trx
        .insertInto("changeOrder")
        .values({
          id: notice,
          changeOrderId: notice,
          name: "Notice",
          status: "Draft",
          openDate: ours.today,
          companyId: ours.companyId,
          createdBy: USER
        })
        .execute()
    );
    const id = await seedItem(ours, "held", {
      active: false,
      changeOrderId: notice
    });

    const result = await items.setItemActive(as.employee(PARTS_EDIT), {
      ids: [id],
      active: true
    });

    expect(result.error?.category).toBe("rule");
    expect(result.error?.message).toContain(notice);
    expect((await itemOf(ours, id)).active).toBe(false);

    // Only activating asks: an active one can be deactivated.
    const active = await seedItem(ours, "held-active", {
      active: true,
      changeOrderId: notice
    });
    const deactivated = await items.setItemActive(as.employee(PARTS_EDIT), {
      ids: [active],
      active: false
    });
    expect(deactivated.error).toBeNull();
    expect((await itemOf(ours, active)).active).toBe(false);
  });

  twoCompanyTest("leaves another company's item alone", async ({ theirs, as }) => {
    await items.setItemActive(as.system(), {
      ids: [theirs.partId],
      active: false
    });

    expect((await itemOf(theirs, theirs.partId)).active).toBe(true);
  });
});

const details = {
  name: "Gloves",
  replenishmentSystem: "Buy",
  defaultMethodType: "Pull from Inventory",
  itemTrackingType: "Inventory",
  unitOfMeasureCode: "EA"
} as const;

type Ctx = Parameters<typeof items.createPart>[0];
const TYPED = [
  [
    "part",
    (ctx: Ctx, id: string) => items.createPart(ctx, { ...details, id, revision: "0" }),
    (ctx: Ctx, id: string, name: string) =>
      items.updatePart(ctx, { ...details, id, revision: "0", name })
  ],
  [
    "tool",
    (ctx: Ctx, id: string) => items.createTool(ctx, { ...details, id, revision: "0" }),
    (ctx: Ctx, id: string, name: string) =>
      items.updateTool(ctx, { ...details, id, revision: "0", name })
  ],
  [
    "consumable",
    (ctx: Ctx, id: string) => items.createConsumable(ctx, { ...details, id }),
    (ctx: Ctx, id: string, name: string) =>
      items.updateConsumable(ctx, { ...details, id, name })
  ]
] as const;

describe("a part, tool or consumable", () => {
  for (const [type, create, save] of TYPED) {
    twoCompanyTest(`a ${type}'s details save leaves an inactive one inactive`, async ({ ours, as }) => {
      const ctx = as.employee({ parts: "all" });
      const created = await create(ctx, `${type}-1`);
      const id = created.data!.id;
      await items.setItemActive(ctx, { ids: [id], active: false });

      const result = await save(ctx, id, "Gloves, large");

      expect(result.error).toBeNull();
      expect(await itemOf(ours, id)).toMatchObject({
        name: "Gloves, large",
        active: false
      });
    });

    twoCompanyTest(`a ${type} with a number another item has is a conflict`, async ({ ours, as }) => {
      const ctx = as.employee({ parts: "all" });
      const first = await create(ctx, `${type}-1`);
      const second = await create(ctx, `${type}-1`);

      expect(first.error).toBeNull();
      expect(second.error?.category).toBe("conflict");
      expect(
        await ours.db
          .selectFrom("item")
          .select("id")
          .where("readableId", "=", `${type}-1`)
          .where("companyId", "=", ours.companyId)
          .execute()
      ).toEqual([{ id: first.data!.id }]);
    });
  }
});

describe("a material whose ID is generated", () => {
  async function plate(f: Fixture, ctx: Ctx) {
    const id = (key: string) => `${f.prefix}-${key}`;
    await seed(f, async (trx) => {
      await trx
        .insertInto("materialSubstance")
        .values({
          id: id("aluminum"),
          name: "Aluminum",
          code: "AL",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("materialForm")
        .values(
          [
            ["plate", "Plate", "PL"],
            ["sheet", "Sheet", "SH"]
          ].map(([key, name, code]) => ({
            id: id(key!),
            name: name!,
            code: code!,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
      await trx
        .updateTable("companySettings")
        .set({ materialGeneratedIds: true })
        .where("id", "=", f.companyId)
        .execute();
    });
    const properties = {
      ...details,
      materialSubstanceId: id("aluminum"),
      materialFormId: id("plate")
    };
    const created = await items.createMaterial(ctx, {
      ...properties,
      id: "AL-PL",
      name: "Aluminum Plate"
    });
    return { id: created.data!.id, properties, sheet: id("sheet") };
  }

  twoCompanyTest("takes a sent name when no property changes", async ({ ours, as }) => {
    const ctx = as.system();
    const { id, properties } = await plate(ours, ctx);

    const result = await items.updateMaterial(ctx, {
      ...properties,
      id,
      name: "Plate offcuts"
    });

    expect(result.error).toBeNull();
    expect((await itemOf(ours, id)).name).toBe("Plate offcuts");
  });

  twoCompanyTest("refuses a name its property change does not derive, and changes nothing", async ({ ours, as }) => {
    const ctx = as.system();
    const { id, properties, sheet } = await plate(ours, ctx);
    const stored = await itemOf(ours, id);

    const result = await items.updateMaterial(ctx, {
      ...properties,
      materialFormId: sheet,
      id,
      name: "Plate offcuts"
    });

    expect(result.error?.category).toBe("rule");
    expect(await itemOf(ours, id)).toEqual(stored);
  });
});

describe("a configuration parameter", () => {
  const parameter = { key: "width", label: "Width", dataType: "numeric" } as const;

  const groupsOf = (f: Fixture) =>
    f.db
      .selectFrom("configurationParameterGroup")
      .select(["id", "name", "isUngrouped", "itemId"])
      .where("companyId", "=", f.companyId)
      .orderBy("sortOrder")
      .execute();
  const parametersOf = (f: Fixture) =>
    f.db
      .selectFrom("configurationParameter")
      .select([
        "id",
        "itemId",
        "label",
        "configurationParameterGroupId",
        "createdBy",
        "companyId"
      ])
      .where("itemId", "in", [f.partId, f.assemblyId])
      .execute();

  twoCompanyTest("is added to the group sent, or to the item's Ungrouped group, made when it has none", async ({ ours, as }) => {
    const ctx = as.employee(PARTS_EDIT);
    const ungrouped = await items.upsertConfigurationParameter(ctx, {
      ...parameter,
      itemId: ours.partId
    });
    const group = await items.upsertConfigurationParameterGroup(ctx, {
      itemId: ours.partId,
      name: "Size"
    });
    const grouped = await items.upsertConfigurationParameter(ctx, {
      ...parameter,
      key: "height",
      itemId: ours.partId,
      configurationParameterGroupId: group.data!.id
    });
    // The Ungrouped group made for the first takes a later one too.
    const second = await items.upsertConfigurationParameter(ctx, {
      ...parameter,
      key: "depth",
      itemId: ours.partId
    });

    const groups = await groupsOf(ours);
    expect(groups).toMatchObject([
      { name: "Ungrouped", isUngrouped: true, itemId: ours.partId },
      { name: "Size", isUngrouped: false, itemId: ours.partId }
    ]);
    const groupOf = new Map(
      (await parametersOf(ours)).map((row) => [
        row.id,
        row.configurationParameterGroupId
      ])
    );
    expect(groupOf).toEqual(
      new Map([
        [idOf(ungrouped.data), groups[0]!.id],
        [idOf(grouped.data), groups[1]!.id],
        [idOf(second.data), groups[0]!.id]
      ])
    );
  });

  twoCompanyTest("is edited with Edit on the item's page, keeping who made it", async ({ ours, as }) => {
    const created = await items.upsertConfigurationParameter(as.system(), {
      ...parameter,
      itemId: ours.partId
    });
    // A caller's extra keys, which the input drops.
    const sent = {
      ...parameter,
      id: idOf(created.data),
      itemId: ours.partId,
      label: "Overall width",
      createdBy: `${ours.prefix}-someone-else`,
      createdAt: "2020-01-01T00:00:00Z"
    };

    const result = await items.upsertConfigurationParameter(
      as.employee({ "parts.parts": ["view", "update"] }),
      sent
    );

    expect(result.error).toBeNull();
    expect(await parametersOf(ours)).toMatchObject([
      { id: idOf(created.data), label: "Overall width", createdBy: USER }
    ]);
  });

  twoCompanyTest("is refused, as its group is, for another company's item", async ({ theirs, as }) => {
    const saved = await items.upsertConfigurationParameter(as.system(), {
      ...parameter,
      itemId: theirs.partId
    });
    const group = await items.upsertConfigurationParameterGroup(as.system(), {
      itemId: theirs.partId,
      name: "Size"
    });

    expect(saved.error?.category).toBe("notFound");
    expect(group.error?.category).toBe("notFound");
    expect(await parametersOf(theirs)).toEqual([]);
    // Nothing of ours points at their item either.
    expect(
      await theirs.db
        .selectFrom("configurationParameterGroup")
        .select("id")
        .where("itemId", "=", theirs.partId)
        .execute()
    ).toEqual([]);
  });

  twoCompanyTest("has its group renamed only through the item that holds it", async ({ ours, as }) => {
    const ctx = as.system();
    const group = await items.upsertConfigurationParameterGroup(ctx, {
      itemId: ours.partId,
      name: "Size"
    });
    const id = group.data!.id;

    const otherItem = await items.upsertConfigurationParameterGroup(ctx, {
      itemId: ours.assemblyId,
      id,
      name: "Taken"
    });
    expect(otherItem.error).not.toBeNull();
    expect(await groupsOf(ours)).toMatchObject([{ id, name: "Size" }]);

    const renamed = await items.upsertConfigurationParameterGroup(ctx, {
      itemId: ours.partId,
      id,
      name: "Dimensions"
    });
    expect(renamed.error).toBeNull();
    expect(await groupsOf(ours)).toMatchObject([{ id, name: "Dimensions" }]);
  });
});

describe("adding a predecessor", () => {
  const supersession = {
    supersessionMode: "Consume First",
    conversionFactor: 1
  } as const;
  const successorOf = (f: Fixture, itemId: string) =>
    f.db
      .selectFrom("itemSupersession")
      .select("successorItemId")
      .where("itemId", "=", itemId)
      .execute();

  twoCompanyTest("is refused for a part that already has another successor", async ({ ours, as }) => {
    const ctx = as.employee(PARTS_EDIT);
    const replacement = await seedItem(ours, "replacement");
    const add = (itemId: string) =>
      items.addItemPredecessor(ctx, {
        ...supersession,
        itemId,
        predecessorItemId: ours.partId
      });
    expect((await add(replacement)).error).toBeNull();

    const result = await add(ours.assemblyId);

    expect(result.error?.category).toBe("rule");
    expect(await successorOf(ours, ours.partId)).toEqual([
      { successorItemId: replacement }
    ]);
  });

  twoCompanyTest("is refused for another company's part", async ({ ours, theirs, as }) => {
    const result = await items.addItemPredecessor(as.system(), {
      ...supersession,
      itemId: ours.partId,
      predecessorItemId: theirs.partId
    });

    expect(result.error?.category).toBe("notFound");
    expect(await successorOf(ours, theirs.partId)).toEqual([]);
  });
});

describe("an item's planning", () => {
  const planningOf = (f: Fixture) =>
    f.db
      .selectFrom("itemPlanning")
      .select(["planningTimeFenceDays", "responsibleEmployee"])
      .where("itemId", "=", f.partId)
      .where("locationId", "=", f.locationId)
      .executeTakeFirst();

  async function withPlanningRow(f: Fixture) {
    await seed(f, (trx) =>
      trx
        .insertInto("itemPlanning")
        .values({
          itemId: f.partId,
          locationId: f.locationId,
          planningTimeFenceDays: 0,
          companyId: f.companyId,
          createdBy: USER
        })
        .onConflict((oc) =>
          oc
            .columns(["itemId", "locationId"])
            .doUpdateSet({ planningTimeFenceDays: 0 })
        )
        .execute()
    );
    return {
      itemId: f.partId,
      locationId: f.locationId,
      reorderingPolicy: "Manual Reorder" as const
    };
  }

  // An API or MCP caller that never heard of the fence must not undo an
  // item's explicit 0 (no fence) by resetting it to the location's.
  twoCompanyTest("keeps a stored time fence of 0 when the save leaves it out, and takes the one it sends", async ({ ours, as }) => {
    const planning = await withPlanningRow(ours);
    const fenceAfter = async (sent: { planningTimeFenceDays?: number | null }) => {
      const result = await items.updateItemPlanning(as.employee(PARTS_EDIT), {
        ...planning,
        ...sent
      });
      expect(result.error).toBeNull();
      return (await planningOf(ours))?.planningTimeFenceDays;
    };

    expect(await fenceAfter({})).toBe(0);
    expect(await fenceAfter({ planningTimeFenceDays: 5 })).toBe(5);
    expect(await fenceAfter({})).toBe(5);
    expect(await fenceAfter({ planningTimeFenceDays: null })).toBeNull();
    expect(await fenceAfter({ planningTimeFenceDays: 0 })).toBe(0);
  });

  twoCompanyTest("refuses a responsible employee who is inactive here, or works for another company", async ({ ours, theirs, as }) => {
    const planning = await withPlanningRow(ours);
    const person = `${ours.prefix}-person`;
    await seed(ours, async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("user")
        .values({
          id: person,
          email: `${person}@carbon.ms`,
          firstName: "Sam",
          lastName: "Test"
        })
        .execute();
      for (const f of [ours, theirs]) {
        await trx
          .insertInto("employeeType")
          .values({ id: `${f.prefix}-type`, name: "Test", companyId: f.companyId })
          .execute();
        await trx
          .insertInto("employee")
          .values({
            id: person,
            companyId: f.companyId,
            employeeTypeId: `${f.prefix}-type`,
            active: f === theirs
          })
          .execute();
      }
    });
    const assign = () =>
      items.updateItemPlanning(as.employee(PARTS_EDIT), {
        ...planning,
        responsibleEmployee: person
      });

    expect((await assign()).error?.category).toBe("rule");
    expect((await planningOf(ours))?.responsibleEmployee).toBeNull();

    await seed(ours, (trx) =>
      trx
        .updateTable("employee")
        .set({ active: true })
        .where("id", "=", person)
        .where("companyId", "=", ours.companyId)
        .execute()
    );
    expect((await assign()).error).toBeNull();
    expect((await planningOf(ours))?.responsibleEmployee).toBe(person);
  });

  twoCompanyTest("answers the location's time fence beside the item's own", async ({ ours, as }) => {
    await withPlanningRow(ours);
    await seed(ours, (trx) =>
      trx
        .updateTable("location")
        .set({ planningTimeFenceDays: 3 })
        .where("id", "=", ours.locationId)
        .execute()
    );

    const result = await items.getItemPlanning(as.employee(PARTS_EDIT), {
      itemId: ours.partId,
      locationId: ours.locationId
    });

    expect(result.data).toMatchObject({
      planningTimeFenceDays: 0,
      locationPlanningTimeFenceDays: 3
    });
  });
});

describe("updating an item", () => {
  const part = { ...details, name: "Bracket", type: "Part" as const };

  twoCompanyTest("writes neither its number nor its type, and refuses another number", async ({ ours, as }) => {
    const ctx = as.employee(PARTS_EDIT);
    const number = `${ours.prefix}-PART`;
    const stored = await itemOf(ours, ours.partId);
    expect(stored.readableId).toBe(number);

    for (const readableId of ["P-200", ""]) {
      const refused = await items.updateItem(ctx, {
        ...part,
        id: ours.partId,
        readableId,
        name: "Renamed"
      });
      expect(refused.error?.category).toBe("rule");
    }
    const wrongType = await items.updateItem(ctx, {
      ...part,
      id: ours.partId,
      type: "Tool",
      name: "Renamed"
    });
    expect(wrongType.error?.category).toBe("rule");
    expect(await itemOf(ours, ours.partId)).toEqual(stored);

    const saved = await items.updateItem(ctx, {
      ...part,
      id: ours.partId,
      readableId: number,
      name: "Bracket, painted"
    });
    expect(saved.error).toBeNull();
    expect(await itemOf(ours, ours.partId)).toEqual({
      ...stored,
      name: "Bracket, painted"
    });
  });

  twoCompanyTest("finds no item of another company", async ({ theirs, as }) => {
    const result = await items.updateItem(as.system(), {
      ...part,
      id: theirs.partId,
      name: "Renamed"
    });

    expect(result.error?.category).toBe("rule");
    expect((await itemOf(theirs, theirs.partId)).name).toBe("Bracket");
  });
});

describe("an item's cost", () => {
  twoCompanyTest("needs Edit on the page of the item's own type", async ({ ours, as }) => {
    const tool = await seedItem(ours, "tool", { type: "Tool" });
    const ctx = as.employee({
      "parts.tools": ["view", "create", "update"],
      "parts.parts": ["view"]
    });
    const setCost = (itemId: string) =>
      items.updateItemCost(ctx, { itemId, cost: { unitCost: 12 } });

    expect((await setCost(tool)).error).toBeNull();
    expect((await setCost(ours.partId)).error).toMatchObject({
      category: "forbidden",
      status: 403
    });
    const unitCosts = new Map(
      (await costsOf(ours)).map((row) => [row.itemId, row.unitCost])
    );
    expect(unitCosts.get(tool)).toBe(12);
    expect(unitCosts.get(ours.partId)).toBe(10);
  });
});
