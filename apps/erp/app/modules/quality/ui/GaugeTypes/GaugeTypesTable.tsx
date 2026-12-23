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
import { LuCircleGauge, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import type { GaugeType } from "~/modules/quality/types";
import { path } from "~/utils/path";

type GaugeTypesTableProps = {
  data: GaugeType[];
  count: number;
  infinite: InfiniteOptions;
};

const GaugeTypesTable = memo((props: GaugeTypesTableProps) => {
  const { data, count, infinite } = props;
  const [params] = useUrlParams();
  const navigate = useNavigate();
  const { t } = useLingui();
  const permissions = usePermissions();

  const customColumns = useCustomColumns<GaugeType>("gaugeType");

  const columns = useMemo<ColumnDef<GaugeType>[]>(() => {
    const defaultColumns: ColumnDef<GaugeType>[] = [
      {
        accessorKey: "name",
        header: t`Gauge Type`,
        cell: ({ row }) => (
          <Hyperlink to={row.original.id}>
            <Enumerable value={row.original.name} />
          </Hyperlink>
        ),
        meta: {
          mobile: "P1",
          icon: <LuCircleGauge />
        }
      }
    ];
    return [...defaultColumns, ...customColumns];
  }, [customColumns, t]);

  const renderContextMenu = useCallback(
    (row: GaugeType) => {
      return (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            onClick={() => {
              navigate(`${path.to.gaugeType(row.id)}?${params.toString()}`);
            }}
          >
            <MenuIcon icon={<EditIcon />} />
            Edit Type
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={!permissions.has(Permissions.Quality.GaugeTypes.Full)}
            onClick={() => {
              navigate(
                `${path.to.deleteGaugeType(row.id)}?${params.toString()}`
              );
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            Delete Type
          </MenuItem>
        </>
      );
    },
    [navigate, params, permissions]
  );

  return (
    <Table<GaugeType>
      data={data}
      infinite={infinite}
      columns={columns}
      count={count}
      primaryAction={
        permissions.has(Permissions.Quality.GaugeTypes.Create) && (
          <New
            label={t`Gauge Type`}
            to={`${path.to.newGaugeType}?${params.toString()}`}
          />
        )
      }
      renderContextMenu={renderContextMenu}
      title={t`Gauge Types`}
    />
  );
});

GaugeTypesTable.displayName = "GaugeTypesTable";
export default GaugeTypesTable;
