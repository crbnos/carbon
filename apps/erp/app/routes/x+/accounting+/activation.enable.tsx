// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import {
  dayBeforeCutover,
  isMigrationClearingZero
} from "@carbon/database/accounting-cutover";
import {
  getActivationReadiness,
  getCutoverInventoryPlan,
  getLegacyDocumentCounts,
  type LegacyDocumentFamily
} from "@carbon/database/accounting-cutover-reads";
import { ValidatedForm, validationError, validator } from "@carbon/form";
import { Alert, AlertDescription, AlertTitle } from "@carbon/react";
import { getTestId } from "@carbon/testing";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Fragment, useState } from "react";
import { LuTriangleAlert } from "react-icons/lu";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  Boolean as BooleanField,
  Hidden,
  Input,
  Submit
} from "~/components/Form";
import Money from "~/components/Money";
import { SetupBody, SetupSection } from "~/components/Setup";
import {
  useDateFormatter,
  usePermissions,
  useUser,
  useBaseCurrency
} from "~/hooks";
import {
  accountingActivationGate,
  activateAccountingValidator
} from "~/modules/accounting/accounting.models";
import {
  getActivationCutover,
  getActivationOpeningValidation,
  signCutoverConfirmationToken,
  summarizeBankOpening
} from "~/modules/accounting/accounting.service";
import {
  ActivationFooter,
  activationStepPath
} from "~/modules/accounting/ui/Activation";
import { serviceContext } from "~/modules/service-context.server";
import { getDatabaseClient } from "~/services/database.server";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Enable`,
  to: path.to.accountingActivationStep("enable")
};

/** Opening items that are documents, not the inventory and asset totals. */
const AGGREGATE_ITEM_TYPES = new Set([
  "Inventory",
  "Fixed Asset Cost",
  "Accumulated Depreciation"
]);

/** A family of documents posted before Carbon kept journals. */
const LEGACY_FAMILY_LABELS: Record<LegacyDocumentFamily, MessageDescriptor> = {
  salesInvoices: msg`Sales invoices`,
  purchaseInvoices: msg`Purchase invoices`,
  memos: msg`Credit and debit memos`,
  charges: msg`Charges`,
  reimbursements: msg`Reimbursements`,
  payments: msg`Payments`,
  purchaseReceipts: msg`Purchase receipts`,
  salesReturnReceipts: msg`Sales return receipts`,
  salesShipments: msg`Sales shipments`,
  returnShipments: msg`Return shipments`,
  inventoryAdjustments: msg`Inventory adjustments and scrap`,
  inventoryCounts: msg`Inventory counts`,
  nonConformances: msg`Non-conformance and inspection scrap`,
  maintenanceConsumptions: msg`Maintenance parts`,
  jobConsumptions: msg`Job material issues`,
  jobOutputs: msg`Job completions`,
  depreciationRuns: msg`Depreciation runs`,
  assetDisposals: msg`Asset scrap disposals`,
  revenueRecognitionRuns: msg`Revenue recognition runs`
};

// Both summary lists share one fixed label column, so their values line up.
const SUMMARY_LIST_CLASS =
  "grid w-full max-w-xl grid-cols-[18rem_1fr] gap-x-8 gap-y-3 text-sm";

const expectedInventoryByAccountRecordSchema = z.record(
  z.string(),
  z.number().finite().min(0)
);

const enableAccountingFormValidator = activateAccountingValidator.extend({
  confirmationToken: zfd.text(z.string().min(1)),
  preservePreCutoverLayers: zfd.checkbox().optional(),
  expectedInventoryTotal: zfd.numeric(z.number().finite().min(0).optional()),
  expectedInventoryByAccount: z.string().optional()
});

export async function loader({ request }: LoaderFunctionArgs) {
  const auth = await authorize(request, accountingActivationGate("View"));
  const { client, companyId } = auth;
  const { cutoverDate } = await getActivationCutover(
    client,
    companyId,
    request
  );
  const db = getDatabaseClient();
  const [readiness, openingValidation, legacyCounts, inventoryPlan] =
    await Promise.all([
      getActivationReadiness(db, { companyId, cutoverDate }),
      getActivationOpeningValidation(db, { companyId, cutoverDate }),
      getLegacyDocumentCounts(db, { companyId, cutoverDate }),
      getCutoverInventoryPlan(db, {
        companyId,
        cutoverDate,
        preservePreCutoverLayers: true,
        includeResetPreview: true
      })
    ]);
  const { clearing } = openingValidation;
  const hasLayeredInventory = inventoryPlan.valuation.items.some(
    (item) =>
      (item.costingMethod === "FIFO" || item.costingMethod === "LIFO") &&
      item.quantity > 0
  );
  const expectedInventoryByAccount = Object.fromEntries(
    inventoryPlan.valuation.accounts.map((account) => [
      account.accountId,
      account.value
    ])
  );
  const ctx = serviceContext(auth);
  const bankOpening = summarizeBankOpening(ctx, openingValidation.bankOpening);
  const confirmationFor = (plan: typeof inventoryPlan.plan) =>
    signCutoverConfirmationToken(ctx, {
      cutoverDate,
      readinessPassed: readiness.passed,
      openingValidation,
      inventoryPlan: plan
    });
  return {
    cutoverDate,
    preserveToken: confirmationFor(inventoryPlan.plan),
    resetToken: inventoryPlan.resetPreview
      ? confirmationFor(inventoryPlan.resetPreview)
      : null,
    readinessPassed: readiness.passed,
    openItemCount: clearing.items.filter(
      (item) => !AGGREGATE_ITEM_TYPES.has(item.openItemType)
    ).length,
    migrationClearingTotal: clearing.total,
    reconciliationBlockerCount: clearing.reconciliationBlockers.length,
    controlBlockers: clearing.controlBlockers.map((blocker) => ({
      ...blocker,
      accountLabel:
        clearing.controlAccountLabels.get(blocker.accountId) ??
        blocker.accountId
    })),
    unreviewedCarbonBridge: clearing.unreviewedCarbonBridge,
    staleCarbonBridge: clearing.staleCarbonBridge,
    historicalGl: {
      hasHistoricalGl: clearing.historicalGl.hasHistoricalGl,
      balanced: openingValidation.historicalJournalExceptions === 0,
      journalCount: clearing.historicalGl.journalCount,
      periodCount: clearing.historicalGl.periodCount
    },
    bankOpeningStagedItemCount: bankOpening.stagedItemCount,
    bankOpeningPassed: bankOpening.passed,
    bankOpeningBlockers: bankOpening.blockers,
    inventory: {
      total: inventoryPlan.valuation.total,
      expectedByAccountJson: JSON.stringify(expectedInventoryByAccount),
      hasLayeredInventory,
      hasImportedOpeningLayers: inventoryPlan.hasImportedOpeningLayers,
      preservedLayerCount: inventoryPlan.plan.summary.preservedLayerCount,
      preservationIssues: inventoryPlan.plan.issues
    },
    // In the order the enable journals them.
    legacyDocuments: (
      Object.entries(legacyCounts) as [LegacyDocumentFamily, number][]
    )
      .filter(([, count]) => count > 0)
      .map(([family, count]) => ({ family, count }))
  };
}

/** Runs the one-way enable through the `activate-accounting` server function. */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(enableAccountingFormValidator).request(args);
  if ("invalid" in input) return input.invalid;
  let expectedInventoryByAccount: Record<string, number> | undefined;
  if (input.data.expectedInventoryByAccount) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(input.data.expectedInventoryByAccount);
    } catch {
      return validationError({
        fieldErrors: {
          expectedInventoryByAccount: "Invalid expected inventory breakdown"
        }
      });
    }
    const parsedRecord =
      expectedInventoryByAccountRecordSchema.safeParse(parsedJson);
    if (!parsedRecord.success) {
      return validationError({
        fieldErrors: {
          expectedInventoryByAccount: "Invalid expected inventory breakdown"
        }
      });
    }
    expectedInventoryByAccount = parsedRecord.data;
  }
  const { api } = await authorize(args.request);
  const result = await api.accounting.enableAccountingCutover({
    cutoverDate: input.data.cutoverDate,
    confirmation: input.data.confirmation,
    confirmationToken: input.data.confirmationToken,
    preservePreCutoverLayers: Boolean(input.data.preservePreCutoverLayers),
    expectedInventoryTotal: input.data.expectedInventoryTotal,
    expectedInventoryByAccount
  });
  const { pathname, search } = new URL(args.request.url);
  return respond(args.request, result).redirect(path.to.accountingPeriods, {
    message: "Accounting is enabled",
    onError: `${pathname}${search}`
  });
}

/** Step 5: what the enable will do, and the one-way confirmation. */
export default function AccountingActivationEnableRoute() {
  const { t, i18n } = useLingui();
  const {
    cutoverDate,
    preserveToken,
    resetToken,
    readinessPassed,
    openItemCount,
    migrationClearingTotal,
    reconciliationBlockerCount,
    controlBlockers,
    unreviewedCarbonBridge,
    staleCarbonBridge,
    historicalGl,
    bankOpeningStagedItemCount,
    bankOpeningPassed,
    bankOpeningBlockers,
    inventory,
    legacyDocuments
  } = useLoaderData<typeof loader>();
  const { company } = useUser();
  const permissions = usePermissions();
  const baseCurrency = useBaseCurrency();
  const { formatDate } = useDateFormatter();
  const [preserveSelection, setPreserveSelection] = useState<boolean | null>(
    null
  );

  const defaultPreservePreCutoverLayers = inventory.hasImportedOpeningLayers;
  const preservePreCutoverLayers = inventory.hasImportedOpeningLayers
    ? true
    : (preserveSelection ?? defaultPreservePreCutoverLayers);
  const activePreservationBlockers = preservePreCutoverLayers
    ? inventory.preservationIssues
    : [];

  const isClearingZero = isMigrationClearingZero(migrationClearingTotal);
  const confirmationToken = preservePreCutoverLayers
    ? preserveToken
    : resetToken;
  const canEnable =
    confirmationToken !== null &&
    permissions.has(accountingActivationGate("Edit"));

  return (
    <>
      <SetupBody>
        <SetupSection title={<Trans>Summary</Trans>}>
          <dl className={SUMMARY_LIST_CLASS}>
            <dt className="text-muted-foreground">
              <Trans>Cutover date</Trans>
            </dt>
            <dd>{formatDate(cutoverDate)}</dd>
            <dt className="text-muted-foreground">
              <Trans>Opening balances as of</Trans>
            </dt>
            <dd>{formatDate(dayBeforeCutover(cutoverDate))}</dd>
            <dt className="text-muted-foreground">
              <Trans>Open items</Trans>
            </dt>
            <dd className="tabular-nums">{openItemCount}</dd>
            {historicalGl.hasHistoricalGl && (
              <>
                <dt className="text-muted-foreground">
                  <Trans>Historical periods ready</Trans>
                </dt>
                <dd className="tabular-nums">
                  {historicalGl.periodCount} ({historicalGl.journalCount}{" "}
                  <Trans>journals</Trans>)
                </dd>
              </>
            )}
            {(inventory.total > 0 || inventory.hasLayeredInventory) && (
              <>
                <dt className="text-muted-foreground">
                  <Trans>Opening inventory value</Trans>
                </dt>
                <dd className="tabular-nums">
                  <Money value={inventory.total} currency={baseCurrency} />
                </dd>
              </>
            )}
            {(inventory.hasLayeredInventory ||
              inventory.preservedLayerCount > 0) && (
              <>
                <dt className="text-muted-foreground">
                  <Trans>Preserved opening cost layers</Trans>
                </dt>
                <dd className="tabular-nums">
                  {preservePreCutoverLayers ? (
                    inventory.preservedLayerCount
                  ) : (
                    <Trans>Reset to blended unit cost</Trans>
                  )}
                </dd>
              </>
            )}
            {bankOpeningStagedItemCount > 0 && (
              <>
                <dt className="text-muted-foreground">
                  <Trans>Staged uncleared bank items</Trans>
                </dt>
                <dd className="tabular-nums">{bankOpeningStagedItemCount}</dd>
              </>
            )}
            <dt className="text-muted-foreground">
              <Trans>Migration Clearing</Trans>
            </dt>
            <dd
              className={
                isClearingZero
                  ? "tabular-nums"
                  : "tabular-nums text-destructive"
              }
            >
              <Money value={migrationClearingTotal} currency={baseCurrency} />
            </dd>
          </dl>
          {!readinessPassed && (
            <p className="text-sm text-destructive">
              <Trans>
                A readiness check fails.{" "}
                <Link
                  to={activationStepPath("readiness", cutoverDate)}
                  className="underline"
                >
                  Go to Readiness
                </Link>
              </Trans>
            </p>
          )}
          {reconciliationBlockerCount > 0 && (
            <Alert variant="destructive" className="max-w-xl">
              <LuTriangleAlert className="h-4 w-4" />
              <AlertTitle>
                <Trans>
                  Control accounts must reconcile with the trial balance
                </Trans>
              </AlertTitle>
              <AlertDescription className="flex flex-col gap-2">
                {unreviewedCarbonBridge && (
                  <p>
                    <Trans>
                      Adopting Carbon totals over a saved trial balance requires
                      a reviewed bridge or reconciling the original source
                      balances.
                    </Trans>
                  </p>
                )}
                {staleCarbonBridge && (
                  <p>
                    <Trans>
                      The reviewed trial balance bridge is stale because opening
                      balances changed.
                    </Trans>
                  </p>
                )}
                <ul className="list-disc pl-4">
                  {controlBlockers.map((blocker) => (
                    <li key={blocker.accountId}>
                      {blocker.status === "missing-assertion" ? (
                        <Trans>
                          {blocker.accountLabel}: missing trial balance
                          assertion, Carbon{" "}
                          <Money
                            value={blocker.carbon}
                            currency={baseCurrency}
                          />
                          , difference{" "}
                          <Money
                            value={blocker.settlementDifference}
                            currency={baseCurrency}
                          />
                        </Trans>
                      ) : (
                        <Trans>
                          {blocker.accountLabel}: asserted{" "}
                          <Money
                            value={blocker.trialBalance}
                            currency={baseCurrency}
                          />
                          , Carbon{" "}
                          <Money
                            value={blocker.carbon}
                            currency={baseCurrency}
                          />
                          , difference{" "}
                          <Money
                            value={blocker.settlementDifference}
                            currency={baseCurrency}
                          />
                        </Trans>
                      )}
                    </li>
                  ))}
                </ul>
                <p>
                  <Link
                    to={activationStepPath("trial-balance", cutoverDate)}
                    className="underline"
                  >
                    <Trans>Go to Trial Balance</Trans>
                  </Link>
                </p>
              </AlertDescription>
            </Alert>
          )}
          {!historicalGl.balanced && (
            <p className="text-sm text-destructive">
              <Trans>
                Check the imported journals. Each journal and each month must
                balance before you enable accounting.
              </Trans>
            </p>
          )}
          {!bankOpeningPassed && (
            <Alert variant="destructive" className="max-w-xl">
              <LuTriangleAlert className="h-4 w-4" />
              <AlertTitle>
                <Trans>Bank registers must reconcile before enabling</Trans>
              </AlertTitle>
              <AlertDescription className="flex flex-col gap-2">
                {bankOpeningBlockers.length > 0 && (
                  <ul className="list-disc pl-4">
                    {bankOpeningBlockers.map((blocker) => (
                      <li key={blocker.bankAccountId}>{blocker.reason}</li>
                    ))}
                  </ul>
                )}
                <p>
                  <Link
                    to={activationStepPath("trial-balance", cutoverDate)}
                    className="underline"
                  >
                    <Trans>Go to Trial Balance</Trans>
                  </Link>
                </p>
              </AlertDescription>
            </Alert>
          )}
          {!isClearingZero && (
            <p className="text-sm text-destructive">
              <Trans>
                Migration Clearing must total zero.{" "}
                <Link
                  to={activationStepPath("trial-balance", cutoverDate)}
                  className="underline"
                >
                  Go to Trial Balance
                </Link>
              </Trans>
            </p>
          )}
        </SetupSection>

        {legacyDocuments.length > 0 && (
          <SetupSection
            title={<Trans>Documents Posted Before Carbon Kept Journals</Trans>}
            description={
              <Trans>
                Carbon writes their journals when you enable accounting, with
                today's accounts and costs.
              </Trans>
            }
          >
            <dl className={SUMMARY_LIST_CLASS}>
              {legacyDocuments.map(({ family, count }) => (
                <Fragment key={family}>
                  <dt className="text-muted-foreground">
                    {i18n._(LEGACY_FAMILY_LABELS[family])}
                  </dt>
                  <dd className="tabular-nums">{count}</dd>
                </Fragment>
              ))}
            </dl>
          </SetupSection>
        )}

        <SetupSection title={<Trans>Enable Accounting</Trans>}>
          <Alert variant="destructive" className="max-w-xl">
            <LuTriangleAlert className="h-4 w-4" />
            <AlertTitle>
              <Trans>This cannot be undone.</Trans>
            </AlertTitle>
            <AlertDescription>
              <Trans>
                Carbon posts the opening journal, posts every journal dated on
                or after the cutover date, and closes the periods before it.
              </Trans>
            </AlertDescription>
          </Alert>
          {activePreservationBlockers.length > 0 && (
            <Alert variant="destructive" className="max-w-xl">
              <LuTriangleAlert className="h-4 w-4" />
              <AlertTitle>
                <Trans>
                  Inventory cost layers cannot be preserved as configured
                </Trans>
              </AlertTitle>
              <AlertDescription className="flex flex-col gap-2">
                <ul className="list-disc pl-4">
                  {activePreservationBlockers.map((issue) => (
                    <li
                      key={`${issue.code}:${issue.itemId ?? issue.accountId ?? ""}:${issue.message}`}
                    >
                      {issue.message}
                    </li>
                  ))}
                </ul>
                <p>
                  <Link
                    to={activationStepPath("inventory", cutoverDate)}
                    className="underline"
                  >
                    <Trans>Go to Inventory</Trans>
                  </Link>
                </p>
              </AlertDescription>
            </Alert>
          )}
          <ValidatedForm
            data-testid={getTestId("form", "accounting.activation")}
            validator={enableAccountingFormValidator}
            method="post"
            action={activationStepPath("enable", cutoverDate)}
            defaultValues={{
              cutoverDate,
              confirmation: "",
              preservePreCutoverLayers: defaultPreservePreCutoverLayers,
              expectedInventoryTotal: inventory.total,
              expectedInventoryByAccount: inventory.expectedByAccountJson
            }}
            className="flex w-full max-w-xl flex-col gap-4"
          >
            <Hidden name="cutoverDate" />
            <Hidden name="confirmationToken" value={confirmationToken ?? ""} />
            <Hidden name="expectedInventoryTotal" />
            <Hidden name="expectedInventoryByAccount" />
            {inventory.hasImportedOpeningLayers && (
              <Hidden name="preservePreCutoverLayers" value="on" />
            )}
            {inventory.hasLayeredInventory &&
              (inventory.hasImportedOpeningLayers ? (
                <BooleanField
                  name="preservePreCutoverLayersDisplay"
                  label={t`Preserve pre-cutover FIFO, LIFO, and serial cost layers`}
                  description={t`Required for imported historical opening cost layers so post-cutover COGS relieves exact historical tiers.`}
                  value={true}
                  isDisabled
                  bordered
                />
              ) : (
                <BooleanField
                  name="preservePreCutoverLayers"
                  label={t`Preserve pre-cutover FIFO, LIFO, and serial cost layers`}
                  description={t`Keep individual historical cost tiers, serial unit costs, project stripes, and attached adjustments intact across cutover instead of resetting to one blended unit cost.`}
                  bordered
                  onChange={setPreserveSelection}
                />
              ))}
            <Input
              name="confirmation"
              label={t`Type ${company.name} to confirm`}
              autoComplete="off"
            />
            <div>
              <Submit isDisabled={!canEnable}>
                <Trans>Enable accounting</Trans>
              </Submit>
            </div>
          </ValidatedForm>
        </SetupSection>
      </SetupBody>
      <ActivationFooter step="enable" cutoverDate={cutoverDate} />
    </>
  );
}
