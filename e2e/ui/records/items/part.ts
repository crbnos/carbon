// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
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

export type PartInput = TestFormInput<typeof partValidator>;
export type CostInput = TestFormInput<typeof itemCostValidator>;

export const newPart = form<PartInput>("part");
const costing = form<CostInput>("part.costing");

export const part = defineRecord({
  name: "part",

  async create({ app, ui }, input: PartInput = {}) {
    const replenishmentSystem = input.replenishmentSystem ?? "Buy";
    await app.open("/x/part/new");
    const entered = await ui.save(newPart, {
      id: unique("T").replace(" ", "-"),
      name: faker.commerce.productName(),
      replenishmentSystem,
      postingGroupId: any,
      // A bin at the plant: the demo company's rules want stock in one.
      defaultStorageUnitId: "A1-L1",
      // A made part's cost comes from its method, and only it has a lot size.
      ...(replenishmentSystem === "Buy"
        ? { unitCost: Number(faker.commerce.price()) }
        : { lotSize: faker.number.int({ min: 1, max: 50 }) }),
      description: faker.commerce.productDescription(),
      ...input
    });
    return {
      id: await ui.recordId("part"),
      /** Its part ID, which the item pickers list it by. */
      readableId: entered.id ?? "",
      entered
    };
  },

  actions: (part, { app, ui }) => ({
    /** Saves the part's costing form. */
    async setCost(cost: CostInput) {
      await app.open(`/x/part/${part.id}/costing`);
      await ui.save(costing, cost);
    },

    /** What its pages must show. */
    assert: {
      /** Its pages show these, of what its forms hold. */
      async matches({
        name,
        description,
        replenishmentSystem,
        postingGroupId,
        unitOfMeasureCode,
        unitCost,
        costingMethod,
        defaultStorageUnitId
      }: PartInput & CostInput) {
        await app.open(`/x/part/${part.id}/details`);
        const details = [
          name,
          description,
          replenishmentSystem,
          postingGroupId,
          unitOfMeasureCode
        ];
        await ui
          .in("region", "Properties")
          .sees(...details.flatMap((value) => value ?? []));
        await app.open(`/x/part/${part.id}/costing`);
        await ui.form("part.costing").shows({ unitCost, costingMethod });
        await app.open(`/x/part/${part.id}/inventory`);
        await ui.shows({ defaultStorageUnitId });
      },

      /** Quantity on hand, as every stock screen shows it. */
      async hasStock(quantity: number) {
        await app.open(`/x/part/${part.id}/inventory`);
        await ui.in("group", "Quantity on Hand").sees(String(quantity));
      }
    }
  })
});
