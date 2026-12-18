// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What
// the published item operations write, and refuse, read back from the rows.

import type { KyselyDatabase } from "@carbon/database/client";
import type { TwoCompanies } from "@tests/helpers/callers";
import {
  type Company,
  seed,
  unwrap,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { addPart, setMethod } from "@tests/helpers/method";
import { expect, test } from "@tests/helpers/test";
import { type Insertable, sql } from "kysely";
import { describe } from "vitest";
import * as items from "~/modules/items/items.server";

/** The saved row's id: the operation is typed for one row or several. */
const idOf = (data: { id: string } | { id: string }[] | null) =>
  [data ?? []].flat()[0]!.id;

type ItemRow = Insertable<KyselyDatabase["item"]>;

const PARTS_EDIT = { "parts.parts": "all" } as const;

/** An item of the company, its id also its number. */
async function seedItem(
  company: Company,
  key: string,
  row: Partial<ItemRow> = {}
) {
  const id = `${company.prefix}-${key}`;
  await seedBatch(company, (trx) =>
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
        companyId: company.companyId
      })
      .execute()
  );
  return id;
}

const itemOf = (company: Company, id: string) =>
  company.db
    .selectFrom("item")
    .select(["readableId", "type", "name", "active"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

const costsOf = (company: Company) =>
  company.db
    .selectFrom("itemCost")
    .select(["itemId", "itemPostingGroupId", "unitCost"])
    .where("companyId", "=", company.companyId)
    .orderBy("itemId")
    .execute();

async function seedPostingGroup(company: Company) {
  const id = `${company.prefix}-ipg`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("itemPostingGroup")
      .values({
        id,
        name: "Raw",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

describe("setting an item's group", () => {
  test("saves it on items with and without a cost row", async ({
    as,
    company
  }) => {
    const group = await seedPostingGroup(company);
    await seedBatch(company, (trx) =>
      trx
        .deleteFrom("itemCost")
        .where("itemId", "=", company.assemblyId)
        .execute()
    );

    const result = await items.setItemPostingGroup(as.employee(PARTS_EDIT), {
      ids: [company.partId, company.assemblyId],
      itemPostingGroupId: group
    });

    expect(result).toBeOk();
    // The part keeps its cost; the assembly's new row costs nothing.
    expect(
      (await costsOf(company)).filter((row) => row.itemId !== company.serviceId)
    ).toEqual([
      { itemId: company.assemblyId, itemPostingGroupId: group, unitCost: 0 },
      { itemId: company.partId, itemPostingGroupId: group, unitCost: 10 }
    ]);
  });

  test("refuses another company's item", async ({
    as,
    company,
    otherCompany
  }) => {
    const before = await costsOf(otherCompany);

    const result = await items.setItemPostingGroup(as.employee(PARTS_EDIT), {
      ids: [otherCompany.partId],
      itemPostingGroupId: await seedPostingGroup(company)
    });

    expect(result).toBeRefused({ category: "notFound" });
    expect(await costsOf(otherCompany)).toEqual(before);
  });
});

describe("activating an item", () => {
  test("is refused while the change notice that made it is unreleased", async ({
    as,
    company
  }) => {
    const notice = `${company.prefix}-ECO`;
    await seedBatch(company, (trx) =>
      trx
        .insertInto("changeOrder")
        .values({
          id: notice,
          changeOrderId: notice,
          name: "Notice",
          status: "Draft",
          openDate: company.today,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    const id = await seedItem(company, "held", {
      active: false,
      changeOrderId: notice
    });

    const result = await items.setItemActive(as.employee(PARTS_EDIT), {
      ids: [id],
      active: true
    });

    expect(result).toBeRefused({ category: "rule" });
    expect(result).toBeRefused({ message: expect.stringContaining(notice) });
    expect((await itemOf(company, id)).active).toBe(false);

    // Only activating asks: an active one can be deactivated.
    const active = await seedItem(company, "held-active", {
      active: true,
      changeOrderId: notice
    });
    const deactivated = await items.setItemActive(as.employee(PARTS_EDIT), {
      ids: [active],
      active: false
    });
    expect(deactivated).toBeOk();
    expect((await itemOf(company, active)).active).toBe(false);
  });

  test("leaves another company's item alone", async ({ as, otherCompany }) => {
    await items.setItemActive(as.system(), {
      ids: [otherCompany.partId],
      active: false
    });

    expect((await itemOf(otherCompany, otherCompany.partId)).active).toBe(true);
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
    (ctx: Ctx, id: string) =>
      items.createPart(ctx, { ...details, id, revision: "0" }),
    (ctx: Ctx, id: string, name: string) =>
      items.updatePart(ctx, { ...details, id, revision: "0", name })
  ],
  [
    "tool",
    (ctx: Ctx, id: string) =>
      items.createTool(ctx, { ...details, id, revision: "0" }),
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
    test(`a ${type}'s details save leaves an inactive one inactive`, async ({
      as,
      company
    }) => {
      const ctx = as.employee({ parts: "all" });
      const created = await create(ctx, `${type}-1`);
      const id = created.unwrap()!.id;
      await items.setItemActive(ctx, { ids: [id], active: false });

      const result = await save(ctx, id, "Gloves, large");

      expect(result).toBeOk();
      expect(await itemOf(company, id)).toMatchObject({
        name: "Gloves, large",
        active: false
      });
    });

    test(`a ${type} with a number another item has is a conflict`, async ({
      as,
      company
    }) => {
      const ctx = as.employee({ parts: "all" });
      const first = await create(ctx, `${type}-1`);
      const second = await create(ctx, `${type}-1`);

      expect(first).toBeOk();
      expect(second).toBeRefused({ category: "conflict" });
      expect(
        await company.db
          .selectFrom("item")
          .select("id")
          .where("readableId", "=", `${type}-1`)
          .where("companyId", "=", company.companyId)
          .execute()
      ).toEqual([{ id: first.unwrap()!.id }]);
    });
  }
});

test("a part's details save without looseKit leaves it a loose kit; setItemFields switches it", async ({
  as,
  company
}) => {
  const ctx = as.employee({ parts: "all" });
  const created = await items.createPart(ctx, {
    ...details,
    id: "tote-1",
    revision: "0",
    looseKit: true
  });
  const { id } = unwrap(created);
  const looseKit = async () =>
    (
      await company.db
        .selectFrom("item")
        .select("looseKit")
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
    ).looseKit;
  expect(await looseKit()).toBe(true);

  const saved = await items.updatePart(ctx, {
    ...details,
    id,
    revision: "0",
    name: "Engine tote"
  });
  expect(saved).toBeOk();
  expect(await looseKit()).toBe(true);

  expect(
    await items.setItemFields(ctx, { ids: [id], looseKit: false })
  ).toBeOk();
  expect(await looseKit()).toBe(false);
});

describe("a material whose ID is generated", () => {
  async function plate(company: Company, ctx: Ctx) {
    const id = (key: string) => `${company.prefix}-${key}`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("materialSubstance")
        .values({
          id: id("aluminum"),
          name: "Aluminum",
          code: "AL",
          companyId: company.companyId,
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
            companyId: company.companyId,
            createdBy: USER
          }))
        )
        .execute();
      await trx
        .updateTable("companySettings")
        .set({ materialGeneratedIds: true })
        .where("id", "=", company.companyId)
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
    return { id: created.unwrap()!.id, properties, sheet: id("sheet") };
  }

  test("takes a sent name when no property changes", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, properties } = await plate(company, ctx);

    const result = await items.updateMaterial(ctx, {
      ...properties,
      id,
      name: "Plate offcuts"
    });

    expect(result).toBeOk();
    expect((await itemOf(company, id)).name).toBe("Plate offcuts");
  });

  test("refuses a name its property change does not derive, and changes nothing", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, properties, sheet } = await plate(company, ctx);
    const stored = await itemOf(company, id);

    const result = await items.updateMaterial(ctx, {
      ...properties,
      materialFormId: sheet,
      id,
      name: "Plate offcuts"
    });

    expect(result).toBeRefused({ category: "rule" });
    expect(await itemOf(company, id)).toEqual(stored);
  });
});

describe("a configuration parameter", () => {
  const parameter = {
    key: "width",
    label: "Width",
    dataType: "numeric"
  } as const;

  const groupsOf = (company: Company) =>
    company.db
      .selectFrom("configurationParameterGroup")
      .select(["id", "name", "isUngrouped", "itemId"])
      .where("companyId", "=", company.companyId)
      .orderBy("sortOrder")
      .execute();
  const parametersOf = (company: Company) =>
    company.db
      .selectFrom("configurationParameter")
      .select([
        "id",
        "itemId",
        "label",
        "configurationParameterGroupId",
        "createdBy",
        "companyId"
      ])
      .where("itemId", "in", [company.partId, company.assemblyId])
      .execute();

  test("is added to the group sent, or to the item's Ungrouped group, made when it has none", async ({
    as,
    company
  }) => {
    const ctx = as.employee(PARTS_EDIT);
    const ungrouped = await items.upsertConfigurationParameter(ctx, {
      ...parameter,
      itemId: company.partId
    });
    const group = await items.upsertConfigurationParameterGroup(ctx, {
      itemId: company.partId,
      name: "Size"
    });
    const grouped = await items.upsertConfigurationParameter(ctx, {
      ...parameter,
      key: "height",
      itemId: company.partId,
      configurationParameterGroupId: group.unwrap()!.id
    });
    // The Ungrouped group made for the first takes a later one too.
    const second = await items.upsertConfigurationParameter(ctx, {
      ...parameter,
      key: "depth",
      itemId: company.partId
    });

    const groups = await groupsOf(company);
    expect(groups).toMatchObject([
      { name: "Ungrouped", isUngrouped: true, itemId: company.partId },
      { name: "Size", isUngrouped: false, itemId: company.partId }
    ]);
    const groupOf = new Map(
      (await parametersOf(company)).map((row) => [
        row.id,
        row.configurationParameterGroupId
      ])
    );
    expect(groupOf).toEqual(
      new Map([
        [idOf(ungrouped.unwrap()), groups[0]!.id],
        [idOf(grouped.unwrap()), groups[1]!.id],
        [idOf(second.unwrap()), groups[0]!.id]
      ])
    );
  });

  test("is edited with Edit on the item's page, keeping who made it", async ({
    as,
    company
  }) => {
    const created = await items.upsertConfigurationParameter(as.system(), {
      ...parameter,
      itemId: company.partId
    });
    // A caller's extra keys, which the input drops.
    const sent = {
      ...parameter,
      id: idOf(created.unwrap()),
      itemId: company.partId,
      label: "Overall width",
      createdBy: `${company.prefix}-someone-else`,
      createdAt: "2020-01-01T00:00:00Z"
    };

    const result = await items.upsertConfigurationParameter(
      as.employee({ "parts.parts": ["view", "update"] }),
      sent
    );

    expect(result).toBeOk();
    expect(await parametersOf(company)).toMatchObject([
      { id: idOf(created.unwrap()), label: "Overall width", createdBy: USER }
    ]);
  });

  test("is refused, as its group is, for another company's item", async ({
    as,
    otherCompany
  }) => {
    const saved = await items.upsertConfigurationParameter(as.system(), {
      ...parameter,
      itemId: otherCompany.partId
    });
    const group = await items.upsertConfigurationParameterGroup(as.system(), {
      itemId: otherCompany.partId,
      name: "Size"
    });

    expect(saved).toBeRefused({ category: "notFound" });
    expect(group).toBeRefused({ category: "notFound" });
    expect(await parametersOf(otherCompany)).toEqual([]);
    // Nothing of ours points at their item either.
    expect(
      await otherCompany.db
        .selectFrom("configurationParameterGroup")
        .select("id")
        .where("itemId", "=", otherCompany.partId)
        .execute()
    ).toEqual([]);
  });

  test("has its group renamed only through the item that holds it", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const group = await items.upsertConfigurationParameterGroup(ctx, {
      itemId: company.partId,
      name: "Size"
    });
    const id = group.unwrap()!.id;

    const otherItem = await items.upsertConfigurationParameterGroup(ctx, {
      itemId: company.assemblyId,
      id,
      name: "Taken"
    });
    expect(otherItem).toBeRefused({ category: "notFound" });
    expect(await groupsOf(company)).toMatchObject([{ id, name: "Size" }]);

    const renamed = await items.upsertConfigurationParameterGroup(ctx, {
      itemId: company.partId,
      id,
      name: "Dimensions"
    });
    expect(renamed).toBeOk();
    expect(await groupsOf(company)).toMatchObject([{ id, name: "Dimensions" }]);
  });
});

describe("adding a predecessor", () => {
  const supersession = {
    supersessionMode: "Consume First",
    conversionFactor: 1
  } as const;
  const successorOf = (company: Company, itemId: string) =>
    company.db
      .selectFrom("itemSupersession")
      .select("successorItemId")
      .where("itemId", "=", itemId)
      .execute();

  test("is refused for a part that already has another successor", async ({
    as,
    company
  }) => {
    const ctx = as.employee(PARTS_EDIT);
    const replacement = await seedItem(company, "replacement");
    const add = (itemId: string) =>
      items.addItemPredecessor(ctx, {
        ...supersession,
        itemId,
        predecessorItemId: company.partId
      });
    expect(await add(replacement)).toBeOk();

    const result = await add(company.assemblyId);

    expect(result).toBeRefused({ category: "rule" });
    expect(await successorOf(company, company.partId)).toEqual([
      { successorItemId: replacement }
    ]);
  });

  test("is refused for another company's part", async ({
    as,
    company,
    otherCompany
  }) => {
    const result = await items.addItemPredecessor(as.system(), {
      ...supersession,
      itemId: company.partId,
      predecessorItemId: otherCompany.partId
    });

    expect(result).toBeRefused({ category: "notFound" });
    expect(await successorOf(company, otherCompany.partId)).toEqual([]);
  });
});

describe("an item's planning", () => {
  const planningOf = (company: Company) =>
    company.db
      .selectFrom("itemPlanning")
      .select(["planningTimeFenceDays", "responsibleEmployee"])
      .where("itemId", "=", company.partId)
      .where("locationId", "=", company.locationId)
      .executeTakeFirst();

  async function withPlanningRow(company: Company) {
    await seedBatch(company, (trx) =>
      trx
        .insertInto("itemPlanning")
        .values({
          itemId: company.partId,
          locationId: company.locationId,
          planningTimeFenceDays: 0,
          companyId: company.companyId,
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
      itemId: company.partId,
      locationId: company.locationId,
      reorderingPolicy: "Manual Reorder" as const
    };
  }

  // An API or MCP caller that never heard of the fence must not undo an
  // item's explicit 0 (no fence) by resetting it to the location's.
  test("keeps a stored time fence of 0 when the save leaves it out, and takes the one it sends", async ({
    as,
    company
  }) => {
    const planning = await withPlanningRow(company);
    const fenceAfter = async (sent: {
      planningTimeFenceDays?: number | null;
    }) => {
      const result = await items.updateItemPlanning(as.employee(PARTS_EDIT), {
        ...planning,
        ...sent
      });
      expect(result).toBeOk();
      return (await planningOf(company))?.planningTimeFenceDays;
    };

    expect(await fenceAfter({})).toBe(0);
    expect(await fenceAfter({ planningTimeFenceDays: 5 })).toBe(5);
    expect(await fenceAfter({})).toBe(5);
    expect(await fenceAfter({ planningTimeFenceDays: null })).toBeNull();
    expect(await fenceAfter({ planningTimeFenceDays: 0 })).toBe(0);
  });

  test("refuses a responsible employee who is inactive here, or works for another company", async ({
    as,
    company,
    otherCompany
  }) => {
    const planning = await withPlanningRow(company);
    const person = `${company.prefix}-person`;
    await seedBatch(company, async (trx) => {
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
      for (const f of [company, otherCompany]) {
        await trx
          .insertInto("employeeType")
          .values({
            id: `${f.prefix}-type`,
            name: "Test",
            companyId: f.companyId
          })
          .execute();
        await trx
          .insertInto("employee")
          .values({
            id: person,
            companyId: f.companyId,
            employeeTypeId: `${f.prefix}-type`,
            active: f === otherCompany
          })
          .execute();
      }
    });
    const assign = () =>
      items.updateItemPlanning(as.employee(PARTS_EDIT), {
        ...planning,
        responsibleEmployee: person
      });

    expect(await assign()).toBeRefused({ category: "rule" });
    expect((await planningOf(company))?.responsibleEmployee).toBeNull();

    await seedBatch(company, (trx) =>
      trx
        .updateTable("employee")
        .set({ active: true })
        .where("id", "=", person)
        .where("companyId", "=", company.companyId)
        .execute()
    );
    expect(await assign()).toBeOk();
    expect((await planningOf(company))?.responsibleEmployee).toBe(person);
  });

  test("answers the location's time fence beside the item's own", async ({
    as,
    company
  }) => {
    await withPlanningRow(company);
    await seedBatch(company, (trx) =>
      trx
        .updateTable("location")
        .set({ planningTimeFenceDays: 3 })
        .where("id", "=", company.locationId)
        .execute()
    );

    const result = await items.getItemPlanning(as.employee(PARTS_EDIT), {
      itemId: company.partId,
      locationId: company.locationId
    });

    expect(result.unwrap()).toMatchObject({
      planningTimeFenceDays: 0,
      locationPlanningTimeFenceDays: 3
    });
  });
});

describe("updating an item", () => {
  const part = { ...details, name: "Bracket", type: "Part" as const };

  test("writes neither its number nor its type, and refuses another number", async ({
    as,
    company
  }) => {
    const ctx = as.employee(PARTS_EDIT);
    const number = `${company.prefix}-PART`;
    const stored = await itemOf(company, company.partId);
    expect(stored.readableId).toBe(number);

    for (const readableId of ["P-200", ""]) {
      const refused = await items.updateItem(ctx, {
        ...part,
        id: company.partId,
        readableId,
        name: "Renamed"
      });
      expect(refused).toBeRefused({ category: "rule" });
    }
    const wrongType = await items.updateItem(ctx, {
      ...part,
      id: company.partId,
      type: "Tool",
      name: "Renamed"
    });
    expect(wrongType).toBeRefused({ category: "rule" });
    expect(await itemOf(company, company.partId)).toEqual(stored);

    const saved = await items.updateItem(ctx, {
      ...part,
      id: company.partId,
      readableId: number,
      name: "Bracket, painted"
    });
    expect(saved).toBeOk();
    expect(await itemOf(company, company.partId)).toEqual({
      ...stored,
      name: "Bracket, painted"
    });
  });

  test("finds no item of another company", async ({ as, otherCompany }) => {
    const result = await items.updateItem(as.system(), {
      ...part,
      id: otherCompany.partId,
      name: "Renamed"
    });

    expect(result).toBeRefused({ category: "rule" });
    expect((await itemOf(otherCompany, otherCompany.partId)).name).toBe(
      "Bracket"
    );
  });
});

describe("an item's cost", () => {
  test("needs Edit on the page of the item's own type", async ({
    as,
    company
  }) => {
    const tool = await seedItem(company, "tool", { type: "Tool" });
    const ctx = as.employee({
      "parts.tools": ["view", "create", "update"],
      "parts.parts": ["view"]
    });
    const setCost = (itemId: string) =>
      items.updateItemCost(ctx, { itemId, cost: { unitCost: 12 } });

    expect(await setCost(tool)).toBeOk();
    expect(await setCost(company.partId)).toBeRefused({
      category: "forbidden",
      status: 403
    });
    const unitCosts = new Map(
      (await costsOf(company)).map((row) => [row.itemId, row.unitCost])
    );
    expect(unitCosts.get(tool)).toBe(12);
    expect(unitCosts.get(company.partId)).toBe(10);
  });
});

describe("renaming a service", () => {
  const SERVICES = { "parts.services": "all" } as const;
  const rename = (as: TwoCompanies["as"], itemId: string, name: string) =>
    items.renameService(as.employee(SERVICES), { itemId, name });

  test("changes its number and name, and refuses a name another service has", async ({
    as,
    company
  }) => {
    const repair = await seedItem(company, "REPAIR", {
      type: "Service",
      itemTrackingType: "Non-Inventory",
      name: "Repair"
    });
    const renamed = `${company.prefix}-FIT`;

    expect(await rename(as, company.serviceId, repair)).toBeRefused({
      category: "rule",
      message: `A service named "${repair}" already exists`
    });
    expect(await rename(as, company.serviceId, renamed)).toBeOk({
      readableId: renamed
    });
    expect(await itemOf(company, company.serviceId)).toMatchObject({
      readableId: renamed,
      name: renamed
    });
  });

  test("keeps its number when the rename cannot be written", async ({
    as,
    company
  }) => {
    const before = await itemOf(company, company.serviceId);
    const renamed = `${company.prefix}-FIT`;

    const result = await withRefusedWrites(
      company.db,
      "item",
      sql`"readableId" = ${sql.lit(renamed)}`,
      () => rename(as, company.serviceId, renamed)
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to update service name"
    });
    expect(await itemOf(company, company.serviceId)).toEqual(before);
  });
});

/** The operation of a made part's method version, made in `status`. */
async function methodOperationIn(
  company: Company,
  key: string,
  status: "Draft" | "Active"
) {
  const made = await addPart(company, key, { make: true });
  const makeMethodId = await setMethod(company, made, {
    uses: [{ itemId: company.partId, quantity: 2 }],
    operation: `${key}-WELD`,
    status
  });
  const { id } = await company.db
    .selectFrom("methodOperation")
    .select("id")
    .where("makeMethodId", "=", makeMethodId)
    .executeTakeFirstOrThrow();
  return { itemId: made, operationId: id };
}

describe("a method operation's steps", () => {
  test("may change on a Draft version only", async ({ as, company }) => {
    const check = (operationId: string) =>
      items.assertMethodOperationIsDraft(as.employee(PARTS_EDIT), {
        operationId
      });
    const draft = await methodOperationIn(company, "DRAFT", "Draft");
    const active = await methodOperationIn(company, "ACTIVE", "Active");

    expect(await check(draft.operationId)).toBeOk({
      operationId: draft.operationId
    });
    expect(await check(active.operationId)).toBeRefused({
      category: "rule",
      message:
        'Cannot modify steps on a method version with status "Active". Only Draft versions can be modified.'
    });
  });
});

describe("an item's buildable quantity", () => {
  test("is counted at a location of the company, and not at another company's", async ({
    as,
    company,
    otherCompany
  }) => {
    const { itemId } = await methodOperationIn(company, "FRAME", "Active");
    // The part is stocked in the unit the method uses, so it can be counted.
    await seedBatch(company, (trx) =>
      trx
        .updateTable("item")
        .set({ unitOfMeasureCode: "EA" })
        .where("id", "=", company.partId)
        .where("companyId", "=", company.companyId)
        .execute()
    );
    const buildable = (locationId: string) =>
      items.getBuildableQuantity(as.employee(PARTS_EDIT), {
        itemId,
        locationId
      });

    expect(await buildable(otherCompany.locationId)).toBeRefused({
      category: "notFound",
      message: "Location not found"
    });
    // No stock of the part it is made from.
    expect(await buildable(company.locationId)).toBeOk(
      expect.objectContaining({
        itemId,
        locationId: company.locationId,
        quantityOnHand: 0,
        quantityBuildable: 0,
        hasMakeMethod: true,
        unitMismatches: []
      })
    );
  });
});
