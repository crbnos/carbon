// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  defineRecord,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { fixedAssetCapitalizeValidator } from "~/modules/accounting/accounting.models";
import type { inventoryAdjustmentValidator } from "~/modules/inventory/inventory.models";
import type {
  itemCostValidator,
  itemPlanningValidator,
  itemPurchasingValidator,
  itemSupersessionValidator,
  methodMaterialValidator,
  partValidator
} from "~/modules/items/items.models";
import type { itemInspectionDocumentAssignmentValidator } from "~/modules/quality/quality.models";
import type { Context } from "../../context.ts";
import { stockTransfer } from "../inventory/stock-transfer.ts";
import { inDays } from "../made-up.ts";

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
const supersession =
  form<TestFormInput<typeof itemSupersessionValidator>>("part.supersession");
const material =
  form<TestFormInput<typeof methodMaterialValidator>>("method.material");
const adjustment = form<
  Omit<TestFormInput<typeof inventoryAdjustmentValidator>, "adjustmentType">
>("inventoryAdjustment");

/** An Update Inventory of one storage unit, by the type its list shows. */
export type AdjustmentInput = Omit<
  TestFormInput<typeof inventoryAdjustmentValidator>,
  "adjustmentType"
> & {
  adjustment:
    | "Set Quantity"
    | "Positive Adjustment"
    | "Negative Adjustment"
    | "Scrap";
};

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

  actions: (part, context) => {
    const { app, ui } = context;
    return {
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

      /** Changes what a storage unit holds of it, as Update Inventory does. */
      async adjustInventory({ adjustment: type, ...input }: AdjustmentInput) {
        await app.goto(`/x/part/${part.id}/inventory`);
        await ui.press("Update Inventory");
        await ui.form("inventoryAdjustment").choose("Adjustment Type", type);
        await ui.save(adjustment, input);
      },

      /** Which promised dates an order is warned about. */
      async checkDeliveryDatesBy(check: "None" | "Lead Time") {
        await app.goto(`/x/part/${part.id}/planning`);
        await ui.save(planning, { deliveryDateControl: check });
      },

      /** Leaves it to the company's check. */
      async clearDeliveryDateCheck() {
        await app.goto(`/x/part/${part.id}/planning`);
        await ui.form("part.planning").press("Clear Delivery Date Check");
        await ui.form("part.planning").submit();
      },
      /** Moves `quantity` of the only lot in the storage unit `from` to the
       *  one `to`; returns the stock transfer that records the move. */
      async moveStock({
        from,
        to,
        quantity
      }: {
        from: string;
        to: string;
        quantity: number;
      }) {
        await app.goto(`/x/part/${part.id}/inventory`);
        await ui.in("group", from).press("Actions");
        await ui.press("Move to Another Storage Unit");
        await ui.in("dialog").choose("To", to);
        await ui.in("dialog").type("Quantity", quantity);
        await ui.in("dialog").press("Move", { saves: true });
        // The toast names the transfer that recorded the move.
        const recorded = await ui.named(/^ST\d+$/).getAttribute("href");
        await app.goto(recorded ?? "");
        const id = await ui.recordId("stock-transfer");
        return bindRecord(stockTransfer, { id }, context);
      },

      /** Phases it out in favour of `successor`, from today. */
      async supersede({
        successor,
        ...input
      }: Omit<
        TestFormInput<typeof itemSupersessionValidator>,
        "successorItemId"
      > & { successor: { readableId: string } }) {
        await app.goto(`/x/part/${part.id}/planning`);
        await ui.save(supersession, {
          supersessionMode: "Prefer New",
          discontinuationDate: inDays(0),
          successorItemId: successor.readableId,
          successorEffectivityDate: inDays(0),
          ...input
        });
      },

      /** Adds `quantity` of `component` to its bill of material. */
      async addMaterial(input: {
        part: { readableId: string };
        quantity: number;
        /** The storage unit, at the user's location, it is taken from. */
        storageUnit?: string;
      }) {
        await app.goto(`/x/part/${part.id}/details`);
        await ui.press("Add Item");
        if (input.storageUnit) {
          // A new line opens with its source shown. Picking the part fills
          // the line from it, but not where it is taken from.
          await ui
            .form("method.material")
            .choose("Storage Unit", input.storageUnit);
        }
        await ui.save(material, {
          itemId: input.part.readableId,
          quantity: input.quantity
        });
      },

      /** Runs planning again, as Recalculate on a planning page does. */
      async recalculatePlanning() {
        await app.goto("/x/purchasing/planning");
        await ui.press("Recalculate", { saves: true });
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

      /** Leaves it to the company's check, which a new company sets to none. */
      async clearDeliveryDateCheck() {
        await app.goto(`/x/part/${part.id}/planning`);
        await ui.form("part.planning").press("Clear Delivery Date Check");
        await ui.form("part.planning").submit();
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
          await ui
            .properties()
            .sees(...details.flatMap((value) => value ?? []));
          await app.goto(`/x/part/${part.id}/costing`);
          await ui.form("part.costing").shows({ unitCost, costingMethod });
          await app.goto(`/x/part/${part.id}/inventory`);
          await ui.shows({ defaultStorageUnitId });
        },

        /** Its successor is superseded in turn: `chain` reads "A → B → C". */
        async warnsOfChain(chain: string) {
          await app.goto(`/x/part/${part.id}/planning`);
          await ui.sees(
            "Supersession chain detected",
            `${chain}. Consider pointing this part directly at the final successor.`
          );
        },

        /** It replaces `predecessor`, in the `mode` set on that part. */
        async supersedes(predecessor: { readableId: string }, mode: string) {
          await app.goto(`/x/part/${part.id}/planning`);
          await ui
            .in("listitem", { holding: predecessor.readableId })
            .sees(mode);
        },

        /** A planning page proposes `action` for it ("Order 10 …"). */
        async isPlanned(where: "purchasing" | "production", action: RegExp) {
          await app.goto(`/x/${where}/planning?search=${part.readableId}`);
          await ui.sees(action);
        },

        /** A planning page lists nothing of it. */
        async isNotPlanned(where: "purchasing" | "production") {
          await app.goto(`/x/${where}/planning?search=${part.readableId}`);
          await ui.sees("No data exists");
        },

        /** What one storage unit holds of it: lots and quantities. */
        async holds(storageUnit: string, ...texts: string[]) {
          await app.goto(`/x/part/${part.id}/inventory`);
          await ui.in("group", storageUnit).sees(...texts);
        },

        /** Its lots of one batch number, each by its quantity and status. */
        async hasLots(
          batch: string,
          lots: { quantity: number; status: string }[]
        ) {
          await app.goto(`/x/inventory/tracked-entities?search=${batch}`);
          for (const { quantity, status } of lots) {
            await ui.in("row", { holding: String(quantity) }).sees(status);
          }
        },

        /** Stock on hand that planning does not count on: it is in storage
         *  units that are non-nettable. */
        async leavesOutOfPlanning(quantity: number) {
          await app.goto(`/x/part/${part.id}/planning`);
          await ui.sees(
            `${quantity} in non-nettable storage, not planned against`
          );
        },

        /** Whether it is active: only an active part reaches the item pickers. */
        async isActive(active: boolean) {
          await app.goto(`/x/part/${part.id}/details`);
          await ui.properties().shows({ active });
        },

        /** It is set to be replaced by no other part. */
        async hasNoSupersession() {
          await app.goto(`/x/part/${part.id}/planning`);
          await ui
            .form("part.supersession")
            .shows({ supersessionMode: "None" });
        },

        /** Quantity on hand, as every stock screen shows it. */
        async hasStock(quantity: number) {
          await app.goto(`/x/part/${part.id}/inventory`);
          await ui.in("group", "Quantity on Hand").sees(String(quantity));
        }
      }
    };
  }
});
