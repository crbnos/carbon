// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  defineRecord,
  expect,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import { formatDate } from "@carbon/utils/date";
import type {
  leaseLineValidator,
  leaseValidator
} from "~/modules/purchasing/purchasing.models";
import { purchaseInvoice } from "../invoicing/purchase-invoice.ts";
import { inDays, usd } from "../made-up.ts";
import type { Supplier } from "./purchase-order.ts";

const details = form<TestFormInput<typeof leaseValidator>>("lease");
const newAsset = form<TestFormInput<typeof leaseLineValidator>>("lease.asset");

/** What the company leases from a supplier. */
export const lease = defineRecord({
  name: "lease",

  /** The setup's first step; the lease is a draft until it is activated. */
  async create(
    { app, ui },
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
  },

  actions: (lease, context) => {
    const { app, ui } = context;
    const due = () => formatDate(lease.entered.commencementDate ?? "");
    const openAsset = async (asset: string) => {
      await app.goto(`/x/lease/${lease.id}/details`);
      await ui.named(asset).click();
    };
    const setup = `/x/lease/${lease.id}/setup`;
    return {
      async addAsset(input: { paymentAmount: number }) {
        await app.goto(`${setup}/assets`);
        await ui.press("Add Asset");
        const entered = await ui.save(newAsset, {
          description: unique(faker.commerce.productName()),
          serialNumber: unique("SN").replace(" ", "-"),
          ...input
        });
        /** As the lease's explorer lists it. */
        return entered.description ?? "";
      },

      /** Goes through the rest of the setup, and starts the lease. */
      async activate() {
        await app.goto(`${setup}/assets`);
        await ui.press("Next");
        await ui.press("Next");
        await ui.press("Next");
        await ui.sees("The lease is ready to activate.");
        await ui.press("Activate");
        await ui.press("Activate", { saves: true });
      },

      /** Drafts a purchase invoice of each payment that is due. */
      async invoice() {
        await app.goto(`/x/lease/${lease.id}/details`);
        await ui.press("Invoice Now");
        await ui.press("Invoice", { saves: true });
      },

      /** Its lease ID, as a run lists it. */
      async readableId() {
        await app.goto(`/x/lease/${lease.id}/details`);
        return ui.title();
      },

      /** Ends `asset` on the last day a lease run has put on the books,
       *  which the termination proposes. */
      async terminate(asset: string) {
        await openAsset(asset);
        await ui.press("Terminate");
        await ui.press("Terminate Asset", { saves: true });
      },

      /** Opens the invoice of its first payment. */
      async openInvoice() {
        await app.goto(`/x/lease/${lease.id}/details`);
        await ui.in("row", { holding: due() }).named(/^AP/).click();
        const id = await ui.recordId("purchase-invoice");
        return bindRecord(purchaseInvoice, { id }, context);
      },

      /** Follows its last step's link to the setting that refuses it. */
      async openRefusingSetting(link: string) {
        await app.goto(`${setup}/review`);
        await ui.press(link);
      },

      assert: {
        /** Its last step says why it cannot be activated, and offers no
         *  Activate. */
        async cannotActivate(reason: string) {
          await app.goto(`${setup}/review`);
          await ui.sees(reason);
          await expect(ui.named("Activate")).toBeDisabled();
        },
        /** The page of `asset` shows its status. */
        async assetHasStatus(asset: string, status: string) {
          await openAsset(asset);
          await ui.sees(status);
        },
        /** Its first payment is on no invoice, and waits to be invoiced. */
        async isPending() {
          await app.goto(`/x/lease/${lease.id}/details`);
          await ui.in("row", { holding: due() }).sees("Pending");
        },
        /** The setup's first step shows what was `entered`. */
        async matchesEntered() {
          await app.goto(`${setup}/details`);
          await ui.form("lease").shows(lease.entered);
        },
        async hasStatus(status: string) {
          await app.goto(`/x/lease/${lease.id}/details`);
          await ui.status().sees(status);
        },
        /** Its first payment, of `amount`, is on a draft invoice. */
        async isInvoiced(amount: number) {
          await app.goto(`/x/lease/${lease.id}/details`);
          await ui.in("row", { holding: due() }).sees(usd(amount), "Draft");
        }
      }
    };
  }
});
