// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import {
  Button,
  Combobox,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  HStack,
  Input,
  InputGroup,
  InputLeftElement,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  Subheading,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  ToggleGroup,
  ToggleGroupItem,
  Tr,
  toast,
  useDisclosure
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { LuArrowRight, LuLink, LuSearch, LuSparkles } from "react-icons/lu";
import { usePermissions } from "~/hooks";
import {
  type AccountPick,
  accountMappingChanges,
  providerAccountLabel,
  providerAccountRanker,
  shownAccountPick
} from "~/modules/settings/settings.utils";

/**
 * Local structural mirrors of @carbon/ee/accounting's AccountMapping /
 * UnmappedPostingAccount / AccountMatchProposal. Deliberately NOT imported
 * (even type-only) to keep this component's type graph light: marginal
 * additions around the settings module push unrelated supabase
 * select-string parses over TS2589's instantiation-depth limit (see
 * SyncActivity.tsx and the note in ./index.ts — this component isn't
 * barrel-exported for the same reason). The route's loader passes real
 * service rows, so any drift fails typecheck there.
 */
export type AccountMappingChartAccount = {
  id: string;
  code: string | null;
  name: string;
  accountType: string | null;
  accountClass: string | null;
};

type ProviderAccountOption = { value: string; label: string };

export type AccountMappingRow = {
  id: string;
  accountId: string;
  accountNumber: string | null;
  accountName: string | null;
  externalId: string | null;
  externalCode: string | null;
  externalName: string | null;
};

export type UnmappedAccountRow = {
  id: string;
  number: string | null;
  name: string;
};

export type AccountMatchProposalRow = {
  accountId: string;
  accountNumber: string | null;
  accountName: string;
  externalId: string;
  externalCode: string;
  externalName: string | null;
};

/** A leaf account in the full chart-of-accounts "All accounts" view. */
export type AllAccountRow = {
  id: string;
  number: string | null;
  name: string;
  class: string | null;
  accountType: string | null;
};

type AccountMappingProps = {
  /** Shared tab bar, rendered at the top of this tab's body card. */
  tabs?: ReactNode;
  mappings: AccountMappingRow[];
  /** Required accounts with no mapping. */
  unmapped: UnmappedAccountRow[];
  chart: AccountMappingChartAccount[];
  /** Matches by account number. */
  proposals: AccountMatchProposalRow[];
  /** Matches by account type, for the unmapped required accounts. */
  typeProposals: AccountMatchProposalRow[];
  /** What must be mapped before sync can be turned on. */
  requiredAccountIds: string[];
  /** Every postable leaf account, for the searchable "All accounts" view. */
  allAccounts: AllAccountRow[];
  /** Accounts named by parked UNMAPPED_ACCOUNTS journals (blocking a sync). */
  blocking: UnmappedAccountRow[];
  /** Account ids to scroll to and briefly highlight (Sync Activity deep-link). */
  focusAccountIds?: string[];
};

const ACCOUNT_CLASS_ORDER = [
  "Asset",
  "Liability",
  "Equity",
  "Revenue",
  "Expense"
];
const OTHER_CLASS = "Other";

type MappingFilter = "all" | "unmapped" | "mapped";

/**
 * Small status pill for an account row — a Vercel-style dot + label. Neutral
 * (monochrome) marks a required account; warning (amber) marks
 * an account currently blocking a sync.
 */
function AccountRowBadge({
  tone,
  children
}: {
  tone: "neutral" | "warning";
  children: ReactNode;
}) {
  const warning = tone === "warning";
  return (
    <span
      className={
        warning
          ? "inline-flex shrink-0 items-center gap-1.5 rounded-full border border-amber-500/25 bg-amber-500/5 py-0.5 pr-2 pl-1.5 text-[0.6875rem] font-medium text-amber-700 dark:text-amber-400"
          : "inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border py-0.5 pr-2 pl-1.5 text-[0.6875rem] font-medium text-muted-foreground"
      }
    >
      <span
        aria-hidden
        className={
          warning
            ? "size-1.5 rounded-full bg-amber-500"
            : "size-1.5 rounded-full bg-muted-foreground/40"
        }
      />
      {children}
    </span>
  );
}

