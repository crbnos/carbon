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
import { formatDate } from "@carbon/utils/date";
import type {
  leaseLineValidator,
  leaseValidator
} from "~/modules/purchasing/purchasing.models";
import { inDays, usd } from "../made-up.ts";
import type { Supplier } from "./purchase-order.ts";

const details = form<TestFormInput<typeof leaseValidator>>("lease");
const newAsset = form<TestFormInput<typeof leaseLineValidator>>("lease.asset");

/** What the company leases from a supplier. */
export const lease = defineRecord({
  name: "lease",

  /** The setup's first step; the lease is a draft until it is activated. */
  async create({ app, ui }, { supplier }: { supplier: Supplier }) {
    await app.open("/x/lease/new");
    const entered = await ui.save(details, {
      supplierId: supplier.name,
      supplierLocationId: supplier.location,
      supplierContactId: supplier.contact,
      locationId: "Manufacturing Plant",
      // Before today in every time zone, so a payment is due.
      commencementDate: inDays(-2),
      assignee: any,
      description: faker.lorem.sentence()
    });
    return { id: await ui.recordId("lease"), entered };
  },

  actions: (lease, { app, ui }) => {
    const setup = `/x/lease/${lease.id}/setup`;
    return {
      async addAsset(input: { paymentAmount: number }) {
        await app.open(`${setup}/assets`);
        await ui.press("Add Asset");
        await ui.save(newAsset, {
          description: unique(faker.commerce.productName()),
          serialNumber: unique("SN").replace(" ", "-"),
          ...input
        });
      },

      /** Goes through the rest of the setup, and starts the lease. */
      async activate() {
        await app.open(`${setup}/assets`);
        await ui.press("Next");
        await ui.press("Next");
        await ui.press("Next");
        await ui.sees("The lease is ready to activate.");
        await ui.press("Activate");
        await ui.press("Activate", { saves: true });
      },

      /** Drafts a purchase invoice of each payment that is due. */
      async invoice() {
        await app.open(`/x/lease/${lease.id}/details`);
        await ui.press("Invoice Now");
        await ui.press("Invoice", { saves: true });
      },

      assert: {
        /** The setup's first step shows what was `entered`. */
        async matchesEntered() {
          await app.open(`${setup}/details`);
          await ui.form("lease").shows(lease.entered);
        },
        async hasStatus(status: string) {
          await app.open(`/x/lease/${lease.id}/details`);
          await ui.status().sees(status);
        },
        /** Its first payment, of `amount`, is on a draft invoice. */
        async isInvoiced(amount: number) {
          await app.open(`/x/lease/${lease.id}/details`);
          const due = formatDate(lease.entered.commencementDate ?? "");
          await ui.in("row", { holding: due }).sees(usd(amount), "Draft");
        }
      }
    };
  }
});
