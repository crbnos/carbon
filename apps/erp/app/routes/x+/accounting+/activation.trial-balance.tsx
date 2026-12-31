// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import type { Database } from "@carbon/database";
import {
  isIgnorableOpenItem,
  isMigrationClearingZero,
  type OpenItem
} from "@carbon/database/accounting-cutover";
import {
  applyCarbonToOpeningTrialBalance,
  dayBeforeCutover,
  saveOpeningTrialBalance,
  setCutoverInvoiceIgnored
} from "@carbon/database/accounting-cutover-reads";
import { fetchAll } from "@carbon/database/fetch-all";
import { debitSigned } from "@carbon/database/ledger";
import { getIntegrationIdsByRole, getIntegrationsByRole } from "@carbon/ee";
import {
  isTrialBalanceProvider,
  isTrialBalancePullError,
  type ProviderID,
  pullTrialBalanceFromProvider
} from "@carbon/ee/accounting";
import { validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import { Alert, AlertDescription, AlertTitle } from "@carbon/react";
import { getErrorMessage } from "@carbon/utils/errors";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { SupabaseClient } from "@supabase/supabase-js";
import { LuTriangleAlert } from "react-icons/lu";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData } from "react-router";
import { SetupBody, SetupSection } from "~/components/Setup";
import {
  accountingActivationGate,
  cutoverIgnoredInvoiceValidator,
  cutoverStepValidator,
  openingTrialBalanceImportValidator,
  openingTrialBalanceValidator
} from "~/modules/accounting/accounting.models";
import {
  getActivationCutover,
  getActivationOpeningValidation,
  summarizeBankOpening
} from "~/modules/accounting/accounting.service";
import {
  mapTrialBalanceAccounts,
  parseTrialBalanceCsv
} from "~/modules/accounting/accounting.utils";
import {
  ActivationFooter,
  ApplyCarbonButton,
  type MigrationClearingItem,
  MigrationClearingTable,
  TrialBalanceEditor,
  type TrialBalanceImportResult,
  type TrialBalancePullResult
} from "~/modules/accounting/ui/Activation";
import { serviceContext } from "~/modules/service-context.server";
import { getDatabaseClient } from "~/services/database.server";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

const logger = getLogger("erp", "accounting", "activation", "trial-balance");

/**
 * The company's active accounting integration, when it can provide a trial
 * balance. One accounting integration is active at a time.
 */
