// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  itemCostValidator,
  partValidator
} from "~/modules/items/items.models";
import { oneOf } from "../made-up.ts";

export type PartInput = TestFormInput<typeof partValidator>;
export type CostInput = TestFormInput<typeof itemCostValidator>;

export const newPart = form<PartInput>("part");
const costing = form<CostInput>("part.costing");

export const part = defineRecord({
  name: "part",

  async create({ app, ui, db, company }, input: PartInput = {}) {
    const readableId = input.id ?? unique("T").replace(" ", "-");
    const replenishmentSystem = input.replenishmentSystem ?? "Buy";
    const entered = {
      id: readableId,
      name: faker.commerce.productName(),
      replenishmentSystem,
      postingGroupId: await oneOf(
        db
          .selectFrom("itemPostingGroup")
          .where("companyId", "=", company.id)
          .select("name")
      ),
      // A made part's cost comes from its method, and only it has a lot size.
      ...(replenishmentSystem === "Buy"
        ? { unitCost: Number(faker.commerce.price()) }
        : { lotSize: faker.number.int({ min: 1, max: 50 }) }),
      description: faker.commerce.productDescription(),
      ...input
    };
    await app.open("/x/part/new");
    await ui.save(newPart, entered);
    const item = await db
      .selectFrom("item")
      .where("readableId", "=", readableId)
      .where("type", "=", "Part")
      .where("companyId", "=", company.id)
      .select("id")
      .executeTakeFirstOrThrow();
    return { id: item.id, readableId, entered };
  },

  actions: (part, { app, ui }) => ({
    /** Saves the part's costing form. */
    async setCost(cost: CostInput) {
      await app.open(`/x/part/${part.id}/costing`);
      await ui.save(costing, cost);
    }
  }),

  questions: (part, { db, company }) => ({
    /** The part's item row: what every module reads about it. */
    item: () =>
      db
        .selectFrom("item")
        .where("id", "=", part.id)
        .where("companyId", "=", company.id)
        .select([
          "readableId",
          "name",
          "type",
          "replenishmentSystem",
          "unitOfMeasureCode",
          "active"
        ])
        .executeTakeFirstOrThrow(),
    /** What the part holds of what was `entered`. */
    saved: () =>
      db
        .selectFrom("item")
        .innerJoin("itemCost", "itemCost.itemId", "item.id")
        .innerJoin(
          "itemPostingGroup as group",
          "group.id",
          "itemCost.itemPostingGroupId"
        )
        .where("item.id", "=", part.id)
        .where("item.companyId", "=", company.id)
        .select([
          "item.readableId as id",
          "item.name",
          "item.replenishmentSystem",
          "item.description",
          "group.name as postingGroupId",
          "itemCost.unitCost"
        ])
        .executeTakeFirstOrThrow(),
    /** What the part costs, as costing and inventory valuation read it. */
    cost: () =>
      db
        .selectFrom("itemCost")
        .where("itemId", "=", part.id)
        .where("companyId", "=", company.id)
        .select(["unitCost", "costingMethod"])
        .executeTakeFirstOrThrow(),
    /** Every item in the company with this part's ID: one, unless a duplicate got in. */
    itemsWithSameId: () =>
      db
        .selectFrom("item")
        .where("readableId", "=", part.readableId)
        .where("companyId", "=", company.id)
        .select("name")
        .execute(),
    /** Quantity on hand: the sum of the item ledger, which every stock screen reads. */
    async stock() {
      const { quantity } = await db
        .selectFrom("itemLedger")
        .where("itemId", "=", part.id)
        .where("companyId", "=", company.id)
        .select(({ fn }) => fn.sum<number | null>("quantity").as("quantity"))
        .executeTakeFirstOrThrow();
      return quantity ?? 0;
    }
  })
});
