// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Checkbox,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  EditIcon
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import { LuListChecks, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import type { ChangeNoticeRequiredAction } from "~/modules/items/types";
import { path } from "~/utils/path";

type ChangeNoticeRequiredActionsTableProps = {
  data: ChangeNoticeRequiredAction[];
  count: number;
  infinite: InfiniteOptions;
};

const ChangeNoticeRequiredActionsTable = memo(
  ({ data, count, infinite }: ChangeNoticeRequiredActionsTableProps) => {
    const [params] = useUrlParams();
    const navigate = useNavigate();
    const { t } = useLingui();
    const permissions = usePermissions();

    const columns = useMemo<ColumnDef<ChangeNoticeRequiredAction>[]>(() => {
      return [
        {
          accessorKey: "name",
          header: t`Action`,
          cell: ({ row }) => (
            <Hyperlink to={row.original.id}>
              <Enumerable value={row.original.name} />
            </Hyperlink>
          ),
          meta: {
            mobile: "P1",
            icon: <LuListChecks />
          }
        },
        {
          accessorKey: "active",
          header: t`Active`,
          cell: ({ row }) => {
            const name = row.original.name;
            return (
              <Checkbox
                checked={row.original.active}
                aria-label={t`Active: ${name}`}
              />
            );
          }
        }
      ];
    }, [t]);

    const renderContextMenu = useCallback(
      (row: ChangeNoticeRequiredAction) => {
        return (
          <>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.edit}
              disabled={
                !permissions.has(Permissions.Parts.ChangeNoticeActions.Edit)
              }
              onClick={() => {
                navigate(
                  `${path.to.changeNoticeRequiredAction(
                    row.id
                  )}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<EditIcon />} />
              {t`Edit Action`}
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.delete}
              destructive
              disabled={
                !permissions.has(Permissions.Parts.ChangeNoticeActions.Full)
              }
              onClick={() => {
                navigate(
                  `${path.to.deleteChangeNoticeRequiredAction(
                    row.id
                  )}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<LuTrash />} />
              {t`Delete Action`}
            </MenuItem>
          </>
        );
      },
      [navigate, params, permissions, t]
    );

    return (
      <Table<ChangeNoticeRequiredAction>
        data={data}
        infinite={infinite}
        columns={columns}
        count={count}
        primaryAction={
          permissions.has(Permissions.Parts.ChangeNoticeActions.Create) && (
            <New
              label={t`Action`}
              to={`${path.to.newChangeNoticeRequiredAction}?${params.toString()}`}
            />
          )
        }
        renderContextMenu={renderContextMenu}
        title={t`Change Notice Actions`}
      />
    );
  }
);

ChangeNoticeRequiredActionsTable.displayName =
  "ChangeNoticeRequiredActionsTable";
export default ChangeNoticeRequiredActionsTable;
