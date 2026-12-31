// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCutoverInventoryPlan } from "@carbon/database/accounting-cutover-reads";
import { validator } from "@carbon/form";
import { Alert, AlertDescription, AlertTitle } from "@carbon/react";
import { msg } from "@lingui/core/macro";
import { Plural, Trans } from "@lingui/react/macro";
import { LuInfo, LuTriangleAlert } from "react-icons/lu";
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
  const inventoryPlan = await getCutoverInventoryPlan(getDatabaseClient(), {
    companyId,
    cutoverDate,
    preservePreCutoverLayers: true
  });
  const layeredItemCount = inventoryPlan.valuation.items.filter(
    (item) =>
      (item.costingMethod === "FIFO" || item.costingMethod === "LIFO") &&
      item.quantity > 0
  ).length;
  return {
    cutoverDate,
    inventory: inventoryPlan.valuation,
    preservation: {
      layeredItemCount,
      preservedLayerCount: inventoryPlan.plan.summary.preservedLayerCount,
      preservedChildAdjustmentCount:
        inventoryPlan.plan.summary.preservedChildAdjustmentCount,
      preservedSerialLayerCount:
        inventoryPlan.plan.summary.preservedSerialLayerCount,
      hasImportedOpeningLayers: inventoryPlan.hasImportedOpeningLayers,
      overriddenLayeredItems: inventoryPlan.overriddenLayeredItems,
      issues: inventoryPlan.plan.issues
    }
  };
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
  const { cutoverDate, inventory, preservation } =
    useLoaderData<typeof loader>();
  const nonOverrideIssues = preservation.issues.filter(
    (issue) => issue.code !== "CONTRADICTORY_ITEM_COST_OVERRIDE"
  );

  return (
    <>
      <SetupBody>
        <SetupSection
          title={<Trans>Inventory</Trans>}
          description={
            <Trans>
              Review each item's on-hand quantity and opening cost as of the
              cutover date. On the Enable step, you can preserve individual
              pre-cutover FIFO, LIFO, and serial cost layers or reset each item
              to one blended opening layer at the unit cost below.
            </Trans>
          }
        >
          {preservation.layeredItemCount > 0 && (
            <Alert className="max-w-3xl">
              <LuInfo className="h-4 w-4" />
              <AlertTitle>
                <Trans>Historical FIFO, LIFO, and serial cost layers</Trans>
              </AlertTitle>
              <AlertDescription className="flex flex-col gap-1">
                <p>
                  <Plural
                    value={preservation.preservedLayerCount}
                    one="# historical cost layer is ready to preserve across the cutover."
                    other="# historical cost layers are ready to preserve across the cutover."
                  />
                  {preservation.preservedSerialLayerCount > 0 && (
                    <>
                      {" "}
                      <Plural
                        value={preservation.preservedSerialLayerCount}
                        one="Includes # serial-specific layer."
                        other="Includes # serial-specific layers."
                      />
                    </>
                  )}
                  {preservation.preservedChildAdjustmentCount > 0 && (
                    <>
                      {" "}
                      <Plural
                        value={preservation.preservedChildAdjustmentCount}
                        one="Includes # attached cost adjustment."
                        other="Includes # attached cost adjustments."
                      />
                    </>
                  )}
                </p>
                {preservation.hasImportedOpeningLayers && (
                  <p>
                    <Trans>
                      Imported historical opening layers require layer
                      preservation on the Enable step. Do not enter manual
                      blended unit cost overrides for imported items.
                    </Trans>
                  </p>
                )}
              </AlertDescription>
            </Alert>
          )}
          {preservation.overriddenLayeredItems.length > 0 && (
            <Alert variant="destructive" className="max-w-3xl">
              <LuTriangleAlert className="h-4 w-4" />
              <AlertTitle>
                <Trans>
                  Manual unit cost overrides conflict with layer preservation
                </Trans>
              </AlertTitle>
              <AlertDescription>
                <Trans>
                  Typing a manual unit cost blends FIFO/LIFO tiers and is
                  refused when preserving pre-cutover layers. Reset the override
                  on{" "}
                  {preservation.overriddenLayeredItems
                    .map((item) => item.readableId)
                    .join(", ")}{" "}
                  if you intend to preserve historical cost layers.
                </Trans>
              </AlertDescription>
            </Alert>
          )}
          {nonOverrideIssues.length > 0 && (
            <Alert variant="destructive" className="max-w-3xl">
              <LuTriangleAlert className="h-4 w-4" />
              <AlertTitle>
                <Trans>
                  Issues blocking pre-cutover cost layer preservation
                </Trans>
              </AlertTitle>
              <AlertDescription>
                <ul className="list-disc pl-4">
                  {nonOverrideIssues.map((issue) => (
                    <li
                      key={`${issue.code}:${issue.itemId ?? issue.accountId ?? ""}:${issue.message}`}
                    >
                      {issue.message}
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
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
