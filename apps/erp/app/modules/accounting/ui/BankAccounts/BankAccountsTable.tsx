// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { Button, MENU_ITEM_SHORTCUTS, MenuIcon, MenuItem } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo } from "react";
import {
  LuBookOpen,
  LuBuilding2,
  LuCalendar,
  LuCheck,
  LuCircleDollarSign,
  LuCoins,
  LuFileUp,
  LuHash,
  LuLandmark,
  LuLink,
  LuPencil,
  LuScale
} from "react-icons/lu";
import { Link, useNavigate } from "react-router";
import { DateTime, Hyperlink, New, Table } from "~/components";
import Money from "~/components/Money";
import { usePermissions, useUrlParams } from "~/hooks";
import { bankFeedGate } from "~/modules/accounting/accounting.models";
import type { BankAccount } from "~/modules/accounting/types";
import { useAccountsById } from "~/modules/accounting/ui/Activation/ActivationSteps";
import { path } from "~/utils/path";

export default function BankAccountsTable({ data }: { data: BankAccount[] }) {
  const { t } = useLingui();
  const [params] = useUrlParams();
  const navigate = useNavigate();
  const permissions = usePermissions();
  const canEdit = permissions.has(
    Permissions.Accounting.CompanyBankAccounts.Edit
  );
  const accounts = useAccountsById();
  const rows = useMemo(() => {
    const search = params.get("search")?.trim().toLowerCase();
    const banks = data.map((bank) => {
      const account = accounts.get(bank.glAccountId);
      return {
        ...bank,
        ledger: account ? `${account.number} ${account.name}` : "—"
      };
    });
    if (!search) return banks;
    return banks.filter((row) =>
      [
        row.name,
        row.ledger,
        row.institutionName,
        row.accountNumberLast4,
        row.currencyCode
      ].some((field) => field?.toLowerCase().includes(search))
    );
  }, [accounts, data, params]);

  const columns = useMemo<ColumnDef<(typeof rows)[number]>[]>(
    () => [
      {
        accessorKey: "name",
        header: t`Name`,
        cell: ({ row }) =>
          canEdit && row.original.active ? (
            <Hyperlink
              to={`${path.to.companyBankAccount(row.original.id)}?${params}`}
            >
              {row.original.name}
            </Hyperlink>
          ) : (
            row.original.name
          ),
        meta: { mobile: "P1", icon: <LuLandmark /> }
      },
      {
        accessorKey: "ledger",
        header: t`GL Account`,
        meta: { mobile: "P2", icon: <LuBookOpen /> }
      },
      {
        accessorKey: "currencyCode",
        header: t`Currency`,
        meta: { icon: <LuCoins /> }
      },
      {
        accessorKey: "institutionName",
        header: t`Institution`,
        meta: { icon: <LuBuilding2 /> }
      },
      {
        accessorKey: "accountNumberLast4",
        header: t`Last 4 Digits`,
        meta: { icon: <LuHash /> }
      },
      {
        accessorKey: "openingStatementDate",
        header: t`Opening Statement Date`,
        cell: ({ row }) =>
          row.original.openingStatementDate ? (
            <DateTime
              value={row.original.openingStatementDate}
              variant="date"
            />
          ) : (
            "—"
          ),
        meta: { icon: <LuCalendar /> }
      },
      {
        accessorKey: "openingStatementBalance",
        header: t`Opening Statement Balance`,
        cell: ({ row }) => (
          <Money
            value={row.original.openingStatementBalance}
            currency={row.original.currencyCode}
          />
        ),
        meta: { icon: <LuCircleDollarSign /> }
      },
      {
        accessorKey: "reconciliationRequired",
        header: t`Reconciliation Required`,
        cell: ({ row }) =>
          row.original.reconciliationRequired ? t`Yes` : t`No`,
        meta: { icon: <LuScale /> }
      },
      {
        accessorKey: "active",
        header: t`Active`,
        cell: ({ row }) => (row.original.active ? t`Yes` : t`No`),
        meta: { icon: <LuCheck /> }
      }
    ],
    [canEdit, params, t]
  );

  return (
    <Table
      data={rows}
      count={rows.length}
      columns={columns}
      title={t`Bank Accounts`}
      withPagination={false}
      withSimpleSorting={false}
      primaryAction={
        <>
          {permissions.has(bankFeedGate("view")) && (
            <Button variant="secondary" leftIcon={<LuLink />} asChild>
              <Link to={path.to.bankFeeds}>
                <Trans>Bank Feeds</Trans>
              </Link>
            </Button>
          )}
          {permissions.has(Permissions.Accounting.BankReconciliation.Create) &&
            data.some((bank) => bank.active) && (
              <Button variant="secondary" leftIcon={<LuFileUp />} asChild>
                <Link to={path.to.importBankStatement}>
                  <Trans>Import Statement</Trans>
                </Link>
              </Button>
            )}
          {permissions.has(
            Permissions.Accounting.CompanyBankAccounts.Create
          ) && (
            <New
              label={t`Bank Account`}
              to={`${path.to.newCompanyBankAccount}?${params}`}
            />
          )}
        </>
      }
      renderContextMenu={(row) => (
        <MenuItem
          shortcut={MENU_ITEM_SHORTCUTS.edit}
          disabled={!canEdit || !row.active}
          onClick={() =>
            navigate(`${path.to.companyBankAccount(row.id)}?${params}`)
          }
        >
          <MenuIcon icon={<LuPencil />} />
          <Trans>Edit Bank Account</Trans>
        </MenuItem>
      )}
    />
  );
}