export function AccountMapping({
  tabs,
  mappings,
  unmapped,
  chart,
  proposals,
  typeProposals,
  requiredAccountIds,
  allAccounts,
  blocking,
  focusAccountIds
}: AccountMappingProps) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const canUpdate = permissions.has({ "settings.integrations": "Edit" });
  const matchByCode = useDisclosure();
  const matchByType = useDisclosure();
  const aiModal = useDisclosure();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<MappingFilter>("all");
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  // The provider account the user picked for each Carbon account this
  // session, saved together by the footer's Save.
  const [edits, setEdits] = useState<Record<string, AccountPick>>({});
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const requiredSet = useMemo(
    () => new Set(requiredAccountIds),
    [requiredAccountIds]
  );
  const savedToast = useAccountMappingsSavedToast();
  const clearedToast = useAccountMappingsClearedToast();
  const saveFetcher = useAction<{
    data: { count: number; clearedAccountIds: string[] } | null;
  }>({
    onSuccess: ({ data }) => {
      setEdits({});
      if (!data) return;
      if (data.count === 0 && data.clearedAccountIds.length === 0) {
        toast.success(t`The accounts you cleared were already unmapped`);
      }
      if (data.count > 0) savedToast(data.count);
      if (data.clearedAccountIds.length > 0) {
        clearedToast(
          data.clearedAccountIds.length,
          data.clearedAccountIds.filter((id) => requiredSet.has(id)).length
        );
      }
    }
  });

  const chartById = useMemo(
    () => new Map(chart.map((account) => [account.id, account])),
    [chart]
  );
  const rankChartOptions = useMemo(
    () =>
      providerAccountRanker(
        chart.map((account) => ({
          name: account.name,
          code: account.code,
          accountType: account.accountType,
          accountClass: account.accountClass,
          option: { value: account.id, label: providerAccountLabel(account) }
        }))
      ),
    [chart]
  );

  const blockingSet = useMemo(
    () => new Set(blocking.map((account) => account.id)),
    [blocking]
  );
  // A mapping row with no provider account maps nothing
  const mappedById = useMemo(
    () =>
      new Map(
        mappings
          .filter((mapping) => mapping.externalId)
          .map((mapping) => [mapping.accountId, mapping])
      ),
    [mappings]
  );

  const changes = useMemo(
    () => accountMappingChanges(edits, mappedById),
    [edits, mappedById]
  );
  const changeCount = changes.mapped.length + changes.cleared.length;

  const save = () => {
    if (changeCount === 0) return;
    const formData = new FormData();
    formData.append("intent", "bulk-upsert-account-mappings");
    for (const entry of changes.cleared) {
      formData.append("clear", JSON.stringify(entry));
    }
    for (const { accountId, externalId } of changes.mapped) {
      const chartAccount = chartById.get(externalId);
      formData.append(
        "mappings",
        JSON.stringify({
          accountId,
          externalId,
          ...(chartAccount
            ? {
                ...(chartAccount.code
                  ? { externalCode: chartAccount.code }
                  : {}),
                externalName: chartAccount.name
              }
            : {})
        })
      );
    }
    saveFetcher.submit(formData, { method: "post" });
  };

  // One list: every account in the chart, plus any account blocking a sync
  // that isn't an active leaf (so a block is never hidden).
  const displayAccounts = useMemo(() => {
    const byId = new Map<string, AllAccountRow>();
    for (const account of allAccounts) byId.set(account.id, account);
    for (const account of blocking) {
      if (byId.has(account.id)) continue;
      byId.set(account.id, {
        id: account.id,
        number: account.number,
        name: account.name,
        class: null,
        accountType: null
      });
    }
    return [...byId.values()];
  }, [allAccounts, blocking]);

  // Mapped means a saved mapping, not a pick made this session — a row stays
  // in the Unmapped view while its provider account is being chosen.
  const mappedCount = useMemo(
    () =>
      displayAccounts.filter((account) => mappedById.has(account.id)).length,
    [displayAccounts, mappedById]
  );

  const grouped = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filtered = displayAccounts.filter((account) => {
      if (filter === "mapped" && !mappedById.has(account.id)) return false;
      if (filter === "unmapped" && mappedById.has(account.id)) return false;
      return (
        !term ||
        (account.number ?? "").toLowerCase().includes(term) ||
        account.name.toLowerCase().includes(term)
      );
    });
    const groups = new Map<string, AllAccountRow[]>();
    for (const account of filtered) {
      const key =
        account.class && ACCOUNT_CLASS_ORDER.includes(account.class)
          ? account.class
          : OTHER_CLASS;
      const bucket = groups.get(key);
      if (bucket) bucket.push(account);
      else groups.set(key, [account]);
    }
    return [...ACCOUNT_CLASS_ORDER, OTHER_CLASS]
      .filter((key) => groups.has(key))
      .map((key) => ({ class: key, accounts: groups.get(key) ?? [] }));
  }, [displayAccounts, mappedById, filter, search]);

  const setRowRef = (id: string) => (el: HTMLDivElement | null) => {
    if (el) rowRefs.current.set(id, el);
    else rowRefs.current.delete(id);
  };

  // Sync Activity deep-links here with ?focusAccount=<id>: scroll to the row
  // and highlight it briefly. The whole list is always shown, so no expansion.
  const focusKey = (focusAccountIds ?? []).join(",");
  useEffect(() => {
    if (!focusKey) return;
    // The focused account may be hidden by the Mapped / Unmapped filter
    setFilter("all");
    setHighlightedId(focusKey.split(",")[0] ?? null);
    const timer = setTimeout(() => setHighlightedId(null), 2500);
    return () => clearTimeout(timer);
  }, [focusKey]);

  useEffect(() => {
    if (!highlightedId) return;
    const el = rowRefs.current.get(highlightedId);
    if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [highlightedId]);

  const rowBadge = (id: string) =>
    blockingSet.has(id) ? (
      <AccountRowBadge tone="warning">
        <Trans>Blocking sync</Trans>
      </AccountRowBadge>
    ) : requiredSet.has(id) ? (
      <AccountRowBadge tone="neutral">
        <Trans>Required</Trans>
      </AccountRowBadge>
    ) : undefined;

  return (
    <>
      <DrawerBody className="gap-6">
        {tabs}
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">
            <Trans>
              Map your chart of accounts to the provider's. The accounts your
              synced documents and journals use are marked Required. Any other
              account stops only the records that use it until it is mapped.
            </Trans>
          </p>
          {chart.length > 0 && (
            <HStack spacing={2}>
              {unmapped.length > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  leftIcon={<LuSparkles />}
                  isDisabled={!canUpdate}
                  onClick={aiModal.onOpen}
                >
                  <Trans>Suggest with AI</Trans>
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                leftIcon={<LuLink />}
                onClick={matchByCode.onOpen}
              >
                <Trans>Match by code</Trans>
              </Button>
              {typeProposals.length > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  leftIcon={<LuLink />}
                  onClick={matchByType.onOpen}
                >
                  <Trans>Match by type</Trans>
                </Button>
              )}
            </HStack>
          )}
        </div>

        <div className="flex w-full flex-wrap items-center gap-2">
          <div className="w-full max-w-[280px]">
            <InputGroup size="sm">
              <InputLeftElement>
                <LuSearch className="size-4 text-muted-foreground" />
              </InputLeftElement>
              <Input
                aria-label={t`Search accounts`}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t`Search accounts`}
              />
            </InputGroup>
          </div>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={filter}
            // Radix fires "" when the active item is clicked again; keep it set
            onValueChange={(next) => {
              if (next) setFilter(next as MappingFilter);
            }}
          >
            <ToggleGroupItem value="all">
              <Trans>All</Trans>
              <span className="ml-1.5 tabular-nums text-muted-foreground">
                {displayAccounts.length}
              </span>
            </ToggleGroupItem>
            <ToggleGroupItem value="unmapped">
              <Trans>Unmapped</Trans>
              <span className="ml-1.5 tabular-nums text-muted-foreground">
                {displayAccounts.length - mappedCount}
              </span>
            </ToggleGroupItem>
            <ToggleGroupItem value="mapped">
              <Trans>Mapped</Trans>
              <span className="ml-1.5 tabular-nums text-muted-foreground">
                {mappedCount}
              </span>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        {grouped.length === 0 ? (
          <div className="flex w-full items-center justify-center rounded-lg border border-border py-8 text-sm text-muted-foreground max-md:border-0 max-md:rounded-none">
            {search.trim() ? (
              <Trans>No accounts match your search</Trans>
            ) : filter === "unmapped" ? (
              <Trans>Every account is mapped</Trans>
            ) : filter === "mapped" ? (
              <Trans>No accounts are mapped yet</Trans>
            ) : (
              <Trans>No accounts match your search</Trans>
            )}
          </div>
        ) : (
          grouped.map((group) => (
            <div key={group.class} className="flex w-full flex-col gap-1">
              <Subheading variant="heavy">{group.class}</Subheading>
              <div className="w-full rounded-lg border border-border max-md:border-0 max-md:p-0 max-md:rounded-none">
                <div className="flex w-full flex-col divide-y divide-border">
                  {group.accounts.map((account) => {
                    const mapping = mappedById.get(account.id);
                    return (
                      <AccountMappingRow
                        key={account.id}
                        accountId={account.id}
                        accountNumber={account.number}
                        accountName={account.name}
                        accountType={account.accountType}
                        accountClass={account.class}
                        value={shownAccountPick(
                          edits[account.id],
                          mapping?.externalId ?? null
                        )}
                        onChange={(externalId) =>
                          setEdits((current) => ({
                            ...current,
                            [account.id]: {
                              externalId,
                              from: mapping?.externalId ?? null
                            }
                          }))
                        }
                        currentExternalId={mapping?.externalId ?? null}
                        currentExternalCode={mapping?.externalCode ?? null}
                        currentExternalName={mapping?.externalName ?? null}
                        chartById={chartById}
                        rankChartOptions={rankChartOptions}
                        canUpdate={canUpdate}
                        badge={rowBadge(account.id)}
                        rowRef={setRowRef(account.id)}
                        highlighted={highlightedId === account.id}
                      />
                    );
                  })}
                </div>
              </div>
            </div>
          ))
        )}
      </DrawerBody>
      <DrawerFooter>
        <HStack>
          <Button
            isDisabled={
              !canUpdate || changeCount === 0 || saveFetcher.isPending
            }
            isLoading={saveFetcher.isPending}
            onClick={save}
          >
            <Trans>Save</Trans>
          </Button>
        </HStack>
      </DrawerFooter>

      <MatchDrawer
        open={matchByCode.isOpen}
        title={t`Match by code`}
        description={t`Proposed matches where the Carbon account number equals the provider account code exactly.`}
        empty={t`No unmapped accounts match a provider code`}
        proposals={proposals}
        canUpdate={canUpdate}
        onClose={matchByCode.onClose}
      />

      <MatchDrawer
        open={matchByType.isOpen}
        title={t`Match by type`}
        description={t`Required accounts whose type has only one account in the provider. Nothing is saved until you confirm.`}
        empty={t`No unmapped accounts match a provider account type`}
        proposals={typeProposals}
        canUpdate={canUpdate}
        onClose={matchByType.onClose}
      />

      <AiSuggestModal
        open={aiModal.isOpen}
        unmapped={unmapped}
        chart={chart}
        canUpdate={canUpdate}
        onClose={aiModal.onClose}
      />
    </>
  );
}

