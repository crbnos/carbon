// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  HelpCallReasonIcon,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import {
  LuBell,
  LuHand,
  LuPencil,
  LuToggleRight,
  LuTrash,
  LuZap
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import { path } from "~/utils/path";
import type { HelpCallReason } from "../../types";

type HelpCallReasonsTableProps = {
  data: HelpCallReason[];
  count: number;
  infinite: InfiniteOptions;
};

const HelpCallReasonsTable = memo((props: HelpCallReasonsTableProps) => {
  const { data, count, infinite } = props;
  const [params] = useUrlParams();
  const { t } = useLingui();
  const navigate = useNavigate();
  const permissions = usePermissions();

  const columns = useMemo<ColumnDef<HelpCallReason>[]>(
    () => [
      {
        accessorKey: "name",
        header: t`Help Call Reason`,
        // The tile the MES help sheet shows, not a hashed badge colour.
        cell: ({ row }) => (
          <Hyperlink to={row.original.id}>
            <span className="flex items-center gap-2">
              <HelpCallReasonIcon
                icon={row.original.icon}
                color={row.original.color}
                action={row.original.action}
              />
              {row.original.name}
            </span>
          </Hyperlink>
        ),
        meta: { mobile: "P1", icon: <LuHand /> }
      },
      {
        accessorKey: "action",
        header: t`Action`,
        cell: ({ row }) => <Enumerable value={row.original.action} />,
        meta: { icon: <LuZap /> }
      },
      {
        id: "notifyGroups",
        header: t`Notify groups`,
        cell: ({ row }) => row.original.notifyGroupIds?.length ?? 0,
        meta: { icon: <LuBell /> }
      },
      {
        accessorKey: "active",
        header: t`Active`,
        cell: ({ row }) =>
          row.original.active ? (
            <Badge variant="green">{t`Active`}</Badge>
          ) : (
            <Badge variant="gray">{t`Inactive`}</Badge>
          ),
        meta: { icon: <LuToggleRight /> }
      }
    ],
    [t]
  );

  const renderContextMenu = useCallback(
    (row: HelpCallReason) => (
      <>
        <MenuItem
          shortcut={MENU_ITEM_SHORTCUTS.edit}
          onClick={() => {
            navigate(`${path.to.helpCallReason(row.id)}?${params.toString()}`);
          }}
        >
          <MenuIcon icon={<LuPencil />} />
          {t`Edit Help Call Reason`}
        </MenuItem>
        <MenuItem
          shortcut={MENU_ITEM_SHORTCUTS.delete}
          destructive
          disabled={!permissions.has({ "production.helpCallReasons": "Full" })}
          onClick={() => {
            navigate(
              `${path.to.deleteHelpCallReason(row.id)}?${params.toString()}`
            );
          }}
        >
          <MenuIcon icon={<LuTrash />} />
          {t`Delete Help Call Reason`}
        </MenuItem>
      </>
    ),
    [navigate, params, permissions, t]
  );

  return (
    <Table<HelpCallReason>
      data={data}
      columns={columns}
      count={count}
      infinite={infinite}
      primaryAction={
        permissions.has({ "production.helpCallReasons": "Create" }) && (
          <New
            label={t`Help Call Reason`}
            to={`${path.to.newHelpCallReason}?${params.toString()}`}
          />
        )
      }
      renderContextMenu={renderContextMenu}
      title={t`Help Call Reasons`}
    />
  );
});

HelpCallReasonsTable.displayName = "HelpCallReasonsTable";
export default HelpCallReasonsTable;
