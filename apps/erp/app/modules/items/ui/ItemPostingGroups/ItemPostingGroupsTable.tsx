// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import { LuTrash } from "react-icons/lu";
import { Link, useNavigate } from "react-router";
import { New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import type { ItemPostingGroup } from "~/modules/items/types";
import { path } from "~/utils/path";

type ItemGroupsTableProps = {
  data: ItemPostingGroup[];
  count: number;
  infinite: InfiniteOptions;
};

const ItemGroupsTable = memo((props: ItemGroupsTableProps) => {
  const { data, count, infinite } = props;
  const [params] = useUrlParams();
  const navigate = useNavigate();
  const { t } = useLingui();
  const permissions = usePermissions();

  const rows = useMemo(() => data, [data]);
  const customColumns = useCustomColumns<ItemPostingGroup>("itemGroup");

  const columns = useMemo<ColumnDef<(typeof rows)[number]>[]>(() => {
    const defaultColumns: ColumnDef<(typeof rows)[number]>[] = [
      {
        accessorKey: "name",
        header: t`Name`,
        cell: ({ row }) => (
          <Link
            to={`${path.to.itemPostingGroup(row.original.id)}?${params.toString()}`}
            className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Enumerable value={row.original.name} className="cursor-pointer" />
          </Link>
        ),
        meta: { mobile: "P1" }
      },
      {
        accessorKey: "description",
        header: t`Description`,
        cell: (item) => item.getValue(),
        meta: { mobile: "P3" }
      }
    ];
    return [...defaultColumns, ...customColumns];
  }, [params, customColumns, t]);

  const renderContextMenu = useCallback(
    (row: (typeof rows)[number]) => {
      return (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            disabled={!permissions.has(Permissions.Parts.ItemGroups.Edit)}
            onClick={() => {
              navigate(
                `${path.to.itemPostingGroup(row.id)}?${params.toString()}`
              );
            }}
          >
            <MenuIcon icon={<EditIcon />} />
            <Trans>Edit Item Group</Trans>
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={!permissions.has(Permissions.Parts.ItemGroups.Full)}
            onClick={() => {
              navigate(
                `${path.to.deleteItemPostingGroup(row.id)}?${params.toString()}`
              );
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            <Trans>Delete Item Group</Trans>
          </MenuItem>
        </>
      );
    },
    [navigate, params, permissions]
  );

  return (
    <Table<(typeof rows)[number]>
      data={data}
      infinite={infinite}
      columns={columns}
      count={count}
      importCSV={[
        {
          table: "itemPostingGroup" as const,
          label: t`Item Groups`
        }
      ]}
      primaryAction={
        permissions.has(Permissions.Parts.ItemGroups.Create) && (
          <New
            label={t`Group`}
            to={`${path.to.newItemPostingGroup}?${params.toString()}`}
          />
        )
      }
      renderContextMenu={renderContextMenu}
      title={t`Item Groups`}
    />
  );
});

ItemGroupsTable.displayName = "ItemGroupsTable";
export default ItemGroupsTable;