async function getTrialBalanceProvider(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<{ id: ProviderID; name: string } | null> {
  const integrations = await client
    .from("companyIntegration")
    .select("id")
    .eq("companyId", companyId)
    .eq("active", true)
    .in("id", getIntegrationIdsByRole("accounting"));
  if (integrations.error) {
    logger.error("Failed to read the accounting integration", {
      companyId,
      error: integrations.error
    });
    return null;
  }
  const id = integrations.data
    ?.map((row) => row.id)
    .find(isTrialBalanceProvider);
  if (!id) return null;
  const config = getIntegrationsByRole("accounting").find(
    (integration) => integration.id === id
  );
  return { id, name: config?.name ?? id };
}

export const handle: Handle = {
  breadcrumb: msg`Trial Balance`,
  to: path.to.accountingActivationStep("trial-balance")
};

export async function loader({ request }: LoaderFunctionArgs) {
  const auth = await authorize(request, accountingActivationGate("View"));
  const { client, companyId } = auth;
  const { cutoverDate } = await getActivationCutover(
    client,
    companyId,
    request
  );
  const [openingValidation, provider] = await Promise.all([
    getActivationOpeningValidation(getDatabaseClient(), {
      companyId,
      cutoverDate
    }),
    getTrialBalanceProvider(client, companyId)
  ]);
  const { clearing } = openingValidation;
  const bankOpening = summarizeBankOpening(
    serviceContext(auth),
    openingValidation.bankOpening
  );
  return {
    cutoverDate,
    provider,
    trialBalance: clearing.trialBalance,
    controlAccountIds: [...clearing.controlAccountIds],
    clearing: {
      rows: clearing.rows,
      total: clearing.total,
      controlBlockers: clearing.controlBlockers,
      unreviewedCarbonBridge: clearing.unreviewedCarbonBridge,
      staleCarbonBridge: clearing.staleCarbonBridge,
      items: clearing.items.map((item) =>
        toClearingItem(item, clearing.settledFromCutoverIds)
      ),
      ignoredItems: clearing.ignoredItems.map((item) =>
        toClearingItem(item, clearing.settledFromCutoverIds)
      )
    },
    bankOpeningPassed: bankOpening.passed,
    bankOpeningBlockers: bankOpening.blockers
  };
}

/** What Migration Clearing shows of an open item. */
function toClearingItem(
  item: OpenItem,
  settledFromCutoverIds: ReadonlySet<string>
): MigrationClearingItem {
  return {
    key: [
      item.openItemType,
      item.accountId,
      item.documentType,
      item.documentId,
      item.documentLineReference
    ].join("|"),
    accountId: item.accountId,
    openItemType: item.openItemType,
    documentType: item.documentType,
    documentId: item.documentId,
    label: item.reference ?? item.description,
    partyName: item.partyName ?? null,
    amount: debitSigned(item.accountClass, item.amount),
    ignorable: isIgnorableOpenItem(item, settledFromCutoverIds)
  };
}

/**
 * `save-tb` saves the editor's lines; `import-tb` replaces them with a CSV;
 * `pull-tb` replaces them with the connected accounting provider's;
 * `ignore-invoice` ignores an invoice on Migration Clearing or restores it;
 * `apply-carbon` sets the control accounts to Carbon's opening totals.
 */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, companyGroupId, userId } = await authorize(
    request,
    accountingActivationGate("Edit")
  );

  const formData = await request.formData();
  const intent = formData.get("intent");
  const { pathname, search } = new URL(request.url);
  const backToStep = `${pathname}${search}`;
  const db = getDatabaseClient();

  if (intent === "save-tb") {
    const validation = await validator(openingTrialBalanceValidator).validate(
      formData
    );
    if (validation.error) {
      return data(
        {},
        await flash(
          request,
          error(
            validation.error,
            Object.values(validation.error.fieldErrors)[0] ??
              "Invalid trial balance"
          )
        )
      );
    }
    try {
      await saveOpeningTrialBalance(db, {
        companyId,
        userId,
        cutoverDate: validation.data.cutoverDate,
        lines: validation.data.lines
      });
    } catch (err) {
      return data(
        {},
        await flash(request, error(err, "Failed to save the trial balance"))
      );
    }
    throw redirect(
      backToStep,
      await flash(request, success("Trial balance saved"))
    );
  }

  if (intent === "pull-tb") {
    const validation = await validator(cutoverStepValidator).validate(formData);
    if (validation.error) {
      return data<TrialBalancePullResult>(
        {},
        await flash(request, error(validation.error, "Invalid cutover date"))
      );
    }
    const provider = await getTrialBalanceProvider(client, companyId);
    if (!provider) {
      return data<TrialBalancePullResult>(
        {},
        await flash(
          request,
          error(null, "No connected accounting integration has a trial balance")
        )
      );
    }
    const { cutoverDate } = validation.data;
    try {
      const pulled = await pullTrialBalanceFromProvider(client, db, {
        companyId,
        providerId: provider.id,
        asOfDate: dayBeforeCutover(cutoverDate)
      });
      await saveOpeningTrialBalance(db, {
        companyId,
        userId,
        cutoverDate,
        lines: pulled.lines
      });
      const unplaced = [
        ...pulled.unmapped.map((row) => ({ ...row, ambiguous: false })),
        ...pulled.ambiguous.map((row) => ({ ...row, ambiguous: true }))
      ].map(({ code, name, amount, ambiguous }) => ({
        code,
        name,
        amount,
        ambiguous
      }));
      if (unplaced.length > 0) {
        // Saved, but some of the provider's balances have no Carbon account
        // yet: stay on the page so the editor can list them.
        return data<TrialBalancePullResult>(
          { unplaced },
          await flash(
            request,
            success(`Trial balance pulled from ${provider.name}`)
          )
        );
      }
    } catch (err) {
      return data<TrialBalancePullResult>(
        {},
        await flash(
          request,
          error(
            err,
            isTrialBalancePullError(err)
              ? err.message
              : getErrorMessage(err, "Failed to pull the trial balance"),
            { provider: provider.id }
          )
        )
      );
    }
    throw redirect(
      backToStep,
      await flash(
        request,
        success(`Trial balance pulled from ${provider.name}`)
      )
    );
  }

  if (intent === "ignore-invoice") {
    const validation = await validator(cutoverIgnoredInvoiceValidator).validate(
      formData
    );
    if (validation.error) {
      return data(
        {},
        await flash(request, error(validation.error, "Invalid invoice"))
      );
    }
    try {
      await setCutoverInvoiceIgnored(db, {
        companyId,
        userId,
        invoiceId: validation.data.invoiceId,
        ignored: validation.data.ignored
      });
    } catch (err) {
      return data(
        {},
        await flash(
          request,
          error(err, "Failed to ignore the invoice", {
            invoiceId: validation.data.invoiceId
          })
        )
      );
    }
    throw redirect(
      backToStep,
      await flash(
        request,
        success(
          validation.data.ignored ? "Invoice ignored" : "Invoice restored"
        )
      )
    );
  }

  if (intent === "apply-carbon") {
    const validation = await validator(cutoverStepValidator).validate(formData);
    if (validation.error) {
      return data(
        {},
        await flash(request, error(validation.error, "Invalid cutover date"))
      );
    }
    try {
      const reviewedBridge = formData.get("reviewedBridge") === "true";
      const rawBridgeNote = formData.get("bridgeNote");
      const bridgeNote =
        typeof rawBridgeNote === "string" && rawBridgeNote.trim().length > 0
          ? rawBridgeNote.trim()
          : null;
      await applyCarbonToOpeningTrialBalance(db, {
        companyId,
        userId,
        cutoverDate: validation.data.cutoverDate,
        ...(reviewedBridge ? { reviewedBridge, bridgeNote } : {})
      });
    } catch (err) {
      return data(
        {},
        await flash(request, error(err, "Failed to update the trial balance"))
      );
    }
    throw redirect(
      backToStep,
      await flash(request, success("Trial balance updated"))
    );
  }

  if (intent === "import-tb") {
    const validation = await validator(
      openingTrialBalanceImportValidator
    ).validate(formData);
    if (validation.error) {
      return data<TrialBalanceImportResult>(
        { errors: [{ code: "empty-file" }] },
        await flash(request, error(validation.error, "Invalid CSV"))
      );
    }

    const parsed = parseTrialBalanceCsv(validation.data.csv);
    if (parsed.errors) {
      return data<TrialBalanceImportResult>(
        { errors: parsed.errors },
        await flash(request, error(null, "The CSV was not imported"))
      );
    }

    // An exact IN filter would hide case collisions and unmatched spellings.
    const accounts = await fetchAll<{ id: string; number: string | null }>(() =>
      client
        .from("account")
        .select("id, number")
        .eq("companyGroupId", companyGroupId)
        .eq("isGroup", false)
        .eq("active", true)
        .order("id")
    );
    if (accounts.error) {
      return data<TrialBalanceImportResult>(
        {},
        await flash(
          request,
          error(accounts.error, "Failed to read the chart of accounts")
        )
      );
    }
    const mapped = mapTrialBalanceAccounts(
      parsed.rows,
      new Map(
        (accounts.data ?? []).flatMap((account) =>
          account.number ? [[account.number, account.id] as const] : []
        )
      )
    );
    if (mapped.errors) {
      return data<TrialBalanceImportResult>(
        { errors: mapped.errors },
        await flash(request, error(null, "The CSV was not imported"))
      );
    }

    try {
      await saveOpeningTrialBalance(db, {
        companyId,
        userId,
        cutoverDate: validation.data.cutoverDate,
        lines: mapped.lines
      });
    } catch (err) {
      return data<TrialBalanceImportResult>(
        {},
        await flash(request, error(err, "Failed to save the trial balance"))
      );
    }
    throw redirect(
      backToStep,
      await flash(request, success("Trial balance imported"))
    );
  }

  return data(
    {},
    await flash(request, error(null, "Unknown trial balance action"))
  );
}

