// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  getIntegrationConfigById,
  type IntegrationConfig,
  type IntegrationID
} from "@carbon/ee";
import type { SyncSwitchBlocker } from "@carbon/ee/accounting";
import { useAction, useLoaderQuery } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  Switch,
  toast,
  useDisclosure
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { LuTriangleAlert } from "react-icons/lu";
import { useSearchParams } from "react-router";
import { usePermissions } from "~/hooks";
import type { loader as unlinkedPartiesLoader } from "~/routes/api+/integrations.$id.unlinked-parties";
import { path } from "~/utils/path";
import { IntegrationActionButton } from "./IntegrationForm";

/** While an import runs, its links bring the count down. */
const UNLINKED_REFRESH_MS = 5000;

type CurrencyMismatch = Extract<
  SyncSwitchBlocker,
  { code: "HOME_CURRENCY_MISMATCH" }
>;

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
  /** The integration, when turning its sync on first says what it would
   *  create there. */
  unlinkedCheckId?: IntegrationID;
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
  tracksInventory = false,
  unlinkedCheckId
}: AccountingSyncControlProps) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const startFresh = useDisclosure();
  const confirmOn = useDisclosure();
  const organizationChange = blockers.find(
    (blocker) => blocker.code === "ORGANIZATION_CHANGED"
  );
  const currencyMismatch = blockers.find(
    (blocker): blocker is CurrencyMismatch =>
      blocker.code === "HOME_CURRENCY_MISMATCH"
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

  const setSync = (on: boolean) =>
    fetcher.submit(
      { intent: "update-sync-enabled", syncEnabled: String(on) },
      { method: "post" }
    );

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
                {currencyMismatch && (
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
            next && unlinkedCheckId ? confirmOn.onOpen() : setSync(next)
          }
        />
      </div>
      {tracksInventory && (
        <Alert variant="warning">
          <LuTriangleAlert />
          <AlertDescription>
            <Trans>
              QuickBooks tracks inventory quantity on hand. Turn off inventory
              tracking in QuickBooks.
            </Trans>
          </AlertDescription>
        </Alert>
      )}
      <Modal
        open={startFresh.isOpen}
        onOpenChange={(open) => {
          if (!open) startFresh.onClose();
        }}
      >
        <ModalContent>
          <StartFresh onClose={startFresh.onClose} />
        </ModalContent>
      </Modal>
      {unlinkedCheckId && (
        <Modal
          open={confirmOn.isOpen}
          onOpenChange={(open) => {
            if (!open) confirmOn.onClose();
          }}
        >
          <ModalContent>
            <TurnOnSync
              integrationId={unlinkedCheckId}
              onCancel={confirmOn.onClose}
              onConfirm={() => {
                confirmOn.onClose();
                setSync(true);
              }}
            />
          </ModalContent>
        </Modal>
      )}
    </div>
  );
}

/** The sync switch's confirmation: what turning it on creates in the provider,
 *  and the import that links what is there already. */
function TurnOnSync({
  integrationId,
  onCancel,
  onConfirm
}: {
  integrationId: IntegrationID;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const config = getIntegrationConfigById(integrationId);
  const actions: IntegrationConfig["actions"] =
    config && "actions" in config ? config.actions : undefined;
  const importAction = actions?.find(({ id }) => id === "import-master-data");
  const { data, isPending, isError } = useLoaderQuery<
    typeof unlinkedPartiesLoader
  >(path.to.api.integrationUnlinkedParties(integrationId), {
    refetchOnMount: "always",
    refetchInterval: UNLINKED_REFRESH_MS
  });
  const isLinked = data?.customers === 0 && data?.suppliers === 0;

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Turn on sync</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>
            Active customers and suppliers with no link are created in the
            provider. Import first to link the ones it already has.
          </Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <div className="flex flex-col gap-4">
          {isPending ? (
            <Spinner className="size-4" />
          ) : isError || !data ? (
            <Alert variant="warning">
              <LuTriangleAlert />
              <AlertDescription>
                <Trans>The unlinked records could not be counted.</Trans>
              </AlertDescription>
            </Alert>
          ) : (
            <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm">
              <dt>
                <Trans>Customers to create</Trans>
              </dt>
              <dd className="text-right font-medium tabular-nums">
                {data.customers}
              </dd>
              <dt>
                <Trans>Suppliers to create</Trans>
              </dt>
              <dd className="text-right font-medium tabular-nums">
                {data.suppliers}
              </dd>
            </dl>
          )}
          {importAction && !isPending && !isLinked && (
            <IntegrationActionButton action={importAction} isDisabled={false} />
          )}
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
        <Button isDisabled={isPending} onClick={onConfirm}>
          <Trans>Turn on sync</Trans>
        </Button>
      </ModalFooter>
    </>
  );
}

/** The confirmation of "Start fresh". Not `Confirm`: that shows only a
 *  `{ success, message }` answer, and a refusal of this one would show
 *  nothing. */
function StartFresh({ onClose }: { onClose: () => void }) {
  const { t } = useLingui();
  const action = useAction({
    onSuccess: () => {
      toast.success(t`Started fresh with the connected company`);
      onClose();
    }
  });
  const isSubmitting = action.state !== "idle";

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Start fresh with this company</Trans>
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        <p className="text-sm text-muted-foreground">
          {t`Carbon clears its links to the previous company's customers, vendors, items, documents, accounts, tax codes and dimensions, skips that company's open sync operations and drops its tie-out. You then map accounts and tax codes again. This cannot be undone.`}
        </p>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="destructive"
          isLoading={isSubmitting}
          isDisabled={isSubmitting}
          onClick={() =>
            action.submit(
              { intent: "reset-integration-links" },
              { method: "post" }
            )
          }
        >
          <Trans>Start fresh</Trans>
        </Button>
      </ModalFooter>
    </>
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