/**
 * One Carbon account → provider account row. The pick is held by the tab
 * and saved with every other changed row by the footer's Save. The picker
 * lists the likeliest provider accounts first.
 */
function AccountMappingRow({
  accountId,
  accountNumber,
  accountName,
  accountType,
  accountClass,
  value,
  onChange,
  currentExternalId,
  currentExternalCode,
  currentExternalName,
  chartById,
  rankChartOptions,
  canUpdate,
  badge,
  rowRef,
  highlighted
}: {
  accountId: string;
  accountNumber: string | null;
  accountName: string | null;
  accountType: string | null;
  accountClass: string | null;
  value: string;
  onChange: (externalId: string) => void;
  currentExternalId: string | null;
  currentExternalCode: string | null;
  currentExternalName: string | null;
  chartById: Map<string, AccountMappingChartAccount>;
  rankChartOptions: (account: {
    name: string;
    number: string | null;
    accountType: string | null;
    accountClass: string | null;
  }) => { option: ProviderAccountOption }[];
  canUpdate: boolean;
  badge?: ReactNode;
  rowRef?: (el: HTMLDivElement | null) => void;
  highlighted?: boolean;
}) {
  const { t } = useLingui();

  // A mapped provider account can be missing from the chart (archived or
  // the chart failed to load): keep it selectable/visible via a fallback
  // option built from the mapping metadata.
  const options = useMemo(() => {
    const ranked = rankChartOptions({
      name: accountName ?? "",
      number: accountNumber,
      accountType,
      accountClass
    }).map(({ option }) => option);
    if (!currentExternalId || chartById.has(currentExternalId)) {
      return ranked;
    }
    const fallbackLabel = providerAccountLabel(
      {
        code: currentExternalCode,
        name: currentExternalName ?? currentExternalId
      },
      currentExternalId
    );
    return [{ value: currentExternalId, label: fallbackLabel }, ...ranked];
  }, [
    accountName,
    accountNumber,
    accountType,
    accountClass,
    chartById,
    rankChartOptions,
    currentExternalId,
    currentExternalCode,
    currentExternalName
  ]);
  const accountLabel = accountName ?? accountId;

  return (
    <div
      ref={rowRef}
      className={
        highlighted
          ? "w-full rounded-md ring-2 ring-inset ring-primary"
          : "w-full"
      }
    >
      <div className="flex w-full items-center gap-3 p-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium">
              {accountName ?? accountId}
            </span>
            {badge}
          </div>
          {accountNumber && (
            <span className="font-mono text-xs text-muted-foreground">
              {accountNumber}
            </span>
          )}
        </div>
        <LuArrowRight className="size-4 shrink-0 text-muted-foreground" />
        <div className="w-[260px] shrink-0">
          <Combobox
            value={value}
            options={options}
            placeholder={t`Select provider account`}
            aria-label={t`Provider account for ${accountLabel}`}
            isClearable
            isReadOnly={!canUpdate}
            onChange={onChange}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * The toast for cleared account mappings: a warning when a required account
 * is among them, since a record that posts to it no longer syncs.
 */
function useAccountMappingsClearedToast() {
  const { t } = useLingui();
  return (cleared: number, required: number) => {
    if (required === 0) {
      toast.success(
        cleared === 1
          ? t`Cleared account mapping`
          : t`Cleared ${cleared} account mappings`
      );
    } else if (required === 1) {
      toast.warning(
        t`Cleared the mapping of a required account. Records that post to it do not sync until it is mapped and they are retried.`
      );
    } else {
      toast.warning(
        t`Cleared the mappings of ${required} required accounts. Records that post to them do not sync until they are mapped and the records are retried.`
      );
    }
  };
}

/** The toast for saved account mappings. */
function useAccountMappingsSavedToast() {
  const { t } = useLingui();
  return (count: number) =>
    toast.success(
      count === 1
        ? t`Saved account mapping`
        : t`Saved ${count} account mappings`
    );
}

/**
 * Preview of proposed matches with confirm-all. Confirm submits one bulk POST
 * with repeated JSON-encoded `mappings` fields (per the sync-operation `ids`
 * precedent).
 */
function MatchDrawer({
  open,
  title,
  description,
  empty,
  proposals,
  canUpdate,
  onClose
}: {
  open: boolean;
  title: string;
  description: string;
  empty: string;
  proposals: AccountMatchProposalRow[];
  canUpdate: boolean;
  onClose: () => void;
}) {
  const savedToast = useAccountMappingsSavedToast();
  const fetcher = useAction({
    onSuccess: ({ data }) => {
      if (data) savedToast(data.count);
    },
    onSettled: () => {
      if (submittedRef.current) {
        onClose();
      }
    }
  });
  const isSubmitting = fetcher.state !== "idle";
  const submittedRef = useRef(false);

  const confirmAll = () => {
    if (proposals.length === 0) return;
    const formData = new FormData();
    formData.append("intent", "bulk-upsert-account-mappings");
    for (const proposal of proposals) {
      formData.append(
        "mappings",
        JSON.stringify({
          accountId: proposal.accountId,
          externalId: proposal.externalId,
          externalCode: proposal.externalCode,
          ...(proposal.externalName
            ? { externalName: proposal.externalName }
            : {})
        })
      );
    }
    submittedRef.current = true;
    fetcher.submit(formData, { method: "post" });
  };

  return (
    <Drawer
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent size="sm">
        <DrawerHeader>
          <DrawerTitle>{title}</DrawerTitle>
          <DrawerDescription>{description}</DrawerDescription>
        </DrawerHeader>
        <DrawerBody>
          {proposals.length === 0 ? (
            <div className="flex w-full items-center justify-center py-16 text-sm text-muted-foreground">
              {empty}
            </div>
          ) : (
            <div className="w-full rounded-lg border border-border max-md:border-0 max-md:p-0 max-md:rounded-none">
              <Table>
                <Thead>
                  <Tr>
                    <Th className="px-4">
                      <Trans>Carbon account</Trans>
                    </Th>
                    <Th className="px-4">
                      <Trans>Provider account</Trans>
                    </Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {proposals.map((proposal) => (
                    <Tr key={proposal.accountId}>
                      <Td className="px-4">
                        <div className="flex flex-col py-1">
                          <span className="text-sm font-medium">
                            {proposal.accountName}
                          </span>
                          <span className="font-mono text-xs text-muted-foreground">
                            {proposal.accountNumber}
                          </span>
                        </div>
                      </Td>
                      <Td className="px-4">
                        <div className="flex flex-col py-1">
                          <span className="text-sm font-medium">
                            {proposal.externalName ?? proposal.externalCode}
                          </span>
                          <span className="font-mono text-xs text-muted-foreground">
                            {proposal.externalCode}
                          </span>
                        </div>
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </div>
          )}
        </DrawerBody>
        <DrawerFooter>
          <HStack>
            {proposals.length > 0 && (
              <Button
                leftIcon={<LuLink />}
                isDisabled={!canUpdate || isSubmitting}
                isLoading={isSubmitting}
                onClick={confirmAll}
              >
                <Trans>Confirm all</Trans>
              </Button>
            )}
            <Button variant="solid" onClick={onClose}>
              <Trans>Close</Trans>
            </Button>
          </HStack>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}

/**
 * "Suggest with AI" confirmation modal. Confirming ships the unmapped
 * Carbon accounts + the provider chart to the `ai-suggest-account-mappings`
 * action (gpt-4o best-guess pairing), then previews the returned proposals
 * so the user can review before applying. Applying reuses the same
 * `bulk-upsert-account-mappings` confirm path as Match-by-code — the AI
 * step itself writes nothing.
 */
function AiSuggestModal({
  open = true,
  unmapped,
  chart,
  canUpdate,
  onClose
}: {
  open?: boolean;
  unmapped: UnmappedAccountRow[];
  chart: AccountMappingChartAccount[];
  canUpdate: boolean;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent size="large">
        <AiSuggestBody
          unmapped={unmapped}
          chart={chart}
          canUpdate={canUpdate}
          onClose={onClose}
        />
      </ModalContent>
    </Modal>
  );
}

function AiSuggestBody({
  unmapped,
  chart,
  canUpdate,
  onClose
}: {
  unmapped: UnmappedAccountRow[];
  chart: AccountMappingChartAccount[];
  canUpdate: boolean;
  onClose: () => void;
}) {
  const savedToast = useAccountMappingsSavedToast();
  const suggestFetcher = useAction<{
    data: { proposals: AccountMatchProposalRow[] } | null;
  }>();
  const applyFetcher = useAction({
    onSuccess: ({ data }) => {
      if (data) savedToast(data.count);
    },
    onSettled: () => {
      if (appliedRef.current) {
        onClose();
      }
    }
  });
  const appliedRef = useRef(false);

  const isSuggesting = suggestFetcher.state !== "idle";
  const isApplying = applyFetcher.state !== "idle";
  const proposals = suggestFetcher.data?.data?.proposals;
  const hasSuggested = proposals !== undefined;

  const suggest = () => {
    const formData = new FormData();
    formData.append("intent", "ai-suggest-account-mappings");
    formData.append("accounts", JSON.stringify(unmapped));
    formData.append("providerAccounts", JSON.stringify(chart));
    suggestFetcher.submit(formData, { method: "post" });
  };

  const applyAll = () => {
    if (!proposals || proposals.length === 0) return;
    const formData = new FormData();
    formData.append("intent", "bulk-upsert-account-mappings");
    for (const proposal of proposals) {
      formData.append(
        "mappings",
        JSON.stringify({
          accountId: proposal.accountId,
          externalId: proposal.externalId,
          ...(proposal.externalCode
            ? { externalCode: proposal.externalCode }
            : {}),
          ...(proposal.externalName
            ? { externalName: proposal.externalName }
            : {})
        })
      );
    }
    appliedRef.current = true;
    applyFetcher.submit(formData, { method: "post" });
  };

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Suggest mappings with AI</Trans>
        </ModalTitle>
        <ModalDescription>
          {hasSuggested ? (
            <Trans>
              Review the suggested matches before applying. These are a best
              guess — confirm each is correct.
            </Trans>
          ) : (
            <Trans>
              Carbon will use AI to guess a provider account for each of your{" "}
              {unmapped.length} unmapped accounts. Suggestions are a starting
              point — you can review them before anything is saved.
            </Trans>
          )}
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        {isSuggesting ? (
          <div className="flex w-full items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <Spinner className="size-4" />
            <Trans>Generating suggestions…</Trans>
          </div>
        ) : !hasSuggested ? (
          <div className="flex w-full items-center justify-center py-8 text-sm text-muted-foreground">
            <Trans>
              {unmapped.length} unmapped accounts will be matched against{" "}
              {chart.length} provider accounts.
            </Trans>
          </div>
        ) : proposals.length === 0 ? (
          <div className="flex w-full items-center justify-center py-16 text-sm text-muted-foreground">
            <Trans>AI couldn't confidently match any accounts</Trans>
          </div>
        ) : (
          <div className="w-full rounded-lg border border-border max-md:border-0 max-md:p-0 max-md:rounded-none">
            <Table>
              <Thead>
                <Tr>
                  <Th className="px-4">
                    <Trans>Carbon account</Trans>
                  </Th>
                  <Th className="px-4">
                    <Trans>Provider account</Trans>
                  </Th>
                </Tr>
              </Thead>
              <Tbody>
                {proposals.map((proposal) => (
                  <Tr key={proposal.accountId}>
                    <Td className="px-4">
                      <div className="flex flex-col py-1">
                        <span className="text-sm font-medium">
                          {proposal.accountName}
                        </span>
                        <span className="font-mono text-xs text-muted-foreground">
                          {proposal.accountNumber}
                        </span>
                      </div>
                    </Td>
                    <Td className="px-4">
                      <div className="flex flex-col py-1">
                        <span className="text-sm font-medium">
                          {proposal.externalName ?? proposal.externalCode}
                        </span>
                        <span className="font-mono text-xs text-muted-foreground">
                          {proposal.externalCode}
                        </span>
                      </div>
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </div>
        )}
      </ModalBody>
      <ModalFooter>
        <HStack>
          {!hasSuggested ? (
            <Button
              leftIcon={<LuSparkles />}
              isDisabled={!canUpdate || isSuggesting}
              isLoading={isSuggesting}
              onClick={suggest}
            >
              <Trans>Suggest mappings</Trans>
            </Button>
          ) : (
            proposals.length > 0 && (
              <Button
                leftIcon={<LuLink />}
                isDisabled={!canUpdate || isApplying}
                isLoading={isApplying}
                onClick={applyAll}
              >
                <Trans>Apply suggestions</Trans>
              </Button>
            )
          )}
          <Button variant="solid" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
        </HStack>
      </ModalFooter>
    </>
  );
}
