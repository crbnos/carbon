// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { MENU_ITEM_SHORTCUTS, MenuIcon, MenuItem, Status } from "@carbon/react";
import { formatPeriodLabel } from "@carbon/utils/accounting";
import { PERIOD_CLOSE_STATUS_COLOR_MAP } from "@carbon/utils/status-colors";
import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import type { ReactNode } from "react";
import { memo, useCallback, useMemo } from "react";
import {
  LuCalendar,
  LuCalendarCheck,
  LuCircleCheck,
  LuLockKeyhole,
  LuToggleLeft,
  LuTrash
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { DateTime, Hyperlink, Table } from "~/components";
import { usePermissions } from "~/hooks";
import { periodCloseStatuses } from "~/modules/accounting/accounting.models";
import type {
  AccountingPeriodListItem,
  PeriodCloseStatus
} from "~/modules/accounting/types";
import { path } from "~/utils/path";

type PeriodsTableProps = {
  data: AccountingPeriodListItem[];
  count: number;
  primaryAction?: ReactNode;
};

const STATUS_COLOR = {
  Active: "green",
  Inactive: "red"
} as const;

const periodLabel = (period: AccountingPeriodListItem) =>
  formatPeriodLabel(period.startDate);

const PeriodsTable = memo(
  ({ data, count, primaryAction }: PeriodsTableProps) => {
    const { t } = useLingui();
    const navigate = useNavigate();
    const permissions = usePermissions();

    const columns = useMemo<ColumnDef<AccountingPeriodListItem>[]>(() => {
      const statusLabels: Record<AccountingPeriodListItem["status"], string> = {
        Active: t`Active`,
        Inactive: t`Inactive`
      };
      const closeStatusLabels: Record<PeriodCloseStatus, string> = {
        Open: t`Open`,
        Locked: t`Locked`,
        Closed: t`Closed`
      };

      return [
        {
          id: "period",
          header: t`Period`,
          cell: ({ row }) => (
            <Hyperlink to={path.to.accountingPeriodClose(row.original.id)}>
              {periodLabel(row.original)}
            </Hyperlink>
          ),
          meta: {
            mobile: "P1",
            icon: <LuCalendarCheck />,
            exportValue: (row) => periodLabel(row)
          }
        },
        {
          accessorKey: "startDate",
          header: t`Start Date`,
          cell: ({ row }) => (
            <DateTime value={row.original.startDate} variant="date" />
          ),
          meta: {
            mobile: "P3",
            icon: <LuCalendar />
          }
        },
        {
          accessorKey: "endDate",
          header: t`End Date`,
          cell: ({ row }) => (
            <DateTime value={row.original.endDate} variant="date" />
          ),
          meta: {
            icon: <LuCalendar />
          }
        },
        {
          accessorKey: "status",
          header: t`Status`,
          cell: ({ row }) => (
            <Status color={STATUS_COLOR[row.original.status]}>
              {statusLabels[row.original.status]}
            </Status>
          ),
          meta: {
            mobile: "P2",
            filter: {
              type: "static",
              options: (["Active", "Inactive"] as const).map((v) => ({
                label: (
                  <Status color={STATUS_COLOR[v]}>{statusLabels[v]}</Status>
                ),
                value: v
              }))
            },
            icon: <LuToggleLeft />
          }
        },
        {
          accessorKey: "closeStatus",
          header: t`Close Status`,
          cell: ({ row }) => (
            <Status
              color={
                PERIOD_CLOSE_STATUS_COLOR_MAP[row.original.closeStatus] ??
                "gray"
              }
            >
              {closeStatusLabels[row.original.closeStatus]}
            </Status>
          ),
          meta: {
            mobile: "P2",
            filter: {
              type: "static",
              options: periodCloseStatuses.map((v) => ({
                label: (
                  <Status color={PERIOD_CLOSE_STATUS_COLOR_MAP[v] ?? "gray"}>
                    {closeStatusLabels[v]}
                  </Status>
                ),
                value: v
              }))
            },
            icon: <LuLockKeyhole />
          }
        }
      ];
    }, [t]);

    const renderContextMenu = useCallback(
      (row: AccountingPeriodListItem) => (
        <>
          <MenuItem
            shortcut={
              row.closeStatus === "Closed"
                ? MENU_ITEM_SHORTCUTS.view
                : undefined
            }
            disabled={
              !permissions.has(Permissions.Accounting.AccountingPeriods.View)
            }
            onClick={() => navigate(path.to.accountingPeriodClose(row.id))}
          >
            <MenuIcon icon={<LuCircleCheck />} />
            {row.closeStatus === "Closed" ? t`View Period` : t`Close Period`}
          </MenuItem>
          {row.closeStatus === "Open" &&
            permissions.has(Permissions.Accounting.AccountingPeriods.Full) && (
              <MenuItem
                shortcut={MENU_ITEM_SHORTCUTS.delete}
                destructive
                onClick={() => navigate(path.to.accountingPeriodDelete(row.id))}
              >
                <MenuIcon icon={<LuTrash />} />
                {t`Delete Period`}
              </MenuItem>
            )}
        </>
      ),
      [navigate, permissions, t]
    );

    return (
      <Table<AccountingPeriodListItem>
        data={data}
        columns={columns}
        count={count}
        primaryAction={primaryAction}
        renderContextMenu={renderContextMenu}
        title={t`Accounting Periods`}
      />
    );
  }
);

PeriodsTable.displayName = "PeriodsTable";
export default PeriodsTable;
