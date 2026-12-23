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
import { LuBookMarked, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import type { NoQuoteReason } from "~/modules/sales/types";
import { path } from "~/utils/path";

type NoQuoteReasonsTableProps = {
  data: NoQuoteReason[];
  count: number;
  infinite: InfiniteOptions;
};

const NoQuoteReasonsTable = memo(
  ({ data, count, infinite }: NoQuoteReasonsTableProps) => {
    const { t } = useLingui();
    const [params] = useUrlParams();
    const navigate = useNavigate();
    const permissions = usePermissions();

    const customColumns = useCustomColumns<NoQuoteReason>("noQuoteReason");
    const columns = useMemo<ColumnDef<NoQuoteReason>[]>(() => {
      const defaultColumns: ColumnDef<NoQuoteReason>[] = [
        {
          accessorKey: "name",
          header: t`Reason`,
          cell: ({ row }) => (
            <Hyperlink to={row.original.id}>
              <Enumerable value={row.original.name} />
            </Hyperlink>
          ),
          meta: {
            mobile: "P1",
            icon: <LuBookMarked />
          }
        }
      ];
      return [...defaultColumns, ...customColumns];
    }, [customColumns, t]);

    const renderContextMenu = useCallback(
      (row: NoQuoteReason) => {
        return (
          <>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.edit}
              onClick={() => {
                navigate(
                  `${path.to.noQuoteReason(row.id)}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<EditIcon />} />
              <Trans>Edit Reason</Trans>
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.delete}
              destructive
              disabled={!permissions.has(Permissions.Sales.NoQuoteReasons.Full)}
              onClick={() => {
                navigate(
                  `${path.to.deleteNoQuoteReason(row.id)}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<LuTrash />} />
              <Trans>Delete Reason</Trans>
            </MenuItem>
          </>
        );
      },
      [navigate, params, permissions]
    );

    return (
      <Table<NoQuoteReason>
        data={data}
        columns={columns}
        count={count}
        infinite={infinite}
        primaryAction={
          permissions.has(Permissions.Sales.NoQuoteReasons.Create) && (
            <New
              label={t`Reason`}
              to={`${path.to.newNoQuoteReason}?${params.toString()}`}
            />
          )
        }
        renderContextMenu={renderContextMenu}
        title={t`Reasons`}
      />
    );
  }
);

NoQuoteReasonsTable.displayName = "NoQuoteReasonsTable";
export default NoQuoteReasonsTable;
