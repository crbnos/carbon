// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  expect,
  faker,
  form,
  type Made,
  TestRecord,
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
  partValidator,
  supplierPartValidator
} from "~/modules/items/items.models";
import type { itemInspectionDocumentAssignmentValidator } from "~/modules/quality/quality.models";
import type { Context } from "../../context.ts";
import { StockTransfer } from "../inventory/stock-transfer.ts";
import { inDays } from "../made-up.ts";

export type PartInput = TestFormInput<typeof partValidator>;

type PlanningPage = "purchasing" | "production";
/** What a planning page's button for new supply reads. */
const VERB = { purchasing: "Order", production: "Make" } as const;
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
const supplierPart =
  form<TestFormInput<typeof supplierPartValidator>>("supplier.part");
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

async function create({ app, ui, setup }: Context, input: PartInput = {}) {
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
}

export class Part extends TestRecord<Made<typeof create>, Context> {
  static readonly recordName = "part";
  static readonly create = create;

  /** Saves the part's costing form. */
  async setCost(cost: CostInput) {
    await this.app.goto(`/x/part/${this.made.id}/costing`);
    await this.ui.save(costing, cost);
  }

  /** What is received of it waits for an inspection to `plan`. */
  async requireReceiptInspection(plan: { name: string }) {
    await this.app.goto(`/x/part/${this.made.id}/quality`);
    await this.ui.save(inspection, { inspectionDocumentId: plan.name });
  }

  /** Changes what a storage unit holds of it, as Update Inventory does. */
  async adjustInventory({ adjustment: type, ...input }: AdjustmentInput) {
    const { ui } = this;
    await this.app.goto(`/x/part/${this.made.id}/inventory`);
    await ui.press("Update Inventory");
    await ui.form("inventoryAdjustment").choose("Adjustment Type", type);
    await ui.save(adjustment, input);
  }

  /** Each batch or serial of it gets its expiration date when it is
   *  received (shelf life Entered At Receipt). */
  async expiresAsReceived() {
    const { ui } = this;
    await this.app.goto(`/x/part/${this.made.id}/inventory`);
    await ui.press("Shelf-Life");
    await ui.press("Entered At Receipt");
    await ui.press("Save", { saves: true });
  }

  /** Brings units of it into stock as opening stock, one per serial, through
   *  the inventory list's Serial Quantities CSV: no order, no receipt. */
  async importOpeningSerials(location: string, serials: string[]) {
    const { app, ui } = this;
    const csv = [
      "Part Number,Revision,Location,Storage Unit,Serial Number,Expiration Date,Comment",
      ...serials.map((serial) =>
        [this.made.readableId, "", location, "", serial, "", ""].join(",")
      )
    ].join("\n");
    await app.goto("/x/inventory/quantities");
    await ui.press("Table actions");
    await ui.press("Import Serial Quantities CSV");
    await ui.in("dialog").attach("Choose a CSV file", {
      name: "opening-serials.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv)
    });
    await ui.in("dialog").press("Next");
    await ui.in("dialog").press("Confirm Import", { saves: true });
    await ui.sees("Every row was imported successfully.");
  }

  /** Which promised dates an order is warned about. */
  async checkDeliveryDatesBy(check: "None" | "Lead Time") {
    await this.app.goto(`/x/part/${this.made.id}/planning`);
    await this.ui.save(planning, { deliveryDateControl: check });
  }

