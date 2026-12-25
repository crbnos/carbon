// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo } from "react";
import {
  LuCalendar,
  LuHash,
  LuLandmark,
  LuCircleDollarSign,
  LuStar
} from "react-icons/lu";
import { DateTime, Hyperlink, New, Table } from "~/components";
import Money from "~/components/Money";
import { useBaseCurrency, usePermissions, useUrlParams } from "~/hooks";
import type { getBankReconciliations } from "~/modules/accounting/accounting.service";
import { path } from "~/utils/path";
import BankReconciliationStatus from "./BankReconciliationStatus";

type Row = Awaited<ReturnType<typeof getBankReconciliations>>[number] & {
  bankName: string;
};

export default function BankReconciliationsTable({ data }: { data: Row[] }) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const canReadLedger = permissions.has(
    Permissions.Accounting.JournalEntries.View
  );
  const currency = useBaseCurrency();
  const [params] = useUrlParams();
  const bankId = params.get("bankAccountId");
  const search = params.get("search")?.trim().toLowerCase();
  const rows = useMemo(
    () =>
      data.filter(
        (row) =>
          (!bankId || bankId === row.bankAccountId) &&
          (!search ||
            [
              row.reconciliationId,
              row.bankName,
              row.status,
              row.statementDate
            ].some((value) => value.toLowerCase().includes(search)))
      ),
    [data, bankId, search]
  );

  const columns = useMemo<ColumnDef<Row>[]>(
    () => [
      {
        accessorKey: "reconciliationId",
        header: t`Reconciliation ID`,
        cell: ({ row }) =>
          canReadLedger ? (
            <Hyperlink
              to={path.to.bankReconciliation(
                row.original.id,
                row.original.bankAccountId
              )}
            >
              {row.original.reconciliationId}
            </Hyperlink>
          ) : (
            row.original.reconciliationId
          ),
        meta: { mobile: "P1", icon: <LuHash /> }
      },
      {
        accessorKey: "bankName",
        header: t`Bank Account`,
        meta: { mobile: "P2", icon: <LuLandmark /> }
      },
      {
        accessorKey: "statementDate",
        header: t`Statement Date`,
        cell: ({ row }) => (
          <DateTime value={row.original.statementDate} variant="date" />
        ),
        meta: { mobile: "P3", icon: <LuCalendar /> }
      },
      {
        accessorKey: "status",
        header: t`Status`,
        cell: ({ row }) => (
          <BankReconciliationStatus status={row.original.status} />
        ),
        meta: { mobile: "P2", icon: <LuStar /> }
      },
      {
        accessorKey: "beginningBalance",
        header: t`Beginning Balance`,
        cell: ({ row }) => (
          <Money value={row.original.beginningBalance} currency={currency} />
        ),
        meta: { icon: <LuCircleDollarSign /> }
      },
      {
        accessorKey: "endingStatementBalance",
        header: t`Ending Statement Balance`,
        cell: ({ row }) => (
          <Money
            value={row.original.endingStatementBalance}
            currency={currency}
          />
        ),
        meta: { icon: <LuCircleDollarSign /> }
      }
    ],
    [t, canReadLedger, currency]
  );
  return (
    <Table
      data={rows}
      count={rows.length}
      columns={columns}
      title={t`Bank Reconciliations`}
      withPagination={false}
      withSimpleSorting={false}
      primaryAction={
        canReadLedger &&
        permissions.has(Permissions.Accounting.BankReconciliation.Create) && (
          <New
            label={t`Bank Reconciliation`}
            to={`${path.to.newBankReconciliation}?${params}`}
          />
        )
      }
    />
  );
}
