// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCutoverInventoryValuation } from "@carbon/database/accounting-cutover-reads";
import { validator } from "@carbon/form";
import { msg } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { SetupBody, SetupSection } from "~/components/Setup";
import {
  accountingActivationGate,
  cutoverItemCostValidator
} from "~/modules/accounting/accounting.models";
import { getActivationCutover } from "~/modules/accounting/accounting.service";
import {
  ActivationFooter,
  InventoryCostTable
} from "~/modules/accounting/ui/Activation";
import { getDatabaseClient } from "~/services/database.server";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Inventory`,
  to: path.to.accountingActivationStep("inventory")
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    accountingActivationGate("View")
  );
  const { cutoverDate } = await getActivationCutover(
    client,
    companyId,
    request
  );
  const inventory = await getCutoverInventoryValuation(getDatabaseClient(), {
    companyId,
    cutoverDate
  });
  return { cutoverDate, inventory };
}

/** Sets or clears the opening cost of a FIFO or LIFO item. */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(cutoverItemCostValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.accounting.setCutoverItemCost({
    itemId: input.data.itemId,
    unitCost: input.data.unitCost ?? null
  });
}

/** Step 2: the stock the enable opens with, and the cost of each item. */
export default function AccountingActivationInventoryRoute() {
  const { cutoverDate, inventory } = useLoaderData<typeof loader>();

  return (
    <>
      <SetupBody>
        <SetupSection
          title={<Trans>Inventory</Trans>}
          description={
            <Trans>
              The enable resets each item's stock to its on-hand quantity at the
              cutover date, at the unit cost below. Review the cost of every
              item: a FIFO or LIFO item opens at the value of its cost layers
              unless you enter another cost.
            </Trans>
          }
        >
          <InventoryCostTable
            items={inventory.items}
            accounts={inventory.accounts}
            total={inventory.total}
          />
        </SetupSection>
      </SetupBody>
      <ActivationFooter step="inventory" cutoverDate={cutoverDate} />
    </>
  );
}