  /** Leaves it to the company's check. */
  async clearDeliveryDateCheck() {
    const { ui } = this;
    await this.app.goto(`/x/part/${this.made.id}/planning`);
    await ui.form("part.planning").press("Clear Delivery Date Check");
    await ui.form("part.planning").submit();
  }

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
    const { app, ui } = this;
    await app.goto(`/x/part/${this.made.id}/inventory`);
    await ui.in("group", from).press("Actions");
    await ui.press("Move to Another Storage Unit");
    await ui.in("dialog").choose("To", to);
    await ui.in("dialog").type("Quantity", quantity);
    await ui.in("dialog").press("Move", { saves: true });
    // The toast names the transfer that recorded the move.
    const recorded = await ui.named(/^ST\d+$/).getAttribute("href");
    await app.goto(recorded ?? "");
    const id = await ui.recordId("stock-transfer");
    return bindRecord(StockTransfer, { id }, this.context);
  }

  /** Phases it out in favour of `successor`, from today. */
  async supersede({
    successor,
    ...input
  }: Omit<
    TestFormInput<typeof itemSupersessionValidator>,
    "successorItemId"
  > & { successor: { readableId: string } }) {
    await this.app.goto(`/x/part/${this.made.id}/planning`);
    await this.ui.save(supersession, {
      supersessionMode: "Prefer New",
      discontinuationDate: inDays(0),
      successorItemId: successor.readableId,
      successorEffectivityDate: inDays(0),
      ...input
    });
  }

  /** Adds `quantity` of `component` to its bill of material. */
  async addMaterial(input: {
    part: { readableId: string };
    quantity: number;
    /** The storage unit, at the user's location, it is taken from. */
    storageUnit?: string;
  }) {
    const { ui } = this;
    await this.app.goto(`/x/part/${this.made.id}/details`);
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
  }

  /** Reorders `quantity` of it whenever its stock is projected under `point`. */
  async reorderAt(input: { point: number; quantity: number }) {
    await this.app.goto(`/x/part/${this.made.id}/planning`);
    await this.ui
      .form("part.planning")
      .choose("Reordering Policy", "Fixed Reorder");
    await this.ui.save(planning, {
      reorderPoint: input.point,
      reorderQuantity: input.quantity
    });
  }

  /** Leaves its reordering to a person: planning sizes no order of it. */
  async reorderByHand() {
    await this.app.goto(`/x/part/${this.made.id}/planning`);
    await this.ui.form("part.planning").choose("Reordering Policy", "Manual");
    await this.ui.form("part.planning").submit();
  }

  /** Bought from `supplier` first: the supplier planning orders it from.
   *  The preferred supplier lists only the suppliers with a supplier part. */
  async buyFrom(supplier: { name: string }) {
    await this.app.goto(`/x/part/${this.made.id}/purchasing/new`);
    await this.ui.save(supplierPart, { supplierId: supplier.name });
    await this.app.goto(`/x/part/${this.made.id}/purchasing`);
    await this.ui.save(purchasing, { preferredSupplierId: supplier.name });
  }

  /** Its row of a planning page, with its drawer open. The row's button
   *  reads "Order 25" while planning suggests supply, else "Order". */
  private async planningDrawer(where: PlanningPage) {
    await this.app.goto(`/x/${where}/planning?search=${this.made.readableId}`);
    await this.ui.named(new RegExp(`${VERB[where]}( [\\d,]+)?$`)).click();
    return this.ui.in("dialog");
  }

  /** The `type` action planning lists for it, its row expanded. */
  private async planningLine(where: PlanningPage, type: string) {
    await this.app.goto(`/x/${where}/planning?search=${this.made.readableId}`);
    const expand = this.ui.named("Expand row");
    if (await expand.isVisible()) await expand.click();
    return this.ui.in("listitem", { holding: type });
  }

  /** Orders, or makes, what planning suggests of it. Its suggestion starts
   *  before today (`setLeadTime`), so it is rescheduled from today first:
   *  an order that starts in the past is not placed. */
  async orderFromPlanning(where: PlanningPage) {
    const drawer = await this.planningDrawer(where);
    await drawer.press("Reschedule from today");
    await drawer.press(VERB[where], { saves: true });
  }

  /** Firms, or unfirms, the planned order its drawer lists. */
  async firmPlannedOrder(firm: boolean) {
    const drawer = await this.planningDrawer("purchasing");
    await drawer.press(firm ? "Firm" : "Unfirm", { saves: true });
  }

  /** Releases the Planned job its drawer lists. */
  async releaseFromPlanning() {
    const drawer = await this.planningDrawer("production");
    await drawer.press("Release", { saves: true });
  }

  /** The job planning made of it, by the link its drawer's Open Jobs row
   *  holds. A released job is also in the drawer's chart, which loads on its
   *  own, so the link is read from a row only. */
  async plannedJob() {
    const drawer = await this.planningDrawer("production");
    const href = await drawer
      .in("row")
      .named(/^J\d{6}$/)
      .getAttribute("href");
    const id = href?.match(/\/x\/job\/([^/?]+)/)?.[1];
    if (!id) throw new Error(`${this.made.readableId}'s drawer links no job`);
    return { id };
  }

  /** Applies the `type` action planning lists for it ("Cancel", "Decrease"). */
  async applyFromPlanning(where: PlanningPage, type: string) {
    const line = await this.planningLine(where, type);
    await line.press("Apply", { saves: true });
  }

  /** Dismisses, or reopens, the `type` action planning lists for it. */
  async dismissFromPlanning(type: string, dismiss: boolean) {
    await (await this.planningLine("purchasing", type)).press("More options");
    await this.ui.press(dismiss ? "Dismiss" : "Reopen", { saves: true });
  }

  /** Runs planning again, as Recalculate on a planning page does. */
  async recalculatePlanning() {
    await this.app.goto("/x/purchasing/planning");
    await this.ui.press("Recalculate", { saves: true });
  }

  /** Days it takes to buy. */
  async setLeadTime(days: number) {
    await this.app.goto(`/x/part/${this.made.id}/purchasing`);
    await this.ui.save(purchasing, { leadTime: days });
  }

  /** Takes the only unit in stock out of it, to be rented out. */
  async capitalize({ serialNumber }: { serialNumber: string }) {
    const { app, ui } = this;
    await app.goto(`/x/part/${this.made.id}/inventory`);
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
  }

  /** What its pages must show. */
  readonly assert = {
    /** Its pages show these, of what its forms hold. */
    matches: async ({
      name,
      description,
      replenishmentSystem,
      postingGroupId,
      unitOfMeasureCode,
      unitCost,
      costingMethod,
      defaultStorageUnitId
    }: PartInput & CostInput) => {
      const { app, ui } = this;
      await app.goto(`/x/part/${this.made.id}/details`);
      const details = [
        name,
        description,
        replenishmentSystem,
        postingGroupId,
        unitOfMeasureCode
      ];
      await ui.properties().sees(...details.flatMap((value) => value ?? []));
      await app.goto(`/x/part/${this.made.id}/costing`);
      await ui.form("part.costing").shows({ unitCost, costingMethod });
      await app.goto(`/x/part/${this.made.id}/inventory`);
      await ui.shows({ defaultStorageUnitId });
    },

    /** Its successor is superseded in turn: `chain` reads "A → B → C". */
    warnsOfChain: async (chain: string) => {
      await this.app.goto(`/x/part/${this.made.id}/planning`);
      await this.ui.sees(
        "Supersession chain detected",
        `${chain}. Consider pointing this part directly at the final successor.`
      );
    },

    /** It replaces `predecessor`, in the `mode` set on that part. */
    supersedes: async (predecessor: { readableId: string }, mode: string) => {
      await this.app.goto(`/x/part/${this.made.id}/planning`);
      await this.ui
        .in("listitem", { holding: predecessor.readableId })
        .sees(mode);
    },

    /** A planning page proposes `action` for it ("Order 10 …"). */
    isPlanned: async (where: "purchasing" | "production", action: RegExp) => {
      await this.app.goto(
        `/x/${where}/planning?search=${this.made.readableId}`
      );
      await this.ui.sees(action);
    },

    /** An MRP run changed its planned orders: the MRP Runs list, kept to the
     *  runs that did, opens the newest on it, and its number there opens its
     *  order drawer on `where`'s Material Planning. */
    changedByPlanningRun: async (where: PlanningPage) => {
      await this.app.goto(
        `/x/production/planning-runs?filter=itemId:in:${this.made.id}`
      );
      // A run's start opens it, newest first: "12/23/26, 3:37 PM", or
      // "23/12/2026, 15:37" in another locale.
      await this.ui
        .named(/^\d{1,2}\/\d{1,2}\/\d{2,4}, /)
        .first()
        .click();
      const run = this.ui.in("dialog");
      const tabs = run.named(this.made.readableId).page().getByRole("dialog");
      // The run opens on its tabs, each named with its count.
      await expect(
        tabs.getByRole("tab", { name: /^Planned orders/ })
      ).toBeVisible();
      // The run's Actions tab names the part too: MRP asked to order it.
      await tabs.getByRole("tab", { name: /^Actions/ }).click();
      // One item found is open: the action reads "Order 25 for Dec 20, 2026".
      await run.sees(this.made.readableId, /^Order \d/);
      await tabs.getByRole("tab", { name: /^Planned orders/ }).click();
      const item = run.named(this.made.readableId);
      await item.click();
      await expect(item.page()).toHaveURL(
        new RegExp(`/x/${where}/planning\\?.*item=${this.made.id}`)
      );
      await this.ui.in("dialog").sees(this.made.readableId);
    },

    /** The `type` action planning lists for it shows `text`. */
    planningLineShows: async (type: string, text: string | RegExp) => {
      await (await this.planningLine("purchasing", type)).sees(text);
    },

    /** Its drawer's planned order is firm, or not: a firm order offers
     *  Unfirm and a planned one Firm. */
    isFirm: async (firm: boolean) => {
      const drawer = await this.planningDrawer("purchasing");
      await expect(drawer.named(firm ? "Unfirm" : "Firm")).toBeVisible();
    },

    /** Its planning drawer shows `text` (an order's status: Firm, Ready). */
    drawerShows: async (where: PlanningPage, text: string | RegExp) => {
      await (await this.planningDrawer(where)).sees(text);
    },

    /** The job planning made of it has `status`, on the job's own page. */
    plannedJobIs: async (status: string) => {
      const { id } = await this.plannedJob();
      await this.app.goto(`/x/job/${id}/details`);
      await this.ui.status().sees(status);
    },

    /** A planning page lists nothing of it. */
    isNotPlanned: async (where: "purchasing" | "production") => {
      await this.app.goto(
        `/x/${where}/planning?search=${this.made.readableId}`
      );
      await this.ui.sees("No data exists");
    },

    /**
     * What one storage unit holds of it: lots and quantities. A step marked
     * done in the MES issues its parts in a background job, so the page is
     * read again until it shows `texts`.
     */
    holds: async (storageUnit: string, ...texts: string[]) => {
      await expect(async () => {
        await this.app.goto(`/x/part/${this.made.id}/inventory`);
        await this.ui.in("group", storageUnit).sees(...texts);
      }).toPass({ timeout: 30_000 });
    },

    /** Its lots of one batch number, each by its quantity and status. */
    hasLots: async (
      batch: string,
      lots: { quantity: number; status: string }[]
    ) => {
      await this.app.goto(`/x/inventory/tracked-entities?search=${batch}`);
      for (const { quantity, status } of lots) {
        await this.ui.in("row", { holding: String(quantity) }).sees(status);
      }
    },

    /** Stock on hand that planning does not count on: it is in storage
     *  units that are non-nettable. */
    leavesOutOfPlanning: async (quantity: number) => {
      await this.app.goto(`/x/part/${this.made.id}/planning`);
      await this.ui.sees(
        `${quantity} in non-nettable storage, not planned against`
      );
    },

    /** Whether it is active: only an active part reaches the item pickers. */
    isActive: async (active: boolean) => {
      await this.app.goto(`/x/part/${this.made.id}/details`);
      await this.ui.properties().shows({ active });
    },

    /** It is set to be replaced by no other part. */
    hasNoSupersession: async () => {
      await this.app.goto(`/x/part/${this.made.id}/planning`);
      await this.ui
        .form("part.supersession")
        .shows({ supersessionMode: "None" });
    },

    /** Quantity on hand, as every stock screen shows it. */
    hasStock: async (quantity: number) => {
      await this.app.goto(`/x/part/${this.made.id}/inventory`);
      // As the page writes it: 1,100.
      await this.ui
        .in("group", "Quantity on Hand")
        .sees(quantity.toLocaleString("en-US"));
    }
  };
}
