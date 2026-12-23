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
import { LuCirclePause, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import type { PauseReason } from "~/modules/production/types";
import { path } from "~/utils/path";

type PauseReasonsTableProps = {
  data: PauseReason[];
  count: number;
  infinite: InfiniteOptions;
};

const PauseReasonsTable = memo((props: PauseReasonsTableProps) => {
  const { data, count, infinite } = props;
  const [params] = useUrlParams();
  const { t } = useLingui();
  const navigate = useNavigate();
  const permissions = usePermissions();

  const customColumns = useCustomColumns<PauseReason>("pauseReason");
  const columns = useMemo<ColumnDef<PauseReason>[]>(() => {
    const defaultColumns: ColumnDef<PauseReason>[] = [
      {
        accessorKey: "name",
        header: t`Pause Reason`,
        cell: ({ row }) => (
          <Hyperlink to={row.original.id}>
            <Enumerable value={row.original.name} />
          </Hyperlink>
        ),
        meta: {
          mobile: "P1",
          icon: <LuCirclePause />
        }
      }
    ];
    return [...defaultColumns, ...customColumns];
  }, [customColumns, t]);

  const renderContextMenu = useCallback(
    (row: PauseReason) => {
      return (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            onClick={() => {
              navigate(`${path.to.pauseReason(row.id)}?${params.toString()}`);
            }}
          >
            <MenuIcon icon={<EditIcon />} />
            Edit Pause Reason
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={
              !permissions.has(Permissions.Production.PauseReasons.Full)
            }
            onClick={() => {
              navigate(
                `${path.to.deletePauseReason(row.id)}?${params.toString()}`
              );
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            Delete Pause Reason
          </MenuItem>
        </>
      );
    },
    [navigate, params, permissions]
  );

  return (
    <Table<PauseReason>
      data={data}
      columns={columns}
      count={count}
      infinite={infinite}
      primaryAction={
        permissions.has(Permissions.Production.PauseReasons.Create) && (
          <New
            label={t`Pause Reason`}
            to={`${path.to.newPauseReason}?${params.toString()}`}
          />
        )
      }
      renderContextMenu={renderContextMenu}
      title={t`Pause Reasons`}
    />
  );
});

PauseReasonsTable.displayName = "PauseReasonsTable";
export default PauseReasonsTable;
