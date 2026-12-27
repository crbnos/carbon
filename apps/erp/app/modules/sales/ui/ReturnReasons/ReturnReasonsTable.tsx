// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import {
  Checkbox,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import { LuBookMarked, LuCircleSlash, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import { path } from "~/utils/path";

type ReturnReason = Database["public"]["Tables"]["returnReason"]["Row"];

type ReturnReasonsTableProps = {
  data: ReturnReason[];
  count: number;
  infinite: InfiniteOptions;
};

const ReturnReasonsTable = memo((props: ReturnReasonsTableProps) => {
  const { data, count, infinite } = props;
  const { t } = useLingui();
  const [params] = useUrlParams();
  const navigate = useNavigate();
  const permissions = usePermissions();

  const customColumns = useCustomColumns<ReturnReason>("returnReason");
  const columns = useMemo<ColumnDef<ReturnReason>[]>(() => {
    const defaultColumns: ColumnDef<ReturnReason>[] = [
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
      },
      {
        accessorKey: "inventoryValueZero",
        header: t`Zero Inventory Value`,
        cell: (item) => (
          <Checkbox
            aria-label={t`Zero Inventory Value`}
            isChecked={item.getValue<boolean>()}
          />
        ),
        meta: {
          filter: {
            type: "static",
            options: [
              {
                value: "true",
                label: t`Yes`
              },
              {
                value: "false",
                label: t`No`
              }
            ]
          },
          icon: <LuCircleSlash />
        }
      }
    ];
    return [...defaultColumns, ...customColumns];
  }, [customColumns, t]);

  const renderContextMenu = useCallback(
    (row: ReturnReason) => {
      return (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            onClick={() => {
              navigate(`${path.to.returnReason(row.id)}?${params.toString()}`);
            }}
          >
            <MenuIcon icon={<EditIcon />} />
            <Trans>Edit Reason</Trans>
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={!permissions.has(Permissions.Sales.ReturnReasons.Full)}
            onClick={() => {
              navigate(
                `${path.to.deleteReturnReason(row.id)}?${params.toString()}`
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
    <Table<ReturnReason>
      data={data}
      columns={columns}
      count={count}
      infinite={infinite}
      primaryAction={
        permissions.has(Permissions.Sales.ReturnReasons.Create) && (
          <New
            label={t`Reason`}
            to={`${path.to.newReturnReason}?${params.toString()}`}
          />
        )
      }
      renderContextMenu={renderContextMenu}
      title={t`Return Reasons`}
    />
  );
});

ReturnReasonsTable.displayName = "ReturnReasonsTable";
export default ReturnReasonsTable;
