// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  expect,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { customerPortalValidator } from "~/modules/sales/sales.models";
import { laterDate } from "../made-up.ts";

type Input = TestFormInput<typeof customerPortalValidator>;

const newPortal = form<Input>("customerPortal");

async function create(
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
}

/** A customer's portal: a link that shows the customer their orders, with
 *  no sign-in. */
export class CustomerPortal extends TestRecord<Made<typeof create>> {
  static readonly recordName = "customerPortal";
  static readonly create = create;

  readonly assert = {
    /** The list shows the day its link stops working. */
    expiresOn: async (date: string) => {
      await this.app.goto("/x/sales/customer-portals");
      const row = this.ui.in("row", { holding: this.made.customer.name });
      await row.sees(date);
      await expect(row.named(/\/share\/customer\//)).toHaveCount(1);
    }
  };
}
