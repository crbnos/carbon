// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Badge,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import { LuBookMarked, LuBoxes, LuShapes, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import { dimensionEntityTypes } from "~/modules/accounting/accounting.models";
import type { Dimension } from "~/modules/accounting/types";
import { path } from "~/utils/path";
import { dimensionEntityTypeLabels } from "./entityTypeLabels";

type DimensionsTableProps = {
  data: Dimension[];
  count: number;
  infinite: InfiniteOptions;
};

const DimensionsTable = memo((props: DimensionsTableProps) => {
  const { data, count, infinite } = props;
  const { t } = useLingui();
  const [params] = useUrlParams();
  const navigate = useNavigate();
  const permissions = usePermissions();

  const columns = useMemo<ColumnDef<Dimension>[]>(() => {
    const defaultColumns: ColumnDef<Dimension>[] = [
      {
        accessorKey: "name",
        header: t`Name`,
        cell: ({ row }) => (
          <Hyperlink to={`${row.original.id}?${params.toString()}`}>
            {row.original.name}
          </Hyperlink>
        ),
        meta: {
          mobile: "P1",
          icon: <LuBookMarked />
        }
      },
      {
        accessorKey: "entityType",
        header: t`Entity Type`,
        cell: ({ row }) => (
          <Enumerable
            value={t(dimensionEntityTypeLabels[row.original.entityType])}
          />
        ),
        meta: {
          mobile: "P3",
          exportValue: (row) => t(dimensionEntityTypeLabels[row.entityType]),
          filter: {
            type: "static",
            options: dimensionEntityTypes.map((v) => ({
              label: <Enumerable value={t(dimensionEntityTypeLabels[v])} />,
              value: v
            }))
          },
          icon: <LuBoxes />
        }
      },
      {
        id: "valuesCount",
        header: t`Values`,
        cell: ({ row }) => {
          if (row.original.entityType === "Custom") {
            const values =
              row.original.dimensionValue?.map((v) => v.name) ?? [];
            if (values.length === 0) return 0;

            const displayValues = values.slice(0, 3);
            const remainingCount = values.length - 3;

            return (
              <div className="max-w-[320px] truncate">
                {displayValues.join(", ")}
                {remainingCount > 0 && ` +${remainingCount}`}
              </div>
            );
          }
          return (
            <Badge variant="gray">
              <Trans>Inherited</Trans>
            </Badge>
          );
        },
        meta: {
          mobile: "P2",
          icon: <LuShapes />
        }
      }
    ];
    return defaultColumns;
  }, [params, t]);

  const renderContextMenu = useCallback(
    (row: Dimension) => {
      return (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            disabled={!permissions.has(Permissions.Accounting.Dimensions.Edit)}
            onClick={() => {
              navigate(`${path.to.dimension(row.id)}?${params.toString()}`);
            }}
          >
            <MenuIcon icon={<EditIcon />} />
            <Trans>Edit Dimension</Trans>
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            disabled={!permissions.has(Permissions.Accounting.Dimensions.Full)}
            onClick={() => {
              navigate(
                `${path.to.deleteDimension(row.id)}?${params.toString()}`
              );
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            <Trans>Delete Dimension</Trans>
          </MenuItem>
        </>
      );
    },
    [navigate, params, permissions]
  );

  return (
    <Table<Dimension>
      infinite={infinite}
      data={data}
      columns={columns}
      count={count}
      primaryAction={
        permissions.has(Permissions.Accounting.Dimensions.Create) && (
          <New label={t`Dimension`} to={`new?${params.toString()}`} />
        )
      }
      renderContextMenu={renderContextMenu}
      title={t`Dimensions`}
    />
  );
});

DimensionsTable.displayName = "DimensionsTable";
export default DimensionsTable;
