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
  LuGlassWater,
  LuKeySquare,
  LuTrash
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { useSubstance } from "~/components/Form/Substance";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import type { MaterialFinish } from "~/modules/items/types";
import { path } from "~/utils/path";

type MaterialFinishesTableProps = {
  data: MaterialFinish[];
  count: number;
  infinite: InfiniteOptions;
};

const MaterialFinishesTable = memo(
  ({ data, count, infinite }: MaterialFinishesTableProps) => {
    const { t } = useLingui();
    const [params] = useUrlParams();
    const navigate = useNavigate();
    const permissions = usePermissions();
    const substances = useSubstance();

    const rows = useMemo(() => data, [data]);

    const columns = useMemo<ColumnDef<(typeof rows)[number]>[]>(() => {
      const defaultColumns: ColumnDef<(typeof rows)[number]>[] = [
        {
          accessorKey: "substanceName",
          header: t`Substance`,
          cell: ({ row }) => <Enumerable value={row.original.substanceName} />,
          meta: {
            mobile: "P2",
            icon: <LuGlassWater />,
            filter: {
              type: "static",
              options: substances.map((substance) => ({
                label: <Enumerable value={substance.label} />,
                value: substance.label
              }))
            }
          }
        },
        {
          accessorKey: "name",
          header: t`Finish`,
          cell: ({ row }) =>
            row.original.companyId === null ? (
              row.original.name
            ) : (
              <Hyperlink
                to={`${path.to.materialFinish(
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
    }, [params, substances, t]);

    const renderContextMenu = useCallback(
      (row: (typeof rows)[number]) => {
        return (
          <>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.edit}
              disabled={
                !permissions.has(Permissions.Parts.Finishes.Edit) ||
                row.companyId === null
              }
              onClick={() => {
                navigate(
                  `${path.to.materialFinish(row.id!)}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<EditIcon />} />
              <Trans>Edit Material Finish</Trans>
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.delete}
              disabled={
                !permissions.has(Permissions.Parts.Finishes.Full) ||
                row.companyId === null
              }
              destructive
              onClick={() => {
                navigate(
                  `${path.to.deleteMaterialFinish(
                    row.id!
                  )}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<LuTrash />} />
              <Trans>Delete Material Finish</Trans>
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
            table: "materialFinish" as const,
            label: t`Material Finishes`
          }
        ]}
        primaryAction={
          permissions.has(Permissions.Parts.Finishes.Create) && (
            <New
              label={t`Material Finish`}
              to={`${path.to.newMaterialFinish}?${params.toString()}`}
            />
          )
        }
        renderContextMenu={renderContextMenu}
        title={t`Material Finishes`}
      />
    );
  }
);

MaterialFinishesTable.displayName = "MaterialFinishesTable";
export default MaterialFinishesTable;
