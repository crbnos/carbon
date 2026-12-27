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
import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import { LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import type { ScrapReason } from "~/modules/production/types";
import { path } from "~/utils/path";

type ScrapReasonsTableProps = {
  data: ScrapReason[];
  count: number;
  infinite: InfiniteOptions;
};

const ScrapReasonsTable = memo((props: ScrapReasonsTableProps) => {
  const { data, count, infinite } = props;
  const [params] = useUrlParams();
  const { t } = useLingui();
  const navigate = useNavigate();
  const permissions = usePermissions();

  const customColumns = useCustomColumns<ScrapReason>("scrapReason");
  const columns = useMemo<ColumnDef<ScrapReason>[]>(() => {
    const defaultColumns: ColumnDef<ScrapReason>[] = [
      {
        accessorKey: "name",
        header: t`Scrap Reason`,
        cell: ({ row }) => (
          <Hyperlink to={row.original.id}>
            <Enumerable value={row.original.name} />
          </Hyperlink>
        ),
        meta: {
          mobile: "P1",
          icon: <LuTrash />
        }
      }
    ];
    return [...defaultColumns, ...customColumns];
  }, [customColumns, t]);

  const renderContextMenu = useCallback(
    (row: ScrapReason) => {
      return (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            onClick={() => {
              navigate(`${path.to.scrapReason(row.id)}?${params.toString()}`);
            }}
          >
            <MenuIcon icon={<EditIcon />} />
            Edit Scrap Reason
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={
              !permissions.has(Permissions.Production.ScrapReasons.Full)
            }
            onClick={() => {
              navigate(
                `${path.to.deleteScrapReason(row.id)}?${params.toString()}`
              );
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            Delete Scrap Reason
          </MenuItem>
        </>
      );
    },
    [navigate, params, permissions]
  );

  return (
    <Table<ScrapReason>
      data={data}
      columns={columns}
      count={count}
      infinite={infinite}
      importCSV={[
        {
          table: "scrapReason" as const,
          label: t`Scrap Reasons`
        }
      ]}
      primaryAction={
        permissions.has(Permissions.Production.ScrapReasons.Create) && (
          <New
            label={t`Scrap Reason`}
            to={`${path.to.newScrapReason}?${params.toString()}`}
          />
        )
      }
      renderContextMenu={renderContextMenu}
      title={t`Scrap Reasons`}
    />
  );
});

ScrapReasonsTable.displayName = "ScrapReasonsTable";
export default ScrapReasonsTable;