/** Step 4: the prior system's trial balance, and Migration Clearing. */
export default function AccountingActivationTrialBalanceRoute() {
  const {
    cutoverDate,
    provider,
    trialBalance,
    controlAccountIds,
    clearing,
    bankOpeningPassed,
    bankOpeningBlockers
  } = useLoaderData<typeof loader>();

  return (
    <>
      <SetupBody>
        <SetupSection
          title={<Trans>Trial Balance</Trans>}
          description={
            <Trans>
              Enter the prior system's trial balance as of the day before the
              cutover, for every account.
            </Trans>
          }
        >
          <TrialBalanceEditor
            // A new saved trial balance (a save, import, pull or apply)
            // drops what was typed over the old one.
            key={trialBalanceKey(trialBalance)}
            cutoverDate={cutoverDate}
            providerName={provider?.name ?? null}
            lines={trialBalance}
            controlAccountIds={controlAccountIds}
          />
        </SetupSection>
        <SetupSection
          title={<Trans>Migration Clearing</Trans>}
          description={
            <Trans>
              On a control account, Carbon opens the balance from its own open
              items, inventory and fixed assets. Each control account must agree
              independently: every difference stays on Migration Clearing, which
              must total zero. Open an account to see its items, and ignore an
              invoice the prior system already settled. Apply to Trial Balance
              sets each control account to Carbon's total while preserving your
              original source trial balance assertion.
            </Trans>
          }
          actions={
            <ApplyCarbonButton
              cutoverDate={cutoverDate}
              hasDifference={
                !isMigrationClearingZero(clearing.total) ||
                clearing.controlBlockers.length > 0
              }
            />
          }
        >
          {!bankOpeningPassed && (
            <Alert variant="destructive">
              <LuTriangleAlert className="h-4 w-4" />
              <AlertTitle>
                <Trans>
                  Bank registers must reconcile with the trial balance
                </Trans>
              </AlertTitle>
              {bankOpeningBlockers.length > 0 && (
                <AlertDescription>
                  <ul className="list-disc pl-4">
                    {bankOpeningBlockers.map((blocker) => (
                      <li key={blocker.bankAccountId}>{blocker.reason}</li>
                    ))}
                  </ul>
                </AlertDescription>
              )}
            </Alert>
          )}
          <MigrationClearingTable
            cutoverDate={cutoverDate}
            rows={clearing.rows}
            total={clearing.total}
            items={clearing.items}
            ignoredItems={clearing.ignoredItems}
            blockers={clearing.controlBlockers}
            unreviewedCarbonBridge={clearing.unreviewedCarbonBridge}
            staleCarbonBridge={clearing.staleCarbonBridge}
          />
        </SetupSection>
      </SetupBody>
      <ActivationFooter step="trial-balance" cutoverDate={cutoverDate} />
    </>
  );
}

/** Identifies a saved trial balance, so the editor remounts when it changes. */
function trialBalanceKey(
  lines: { accountId: string; debit: number; credit: number }[]
) {
  return lines
    .map((line) => `${line.accountId}:${line.debit}:${line.credit}`)
    .sort()
    .join("|");
}
