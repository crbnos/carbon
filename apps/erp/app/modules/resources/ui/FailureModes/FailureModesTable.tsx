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
import { LuCircleAlert, LuShapes, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import { maintenanceFailureModeType } from "~/modules/resources/resources.models";
import type { FailureMode } from "~/modules/resources/types";
import { path } from "~/utils/path";

type FailureModesTableProps = {
  data: FailureMode[];
  count: number;
  infinite: InfiniteOptions;
};

const FailureModesTable = memo((props: FailureModesTableProps) => {
  const { data, count, infinite } = props;
  const { t } = useLingui();
  const [params] = useUrlParams();
  const navigate = useNavigate();
  const permissions = usePermissions();

  const columns = useMemo<ColumnDef<FailureMode>[]>(() => {
    const defaultColumns: ColumnDef<FailureMode>[] = [
      {
        accessorKey: "name",
        header: t`Failure Mode`,
        cell: ({ row }) => (
          <Hyperlink to={row.original.id}>
            <Enumerable value={row.original.name} />
          </Hyperlink>
        ),
        meta: {
          mobile: "P1",
          icon: <LuCircleAlert />
        }
      },
      {
        accessorKey: "type",
        header: t`Type`,
        cell: ({ row }) => <Enumerable value={row.original.type} />,
        meta: {
          mobile: "P3",
          icon: <LuShapes />,
          filter: {
            type: "static",
            options: maintenanceFailureModeType.map((type) => ({
              label: <Enumerable value={type} />,
              value: type
            }))
          }
        }
      }
    ];
    return [...defaultColumns];
  }, [t]);

  const renderContextMenu = useCallback(
    (row: FailureMode) => {
      return (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            onClick={() => {
              navigate(`${path.to.failureMode(row.id)}?${params.toString()}`);
            }}
          >
            <MenuIcon icon={<EditIcon />} />
            <Trans>Edit Failure Mode</Trans>
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={!permissions.has(Permissions.Resources.FailureModes.Full)}
            onClick={() => {
              navigate(
                `${path.to.deleteFailureMode(row.id)}?${params.toString()}`
              );
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            <Trans>Delete Failure Mode</Trans>
          </MenuItem>
        </>
      );
    },
    [navigate, params, permissions]
  );

  return (
    <Table<FailureMode>
      data={data}
      infinite={infinite}
      columns={columns}
      count={count}
      primaryAction={
        permissions.has(Permissions.Resources.FailureModes.Create) && (
          <New
            label={t`Failure Mode`}
            to={`${path.to.newFailureMode}?${params.toString()}`}
          />
        )
      }
      renderContextMenu={renderContextMenu}
      title={t`Failure Modes`}
    />
  );
});

FailureModesTable.displayName = "FailureModesTable";
export default FailureModesTable;
