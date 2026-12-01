// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  faker,
  form,
  row,
  rows,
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
        db.from("itemPostingGroup").select("name").eq("companyId", company.id)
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
    const item = await row(
      db
        .from("item")
        .select("id")
        .eq("readableId", readableId)
        .eq("type", "Part")
        .eq("companyId", company.id)
    );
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
      row(
        db
          .from("item")
          .select(
            "readableId, name, type, replenishmentSystem, unitOfMeasureCode, active"
          )
          .eq("id", part.id)
          .eq("companyId", company.id)
      ),
    /** What the part holds of what was `entered`. */
    async saved() {
      const item = await row(
        db
          .from("item")
          .select(
            "readableId, name, description, replenishmentSystem, cost:itemCost!itemCost_itemId_fkey(unitCost, group:itemPostingGroup(name))"
          )
          .eq("id", part.id)
          .eq("companyId", company.id)
      );
      const cost = item.cost[0];
      return {
        id: item.readableId,
        name: item.name,
        replenishmentSystem: item.replenishmentSystem,
        postingGroupId: cost?.group?.name,
        unitCost: cost?.unitCost,
        description: item.description
      };
    },
    /** What the part costs, as costing and inventory valuation read it. */
    cost: () =>
      row(
        db
          .from("itemCost")
          .select("unitCost, costingMethod")
          .eq("itemId", part.id)
          .eq("companyId", company.id)
      ),
    /** Every item in the company with this part's ID: one, unless a duplicate got in. */
    itemsWithSameId: () =>
      rows(
        db
          .from("item")
          .select("name")
          .eq("readableId", part.readableId)
          .eq("companyId", company.id)
      ),
    /** Quantity on hand: the sum of the item ledger, which every stock screen reads. */
    async stock() {
      const entries = await rows(
        db
          .from("itemLedger")
          .select("quantity")
          .eq("itemId", part.id)
          .eq("companyId", company.id)
      );
      return entries.reduce((total, entry) => total + entry.quantity, 0);
    }
  })
});
