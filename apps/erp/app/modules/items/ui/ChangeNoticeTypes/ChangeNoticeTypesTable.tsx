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
import { LuGitPullRequestArrow, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import type { ChangeNoticeType } from "~/modules/items/types";
import { path } from "~/utils/path";

type ChangeNoticeTypesTableProps = {
  data: ChangeNoticeType[];
  count: number;
  infinite: InfiniteOptions;
};

const ChangeNoticeTypesTable = memo(
  ({ data, count, infinite }: ChangeNoticeTypesTableProps) => {
    const [params] = useUrlParams();
    const navigate = useNavigate();
    const { t } = useLingui();
    const permissions = usePermissions();

    const columns = useMemo<ColumnDef<ChangeNoticeType>[]>(() => {
      return [
        {
          accessorKey: "name",
          header: t`Type`,
          cell: ({ row }) => (
            <Hyperlink to={row.original.id}>
              <Enumerable value={row.original.name} />
            </Hyperlink>
          ),
          meta: {
            mobile: "P1",
            icon: <LuGitPullRequestArrow />
          }
        }
      ];
    }, [t]);

    const renderContextMenu = useCallback(
      (row: ChangeNoticeType) => {
        return (
          <>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.edit}
              disabled={
                !permissions.has(Permissions.Parts.ChangeNoticeTypes.Edit)
              }
              onClick={() => {
                navigate(
                  `${path.to.changeNoticeType(row.id)}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<EditIcon />} />
              {t`Edit Type`}
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.delete}
              destructive
              disabled={
                !permissions.has(Permissions.Parts.ChangeNoticeTypes.Full)
              }
              onClick={() => {
                navigate(
                  `${path.to.deleteChangeNoticeType(
                    row.id
                  )}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<LuTrash />} />
              {t`Delete Type`}
            </MenuItem>
          </>
        );
      },
      [navigate, params, permissions, t]
    );

    return (
      <Table<ChangeNoticeType>
        data={data}
        infinite={infinite}
        columns={columns}
        count={count}
        primaryAction={
          permissions.has(Permissions.Parts.ChangeNoticeTypes.Create) && (
            <New
              label={t`Type`}
              to={`${path.to.newChangeNoticeType}?${params.toString()}`}
            />
          )
        }
        renderContextMenu={renderContextMenu}
        title={t`Change Notice Types`}
      />
    );
  }
);

ChangeNoticeTypesTable.displayName = "ChangeNoticeTypesTable";
export default ChangeNoticeTypesTable;
