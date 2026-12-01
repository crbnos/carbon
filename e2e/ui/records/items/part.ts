// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  faker,
  row,
  rows,
  unique
} from "@carbon/testing/helpers";

export interface PartInput {
  /** The part ID people see; a new unique one when left out. */
  readableId?: string;
  name?: string;
  replenishmentSystem?: "Buy" | "Make" | "Buy and Make";
  unitCost?: number;
  /** The unit of measure's name as the picker lists it: "Box". */
  unitOfMeasure?: string;
}

export const part = defineRecord({
  name: "part",

  async create({ app, ui, db, company }, input: PartInput) {
    const readableId = input.readableId ?? unique("T").replace(" ", "-");
    await app.open("/x/part/new");
    await ui.fill({
      id: readableId,
      name: input.name ?? faker.commerce.productName(),
      replenishmentSystem: input.replenishmentSystem ?? "Buy",
      ...(input.unitOfMeasure === undefined
        ? {}
        : { unitOfMeasureCode: input.unitOfMeasure }),
      ...(input.unitCost === undefined ? {} : { unitCost: input.unitCost })
    });
    await ui.submit();
    const item = await row(
      db
        .from("item")
        .select("id")
        .eq("readableId", readableId)
        .eq("type", "Part")
        .eq("companyId", company.id)
    );
    return { id: item.id, readableId };
  },

  actions: (part, { app, ui }) => ({
    /** Saves the part's costing form. */
    async setCost(cost: {
      unitCost: number;
      costingMethod?: "Average" | "FIFO" | "LIFO";
    }) {
      await app.open(`/x/part/${part.id}/costing`);
      await ui.fill({
        ...(cost.costingMethod === undefined
          ? {}
          : { costingMethod: cost.costingMethod }),
        unitCost: cost.unitCost
      });
      await ui.submit();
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
