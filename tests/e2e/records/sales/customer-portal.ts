// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  expect,
  form,
  type RecordContext,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { customerPortalValidator } from "~/modules/sales/sales.models";
import { laterDate } from "../made-up.ts";

type Input = TestFormInput<typeof customerPortalValidator>;

const newPortal = form<Input>("customerPortal");

/** A customer's portal: a link that shows the customer their orders, with
 *  no sign-in. */
export const customerPortal = defineRecord({
  name: "customerPortal",

  async create(
    { app, ui }: RecordContext,
    { customer, ...input }: { customer: { name: string } } & Input
  ) {
    await app.goto("/x/sales/customer-portals/new");
    const entered = await ui.save(newPortal, {
      customerId: customer.name,
      expiresOn: laterDate(),
      ...input
    });
    // The list's row of the customer holds the link to hand them.
    const link = await ui
      .in("row", { holding: customer.name })
      .named(/\/share\/customer\//)
      .getAttribute("href");
    if (!link) throw new Error(`no portal link for ${customer.name}`);
    return { customer, link, entered };
  },

  actions: (portal, { app, ui }) => ({
    assert: {
      /** The list shows the day its link stops working. */
      async expiresOn(date: string) {
        await app.goto("/x/sales/customer-portals");
        const row = ui.in("row", { holding: portal.customer.name });
        await row.sees(date);
        await expect(row.named(/\/share\/customer\//)).toHaveCount(1);
      }
    }
  })
});
