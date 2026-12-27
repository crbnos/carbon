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
import { LuOctagonX, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import type { IssueType } from "~/modules/quality/types";
import { path } from "~/utils/path";

type IssueTypesTableProps = {
  data: IssueType[];
  count: number;
  infinite: InfiniteOptions;
};

const IssueTypesTable = memo((props: IssueTypesTableProps) => {
  const { data, count, infinite } = props;
  const [params] = useUrlParams();
  const navigate = useNavigate();
  const { t } = useLingui();
  const permissions = usePermissions();

  const customColumns = useCustomColumns<IssueType>("nonConformanceType");

  const columns = useMemo<ColumnDef<IssueType>[]>(() => {
    const defaultColumns: ColumnDef<IssueType>[] = [
      {
        accessorKey: "name",
        header: t`Issue Type`,
        cell: ({ row }) => (
          <Hyperlink to={row.original.id}>
            <Enumerable value={row.original.name} />
          </Hyperlink>
        ),
        meta: {
          mobile: "P1",
          icon: <LuOctagonX />
        }
      }
    ];
    return [...defaultColumns, ...customColumns];
  }, [customColumns, t]);

  const renderContextMenu = useCallback(
    (row: IssueType) => {
      return (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            onClick={() => {
              navigate(`${path.to.issueType(row.id)}?${params.toString()}`);
            }}
          >
            <MenuIcon icon={<EditIcon />} />
            Edit Type
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={!permissions.has(Permissions.Quality.IssueTypes.Full)}
            onClick={() => {
              navigate(
                `${path.to.deleteIssueType(row.id)}?${params.toString()}`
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
    <Table<IssueType>
      data={data}
      infinite={infinite}
      columns={columns}
      count={count}
      primaryAction={
        permissions.has(Permissions.Quality.IssueTypes.Create) && (
          <New
            label={t`Issue Type`}
            to={`${path.to.newIssueType}?${params.toString()}`}
          />
        )
      }
      renderContextMenu={renderContextMenu}
      title={t`Issue Types`}
    />
  );
});

IssueTypesTable.displayName = "IssueTypesTable";
export default IssueTypesTable;
