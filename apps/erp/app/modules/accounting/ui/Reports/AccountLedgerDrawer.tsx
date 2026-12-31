// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  MoneyText,
  Badge,
  cn,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  PrefetchLink,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr
} from "@carbon/react";
import { toDisplayCredit, toDisplayDebit } from "@carbon/utils/accounting";
import { formatDate } from "@carbon/utils/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { useOutletContext, useNavigate } from "react-router";
import Money from "~/components/Money";
import { InfiniteStatus } from "~/components/Table/components/InfiniteStatus";
import { useInfiniteRows } from "~/components/Table/useInfiniteRows";
import { useInfiniteScroll } from "~/components/Table/useInfiniteScroll";
import { useBaseCurrency, useCurrencyFormatter, useUrlParams } from "~/hooks";
import type { reportCurrencies } from "~/modules/accounting/accounting.utils";
import type {
  AccountClass,
  AccountLedgerLine,
  AccountLedgerSummary
} from "~/modules/accounting/types";
import JournalEntryStatus from "~/modules/accounting/ui/JournalEntries/JournalEntryStatus";
import { path } from "~/utils/path";

type AccountLedgerDrawerProps = {
  account: {
    id: string;
    number: string | null;
    name: string | null;
    class: AccountClass | null;
  };
  lines: AccountLedgerLine[];
  count: number;
  summary: AccountLedgerSummary;
  startDate: string | null;
  endDate: string | null;
  /** The loader's `nextCursor`: null when the first page is every line. */
  nextCursor: string | null;
  backTo: string;
};

