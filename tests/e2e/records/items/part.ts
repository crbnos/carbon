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
import type { fixedAssetCapitalizeValidator } from "~/modules/accounting/accounting.models";
import type {
  itemCostValidator,
  itemPlanningValidator,
  itemPurchasingValidator,
  partValidator
} from "~/modules/items/items.models";
import type { itemInspectionDocumentAssignmentValidator } from "~/modules/quality/quality.models";
import type { Context } from "../../context.ts";

export type PartInput = TestFormInput<typeof partValidator>;
export type CostInput = TestFormInput<typeof itemCostValidator>;

export const newPart = form<PartInput>("part");
const costing = form<CostInput>("part.costing");
const capitalization = form<
  TestFormInput<typeof fixedAssetCapitalizeValidator>
>("fixedAsset.capitalize");
const planning =
  form<TestFormInput<typeof itemPlanningValidator>>("part.planning");
const inspection =
  form<TestFormInput<typeof itemInspectionDocumentAssignmentValidator>>(
    "part.inspection"
  );
const purchasing =
  form<TestFormInput<typeof itemPurchasingValidator>>("part.purchasing");

export const part = defineRecord({
  name: "part",

  async create({ app, ui, setup }: Context, input: PartInput = {}) {
    const replenishmentSystem = input.replenishmentSystem ?? "Buy";
    const postingGroupId = await setup.itemPostingGroup();
    // A bin to keep it in, at the user's location.
    const defaultStorageUnitId = await setup.storageUnit();
    await app.goto("/x/part/new");
    const entered = await ui.save(newPart, {
      id: unique("T").replace(" ", "-"),
      name: faker.commerce.productName(),
      replenishmentSystem,
      postingGroupId,
      defaultStorageUnitId,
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
      await app.goto(`/x/part/${part.id}/costing`);
      await ui.save(costing, cost);
    },

    /** Days it takes to buy. */
    /** What is received of it waits for an inspection to `plan`. */
    async requireReceiptInspection(plan: { name: string }) {
      await app.goto(`/x/part/${part.id}/quality`);
      await ui.save(inspection, { inspectionDocumentId: plan.name });
    },

    async setLeadTime(days: number) {
      await app.goto(`/x/part/${part.id}/purchasing`);
      await ui.save(purchasing, { leadTime: days });
    },

    /** Which promised dates an order is warned about. */
    async checkDeliveryDatesBy(check: "Lead Time") {
      await app.goto(`/x/part/${part.id}/planning`);
      await ui.save(planning, { deliveryDateControl: check });
    },

    /** Reorders `quantity` of it whenever its stock is projected under `point`. */
    async reorderAt(input: { point: number; quantity: number }) {
      await app.goto(`/x/part/${part.id}/planning`);
      await ui
        .form("part.planning")
        .choose("Reordering Policy", "Fixed Reorder");
      await ui.save(planning, {
        reorderPoint: input.point,
        reorderQuantity: input.quantity
      });
    },

    /** Takes the only unit in stock out of it, to be rented out. */
    async capitalize({ serialNumber }: { serialNumber: string }) {
      await app.goto(`/x/part/${part.id}/inventory`);
      await ui.sees(serialNumber);
      await ui.press("Actions");
      await ui.press("Capitalize as Fixed Asset");
      await ui.save(capitalization, {
        fixedAssetClassId: "Rental Fleet",
        name: unique(faker.commerce.productName())
      });
      const id = await ui.recordId("fixed-asset");
      await app.goto(`/x/fixed-asset/${id}`);
      // Its title is how the pickers list it.
      return { id, readableId: await ui.title() };
    },

    /** What its pages must show. */
    assert: {
      /** Material Planning, recalculated, suggests ordering `quantity` of it. */
      async isSuggestedAnOrderOf(quantity: number) {
        await app.goto("/x/purchasing/planning");
        await ui.press("Recalculate", { saves: true });
        // The grid writes the part ID and name in one element; the name has
        // its own.
        await ui
          .in("row", { holding: part.entered.name ?? "" })
          .sees(`Order ${quantity}`);
      },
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
        await app.goto(`/x/part/${part.id}/details`);
        const details = [
          name,
          description,
          replenishmentSystem,
          postingGroupId,
          unitOfMeasureCode
        ];
        await ui.properties().sees(...details.flatMap((value) => value ?? []));
        await app.goto(`/x/part/${part.id}/costing`);
        await ui.form("part.costing").shows({ unitCost, costingMethod });
        await app.goto(`/x/part/${part.id}/inventory`);
        await ui.shows({ defaultStorageUnitId });
      },

      /** Quantity on hand, as every stock screen shows it. */
      async hasStock(quantity: number) {
        await app.goto(`/x/part/${part.id}/inventory`);
        await ui.in("group", "Quantity on Hand").sees(String(quantity));
      }
    }
  })
});
