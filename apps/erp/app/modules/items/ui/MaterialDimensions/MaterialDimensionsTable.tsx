// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Badge,
  Copy,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import {
  LuCircleCheck,
  LuDessert,
  LuKeySquare,
  LuShapes,
  LuTrash
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { useShape } from "~/components/Form/Shape";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import type { MaterialDimension } from "~/modules/items/types";
import { path } from "~/utils/path";

type MaterialDimensionsTableProps = {
  data: MaterialDimension[];
  count: number;
  infinite: InfiniteOptions;
};

const MaterialDimensionsTable = memo(
  ({ data, count, infinite }: MaterialDimensionsTableProps) => {
    const { t } = useLingui();
    const [params] = useUrlParams();
    const navigate = useNavigate();
    const permissions = usePermissions();
    const shapes = useShape();

    const rows = useMemo(() => data, [data]);

    const columns = useMemo<ColumnDef<(typeof rows)[number]>[]>(() => {
      const defaultColumns: ColumnDef<(typeof rows)[number]>[] = [
        {
          accessorKey: "formName",
          header: t`Shape`,
          cell: ({ row }) => <Enumerable value={row.original.formName} />,
          meta: {
            mobile: "P2",
            icon: <LuShapes />,
            filter: {
              type: "static",
              options: shapes.map((shape) => ({
                label: <Enumerable value={shape.label} />,
                value: shape.label
              }))
            }
          }
        },
        {
          accessorKey: "name",
          header: t`Dimension`,
          cell: ({ row }) =>
            row.original.companyId === null ? (
              row.original.name
            ) : (
              <Hyperlink
                to={`${path.to.materialDimension(
                  row.original.id!
                )}?${params.toString()}`}
              >
                {row.original.name}
              </Hyperlink>
            ),
          meta: {
            mobile: "P1",
            icon: <LuDessert />
          }
        },
        {
          accessorKey: "id",
          header: t`ID`,
          cell: ({ row }) => (
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs">{row.original.id}</span>
              <Copy text={row.original.id!} />
            </div>
          ),
          meta: {
            icon: <LuKeySquare />
          }
        },
        {
          accessorKey: "companyId",
          header: t`Standard`,
          cell: ({ row }) => {
            return row.original.companyId === null ? (
              <Badge variant="outline">
                <Trans>Standard</Trans>
              </Badge>
            ) : (
              <Badge variant="blue">
                <Trans>Custom</Trans>
              </Badge>
            );
          },
          meta: {
            icon: <LuCircleCheck />
          }
        }
      ];
      return [...defaultColumns];
    }, [params, shapes, t]);

    const renderContextMenu = useCallback(
      (row: (typeof rows)[number]) => {
        return (
          <>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.edit}
              disabled={
                !permissions.has(Permissions.Parts.Dimensions.Edit) ||
                row.companyId === null
              }
              onClick={() => {
                navigate(
                  `${path.to.materialDimension(row.id!)}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<EditIcon />} />
              <Trans>Edit Material Dimension</Trans>
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.delete}
              disabled={
                !permissions.has(Permissions.Parts.Dimensions.Full) ||
                row.companyId === null
              }
              destructive
              onClick={() => {
                navigate(
                  `${path.to.deleteMaterialDimension(
                    row.id!
                  )}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<LuTrash />} />
              <Trans>Delete Material Dimension</Trans>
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
            table: "materialDimension" as const,
            label: t`Material Dimensions`
          }
        ]}
        primaryAction={
          permissions.has(Permissions.Parts.Dimensions.Create) && (
            <New
              label={t`Material Dimension`}
              to={`${path.to.newMaterialDimension}?${params.toString()}`}
            />
          )
        }
        renderContextMenu={renderContextMenu}
        title={t`Material Dimensions`}
      />
    );
  }
);

MaterialDimensionsTable.displayName = "MaterialDimensionsTable";
export default MaterialDimensionsTable;