const AccountLedgerDrawer = ({
  account,
  lines,
  count,
  summary,
  startDate,
  endDate,
  nextCursor,
  backTo
}: AccountLedgerDrawerProps) => {
  const { t } = useLingui();
  const { locale } = useLocale();
  const currencies = useOutletContext<ReturnType<
    typeof reportCurrencies
  > | null>();
  const baseCurrency = useBaseCurrency();
  const money = useCurrencyFormatter({
    currency: currencies?.nativeCurrency ?? baseCurrency
  });
  const navigate = useNavigate();
  const [params] = useUrlParams();

  // The first page comes from the loader; later pages load as the drawer
  // body scrolls to its end.
  const ledger = useInfiniteRows<AccountLedgerLine>({
    initialRows: lines,
    infinite: { dataKey: "lines", nextCursor }
  });
  const { rows, hasMore, loadError, retry, totalLoaded } = ledger;
  const endRef = useInfiniteScroll(ledger, { root: "auto" });

  const onClose = () => {
    const search = new URLSearchParams(params).toString();
    navigate(search ? `${backTo}?${search}` : backTo);
  };

  const periodLabel = () => {
    if (startDate && endDate) {
      return `${formatDate(startDate, undefined, locale)} – ${formatDate(endDate, undefined, locale)}`;
    }
    if (endDate) return t`Through ${formatDate(endDate, undefined, locale)}`;
    if (startDate) return t`From ${formatDate(startDate, undefined, locale)}`;
    return t`All Time`;
  };

  const accountClass = (account.class ?? "Asset") as AccountClass;

  return (
    <Drawer
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent size="lg">
        <DrawerHeader>
          <DrawerTitle>{account.name}</DrawerTitle>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="font-mono">{account.number}</span>
            {account.class && (
              <Badge variant="secondary">{account.class}</Badge>
            )}
            <span>{periodLabel()}</span>
          </div>
        </DrawerHeader>
        <DrawerBody className="p-0 max-md:p-0">
          {currencies?.nativeCurrency === null ? (
            <p className="p-4 text-muted-foreground text-xs">
              <Trans>
                Ledger entries use each company's base currency. Select one
                company for totals.
              </Trans>
            </p>
          ) : (
            <div
              className={cn(
                "grid w-full divide-x divide-border border-b border-border",
                summary.close ? "grid-cols-4" : "grid-cols-3"
              )}
            >
              <div className="px-4 py-3">
                <p className="text-xs text-muted-foreground">
                  <Trans>Opening</Trans>
                </p>
                <p className="text-sm font-medium tabular-nums">
                  <MoneyText value={summary.opening} formatter={money} />
                </p>
              </div>
              <div className="px-4 py-3">
                <p className="text-xs text-muted-foreground">
                  <Trans>Net Change</Trans>
                </p>
                <p className="text-sm font-medium tabular-nums">
                  <MoneyText value={summary.netChange} formatter={money} />
                </p>
              </div>
              {summary.close ? (
                <div className="px-4 py-3">
                  <p className="text-xs text-muted-foreground">
                    <Trans>Year-End Close</Trans>
                  </p>
                  <p className="text-sm font-medium tabular-nums">
                    <MoneyText value={summary.close} formatter={money} />
                  </p>
                </div>
              ) : null}
              <div className="px-4 py-3">
                <p className="text-xs text-muted-foreground">
                  <Trans>Closing</Trans>
                </p>
                <p className="text-sm font-medium tabular-nums">
                  <MoneyText value={summary.closing} formatter={money} />
                </p>
              </div>
            </div>
          )}
          {rows.length === 0 ? (
            <div className="flex w-full items-center justify-center py-16 text-sm text-muted-foreground">
              <Trans>No transactions in this period</Trans>
            </div>
          ) : (
            <Table>
              <Thead>
                <Tr>
                  <Th className="px-4">
                    <Trans>Date</Trans>
                  </Th>
                  <Th className="px-4">
                    <Trans>Entry</Trans>
                  </Th>
                  <Th className="px-4 w-full">
                    <Trans>Description</Trans>
                  </Th>
                  <Th className="px-4 text-right">
                    <Trans>Debit</Trans>
                  </Th>
                  <Th className="px-4 text-right">
                    <Trans>Credit</Trans>
                  </Th>
                </Tr>
              </Thead>
              <Tbody>
                {rows.map((line) => {
                  const currency =
                    currencies?.currencyByCompany.get(line.companyId) ??
                    baseCurrency;
                  const debit = toDisplayDebit(line.amount, accountClass);
                  const credit = toDisplayCredit(line.amount, accountClass);
                  return (
                    <Tr key={line.id} className="hover:bg-muted/50">
                      <Td className="px-4 whitespace-nowrap text-muted-foreground">
                        {formatDate(line.postingDate, undefined, locale)}
                      </Td>
                      <Td className="px-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <PrefetchLink
                            to={path.to.journalEntryDetails(line.journalId)}
                            className="font-mono text-xs text-foreground hover:underline"
                          >
                            {line.journalEntryId}
                          </PrefetchLink>
                          {line.status !== "Posted" && (
                            <JournalEntryStatus status={line.status} />
                          )}
                        </div>
                      </Td>
                      <Td className="px-4">
                        <p className="line-clamp-1">
                          {line.description ?? line.journalDescription ?? "–"}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {line.sourceType}
                        </p>
                      </Td>
                      <Td className="px-4 text-right tabular-nums">
                        {debit !== 0 ? (
                          <Money value={debit} currency={currency} />
                        ) : (
                          ""
                        )}
                      </Td>
                      <Td className="px-4 text-right tabular-nums">
                        {credit !== 0 ? (
                          <Money value={credit} currency={currency} />
                        ) : (
                          ""
                        )}
                      </Td>
                    </Tr>
                  );
                })}
              </Tbody>
            </Table>
          )}
          {(hasMore || loadError) && (
            <div
              ref={endRef}
              className="flex w-full items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm text-muted-foreground"
            >
              <InfiniteStatus
                isLoading={hasMore}
                loadError={loadError}
                onRetry={retry}
              />
              <p className="text-xs tabular-nums">
                <Trans>
                  {totalLoaded} of {count}
                </Trans>
              </p>
            </div>
          )}
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
};

export default AccountLedgerDrawer;
