// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  expect,
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import { formatDate } from "@carbon/utils/date";
import type {
  leaseLineValidator,
  leaseValidator
} from "~/modules/purchasing/purchasing.models";
import { PurchaseInvoice } from "../invoicing/purchase-invoice.ts";
import { inDays, usd } from "../made-up.ts";
import type { Supplier } from "./purchase-order.ts";

const details = form<TestFormInput<typeof leaseValidator>>("lease");
const newAsset = form<TestFormInput<typeof leaseLineValidator>>("lease.asset");

/** The setup's first step; the lease is a draft until it is activated. */
async function create(
  { app, ui }: RecordContext,
  {
    supplier,
    openEnded,
    commencementDate = inDays(-2)
  }: { supplier: Supplier; openEnded?: boolean; commencementDate?: string }
) {
  await app.goto("/x/lease/new");
  // It runs until ended on notice; else the term the form proposes.
  if (openEnded) await ui.form("lease").choose("Duration", "Open-ended");
  const entered = await ui.save(details, {
    supplierId: supplier.name,
    supplierLocationId: supplier.location,
    supplierContactId: supplier.contact,
    locationId: "Headquarters",
    // By default before today in every time zone, so a payment is due.
    commencementDate,
    assignee: any,
    description: faker.lorem.sentence()
  });
  return { id: await ui.recordId("lease"), entered };
}

/** What the company leases from a supplier. */
export class Lease extends TestRecord<Made<typeof create>> {
  static readonly recordName = "lease";
  static readonly create = create;

  private get due() {
    return formatDate(this.made.entered.commencementDate ?? "");
  }

  private get setup() {
    return `/x/lease/${this.made.id}/setup`;
  }

  private get page() {
    return `/x/lease/${this.made.id}/details`;
  }

  private async openAsset(asset: string) {
    await this.app.goto(this.page);
    await this.ui.named(asset).click();
  }

  async addAsset(input: { paymentAmount: number }) {
    await this.app.goto(`${this.setup}/assets`);
    await this.ui.press("Add Asset");
    const entered = await this.ui.save(newAsset, {
      description: unique(faker.commerce.productName()),
      serialNumber: unique("SN").replace(" ", "-"),
      ...input
    });
    /** As the lease's explorer lists it. */
    return entered.description ?? "";
  }

  /** Goes through the rest of the setup, and starts the lease. */
  async activate() {
    const { ui } = this;
    await this.app.goto(`${this.setup}/assets`);
    await ui.press("Next");
    await ui.press("Next");
    await ui.press("Next");
    await ui.sees("The lease is ready to activate.");
    await ui.press("Activate");
    await ui.press("Activate", { saves: true });
  }

  /** Drafts a purchase invoice of each payment that is due. */
  async invoice() {
    await this.app.goto(this.page);
    await this.ui.press("Invoice Now");
    await this.ui.press("Invoice", { saves: true });
  }

  /** Its lease ID, as a run lists it. */
  async readableId() {
    await this.app.goto(this.page);
    return this.ui.title();
  }

  /** Ends `asset` on the last day a lease run has put on the books,
   *  which the termination proposes. */
  async terminate(asset: string) {
    await this.openAsset(asset);
    await this.ui.press("Terminate");
    await this.ui.press("Terminate Asset", { saves: true });
  }

  /** Opens the invoice of its first payment. */
  async openInvoice() {
    await this.app.goto(this.page);
    await this.ui.in("row", { holding: this.due }).named(/^AP/).click();
    const id = await this.ui.recordId("purchase-invoice");
    return bindRecord(PurchaseInvoice, { id }, this.context);
  }

  /** Follows its last step's link to the setting that refuses it. */
  async openRefusingSetting(link: string) {
    await this.app.goto(`${this.setup}/review`);
    await this.ui.press(link);
  }

  readonly assert = {
    /** Its last step says why it cannot be activated, and offers no
     *  Activate. */
    cannotActivate: async (reason: string) => {
      await this.app.goto(`${this.setup}/review`);
      await this.ui.sees(reason);
      await expect(this.ui.named("Activate")).toBeDisabled();
    },
    /** The page of `asset` shows its status. */
    assetHasStatus: async (asset: string, status: string) => {
      await this.openAsset(asset);
      await this.ui.sees(status);
    },
    /** Its first payment is on no invoice, and waits to be invoiced. */
    isPending: async () => {
      await this.app.goto(this.page);
      await this.ui.in("row", { holding: this.due }).sees("Pending");
    },
    /** The setup's first step shows what was `entered`. */
    matchesEntered: async () => {
      await this.app.goto(`${this.setup}/details`);
      await this.ui.form("lease").shows(this.made.entered);
    },
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    },
    /** Its first payment, of `amount`, is on a draft invoice. */
    isInvoiced: async (amount: number) => {
      await this.app.goto(this.page);
      await this.ui.in("row", { holding: this.due }).sees(usd(amount), "Draft");
    }
  };
}
