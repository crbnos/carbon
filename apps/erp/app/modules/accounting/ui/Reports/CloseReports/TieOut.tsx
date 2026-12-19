// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { Fragment } from "react";
import Money from "~/components/Money";
import { useBaseCurrency, usePermissions } from "~/hooks";
import { journalEntrySourceTypes } from "../../../accounting.models";
import {
  accountLedgerPermission,
  type TieOutAccount,
  type TieOutLine
} from "../../../accounting.utils";
import AmountLink from "./AmountLink";
import { generalLedgerPath } from "./closeReportLinks";

/** Whether the General Ledger can filter by a source. Time charged to a
 *  project is listed apart from other time here, and not there. */
const isLedgerSource = (sourceType: string) =>
  journalEntrySourceTypes.some((type) => type === sourceType);

type Period = { startDate: string; endDate: string };

export const TieOutPanel = ({ children }: { children: ReactNode }) => (
  <div className="h-full w-full overflow-y-auto">
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4">
      {children}
    </div>
  </div>
);

/** A difference, in red unless it is zero. Zero is shown: it is the result. */
export const Difference = ({ value }: { value: number }) => {
  const currency = useBaseCurrency();
  return (
    <Money
      value={value}
      currency={currency}
      className={cn("font-medium", value !== 0 && "text-destructive")}
    />
  );
};

type TieOutFiguresProps = {
  title: string;
  /** Heads the first column: what each row is. */
  label: string;
  rows: (TieOutLine & { key: string; name: ReactNode; to?: string })[];
};

/** Figures of the report beside the same figures of the ledger. */
export const TieOutFigures = ({ title, label, rows }: TieOutFiguresProps) => {
  const currency = useBaseCurrency();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <Thead>
            <Tr>
              <Th>{label}</Th>
              <Th className="text-right">
                <Trans>Report</Trans>
              </Th>
              <Th className="text-right">
                <Trans>Ledger</Trans>
              </Th>
              <Th className="text-right">
                <Trans>Difference</Trans>
              </Th>
            </Tr>
          </Thead>
          <Tbody>
            {rows.map(({ key, name, to, report, ledger, difference }) => (
              <Tr key={key}>
                <Td>{name}</Td>
                <Td className="text-right">
                  {to ? (
                    <AmountLink value={report} currency={currency} to={to} />
                  ) : (
                    <Money value={report} currency={currency} />
                  )}
                </Td>
                <Td className="text-right">
                  <Money value={ledger} currency={currency} />
                </Td>
                <Td className="text-right">
                  <Difference value={difference} />
                </Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      </CardContent>
    </Card>
  );
};

type TieOutAccountsProps = {
  title: string;
  /** Heads the column of what the report's own documents posted. */
  reportLabel: string;
  accounts: TieOutAccount[];
  period: Period;
};

/** Each account's Trial Balance movement: the report's part, then each other
 *  journal source, down to what nothing explains. */
export const TieOutAccounts = ({
  title,
  reportLabel,
  accounts,
  period
}: TieOutAccountsProps) => {
  const currency = useBaseCurrency();
  // The General Ledger needs Journal Entries View: without it, no link.
  const canReadLedger = usePermissions().has(accountLedgerPermission);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <Thead>
            <Tr>
              <Th>
                <Trans>Account</Trans>
              </Th>
              <Th className="text-right">{reportLabel}</Th>
              <Th className="text-right">
                <Trans>Other Sources</Trans>
              </Th>
              <Th className="text-right">
                <Trans>Trial Balance</Trans>
              </Th>
              <Th className="text-right">
                <Trans>Difference</Trans>
              </Th>
            </Tr>
          </Thead>
          <Tbody>
            {accounts.map((account) => (
              <Fragment key={account.accountId}>
                <Tr>
                  <Td>
                    <span className="tabular-nums text-muted-foreground">
                      {account.number}
                    </span>{" "}
                    {account.name}
                  </Td>
                  <Td className="text-right">
                    <Money value={account.report} currency={currency} />
                  </Td>
                  <Td />
                  <Td className="text-right">
                    {canReadLedger ? (
                      <AmountLink
                        value={account.trialBalance}
                        currency={currency}
                        to={generalLedgerPath({
                          accountId: account.accountId,
                          ...period
                        })}
                      />
                    ) : (
                      <Money value={account.trialBalance} currency={currency} />
                    )}
                  </Td>
                  <Td className="text-right">
                    <Difference value={account.difference} />
                  </Td>
                </Tr>
                {account.other.map(({ sourceType, amount }) => (
                  <Tr key={sourceType} className="text-muted-foreground">
                    <Td className="pl-12">{sourceType}</Td>
                    <Td />
                    <Td className="text-right">
                      {canReadLedger && isLedgerSource(sourceType) ? (
                        <AmountLink
                          value={amount}
                          currency={currency}
                          to={generalLedgerPath({
                            accountId: account.accountId,
                            sourceType,
                            ...period
                          })}
                        />
                      ) : (
                        <Money value={amount} currency={currency} />
                      )}
                    </Td>
                    <Td />
                    <Td />
                  </Tr>
                ))}
              </Fragment>
            ))}
          </Tbody>
        </Table>
      </CardContent>
    </Card>
  );
};
