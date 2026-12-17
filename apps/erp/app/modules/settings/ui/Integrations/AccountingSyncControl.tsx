// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { SyncSwitchBlocker } from "@carbon/ee/accounting";
import { useAction } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Switch,
  toast,
  useDisclosure
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { LuTriangleAlert } from "react-icons/lu";
import { useSearchParams } from "react-router";
import { Confirm } from "~/components/Modals";
import { usePermissions } from "~/hooks";

type AccountingSyncControlProps = {
  enabled: boolean;
  /** Required accounts with no provider account yet; sync stays off while > 0. */
  unmappedRequiredCount: number;
  /** Used tax codes with no provider rate yet (Xero, QuickBooks Online); sync stays off while > 0. */
  unmappedTaxCodeCount?: number;
  /** Connection problems that keep sync off (`syncSwitchBlockers`). */
  blockers?: SyncSwitchBlocker[];
  /** The connected ledger company counts stock itself (QuickBooks Online). */
  tracksInventory?: boolean;
};

/**
 * The on/off switch for an accounting integration's sync, shown in the
 * integration drawer header. A new connection starts off so accounts can be
 * mapped first; the switch only turns on once every required account and every
 * used tax code is mapped (the action enforces the same rule).
 */
export function AccountingSyncControl({
  enabled,
  unmappedRequiredCount,
  unmappedTaxCodeCount = 0,
  blockers = [],
  tracksInventory = false
}: AccountingSyncControlProps) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const startFresh = useDisclosure();
  const organizationChange = blockers.find(
    (blocker) => blocker.code === "ORGANIZATION_CHANGED"
  );
  const currencyMismatch = blockers.find(
    (blocker) => blocker.code === "HOME_CURRENCY_MISMATCH"
  );
  const fetcher = useAction({
    onSuccess: ({ data }) => {
      if (!data) return;
      toast.success(data.syncEnabled ? t`Turned on sync` : t`Turned off sync`);
    }
  });
  const [, setSearchParams] = useSearchParams();

  const isSubmitting = fetcher.state !== "idle";
  const checked = fetcher.formData
    ? fetcher.formData.get("syncEnabled") === "true"
    : enabled;
  const isBlocked =
    !checked &&
    (unmappedRequiredCount > 0 ||
      unmappedTaxCodeCount > 0 ||
      blockers.length > 0);

  const openTab = (tab: string) =>
    setSearchParams(
      (params) => {
        params.set("tab", tab);
        return params;
      },
      { replace: true }
    );

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <div className="flex items-start justify-between gap-4 rounded-md border border-border bg-muted/40 px-3 py-2 max-md:border-0 max-md:p-0 max-md:rounded-none max-md:bg-transparent">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">
              <Trans>Sync</Trans>
            </span>
            {checked ? (
              <Badge variant="green">
                <Trans>On</Trans>
              </Badge>
            ) : (
              <Badge variant="secondary">
                <Trans>Off</Trans>
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {checked ? (
              <Trans>
                Records and posted journals are being sent to and received from
                this provider.
              </Trans>
            ) : isBlocked ? (
              <>
                <Trans>Nothing is synced until you turn sync on.</Trans>
                {organizationChange && (
                  <>
                    {" "}
                    <Trans>
                      Connected to another company than the one Carbon's links
                      belong to.
                    </Trans>
                  </>
                )}
                {currencyMismatch?.code === "HOME_CURRENCY_MISMATCH" && (
                  <CurrencyMismatchText
                    ledgerCurrency={currencyMismatch.ledgerCurrency}
                    companyCurrency={currencyMismatch.companyCurrency}
                  />
                )}
                {unmappedRequiredCount > 0 && (
                  <>
                    {" "}
                    <Plural
                      value={unmappedRequiredCount}
                      one="Map the # remaining required account first."
                      other="Map the # remaining required accounts first."
                    />
                  </>
                )}
                {unmappedTaxCodeCount > 0 && (
                  <>
                    {" "}
                    <Plural
                      value={unmappedTaxCodeCount}
                      one="Map the # remaining tax code first."
                      other="Map the # remaining tax codes first."
                    />
                  </>
                )}
              </>
            ) : (
              <Trans>
                Nothing is synced until you turn sync on. Every required account
                is mapped.
              </Trans>
            )}
          </p>
          {isBlocked && organizationChange && (
            <Button
              variant="link"
              size="sm"
              className="self-start px-0"
              isDisabled={!permissions.has({ "settings.integrations": "Edit" })}
              onClick={startFresh.onOpen}
            >
              <Trans>Start fresh with this company</Trans>
            </Button>
          )}
          {isBlocked && unmappedRequiredCount > 0 && !organizationChange && (
            <Button
              variant="link"
              size="sm"
              className="self-start px-0"
              onClick={() => openTab("account-mapping")}
            >
              <Trans>Open Account Mapping</Trans>
            </Button>
          )}
          {isBlocked && unmappedTaxCodeCount > 0 && !organizationChange && (
            <Button
              variant="link"
              size="sm"
              className="self-start px-0"
              onClick={() => openTab("tax-rates")}
            >
              <Trans>Open Tax Rates</Trans>
            </Button>
          )}
        </div>
        <Switch
          checked={checked}
          disabled={
            !permissions.has({ "settings.integrations": "Edit" }) ||
            isSubmitting ||
            isBlocked
          }
          aria-label={t`Sync`}
          onCheckedChange={(next) =>
            fetcher.submit(
              { intent: "update-sync-enabled", syncEnabled: String(next) },
              { method: "post" }
            )
          }
        />
      </div>
      {tracksInventory && (
        <Alert variant="warning">
          <LuTriangleAlert />
          <AlertDescription>
            <Trans>
              QuickBooks tracks inventory quantity on hand, so it would post
              cost of goods a second time beside Carbon's journals. Turn off
              inventory tracking in QuickBooks.
            </Trans>
          </AlertDescription>
        </Alert>
      )}
      <Confirm
        isOpen={startFresh.isOpen}
        title={t`Start fresh with this company`}
        text={t`Carbon clears its links to the previous company's customers, vendors, items, documents, accounts, tax codes and dimensions, skips that company's open sync operations and drops its tie-out. You then map accounts and tax codes again. This cannot be undone.`}
        confirmText={t`Start fresh`}
        confirmVariant="destructive"
        onCancel={startFresh.onClose}
        onSubmit={startFresh.onClose}
      >
        <input type="hidden" name="intent" value="reset-integration-links" />
      </Confirm>
    </div>
  );
}

function CurrencyMismatchText({
  ledgerCurrency,
  companyCurrency
}: {
  ledgerCurrency: string;
  companyCurrency: string;
}) {
  return (
    <>
      {" "}
      <Trans>
        The provider's home currency is {ledgerCurrency}; this company's base
        currency is {companyCurrency}.
      </Trans>
    </>
  );
}
