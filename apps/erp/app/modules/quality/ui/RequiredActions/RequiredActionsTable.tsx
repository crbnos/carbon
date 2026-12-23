// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Checkbox,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  useDisclosure,
  EditIcon
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { LuSquareCheck, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { ConfirmDelete } from "~/components/Modals";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import type { RequiredAction } from "~/modules/quality/types";
import { path } from "~/utils/path";

type RequiredActionsTableProps = {
  data: RequiredAction[];
  count: number;
  infinite: InfiniteOptions;
};

const RequiredActionsTable = memo(
  ({ data, count, infinite }: RequiredActionsTableProps) => {
    const [params] = useUrlParams();
    const navigate = useNavigate();
    const { t } = useLingui();
    const permissions = usePermissions();
    const deleteDisclosure = useDisclosure();
    const [selectedRequiredAction, setSelectedRequiredAction] =
      useState<RequiredAction | null>(null);

    const columns = useMemo<ColumnDef<RequiredAction>[]>(() => {
      const defaultColumns: ColumnDef<RequiredAction>[] = [
        {
          accessorKey: "name",
          header: t`Required Action`,
          cell: ({ row }) => (
            <Hyperlink to={row.original.id}>
              <Enumerable value={row.original.name} />
            </Hyperlink>
          ),
          meta: {
            mobile: "P1",
            icon: <LuSquareCheck />
          }
        },
        {
          accessorKey: "active",
          header: t`Active`,
          cell: ({ row }) => (
            <Checkbox aria-label={t`Active`} checked={row.original.active} />
          ),
          meta: {
            mobile: "P2"
          }
        }
      ];
      return defaultColumns;
    }, [t]);

    const renderContextMenu = useCallback(
      (row: RequiredAction) => {
        return (
          <>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.edit}
              onClick={() => {
                navigate(
                  `${path.to.requiredAction(row.id)}?${params.toString()}`
                );
              }}
            >
              <MenuIcon icon={<EditIcon />} />
              Edit Action
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.delete}
              destructive
              disabled={!permissions.has(Permissions.Quality.ActionTypes.Full)}
              onClick={() => {
                flushSync(() => {
                  setSelectedRequiredAction(row);
                });
                deleteDisclosure.onOpen();
              }}
            >
              <MenuIcon icon={<LuTrash />} />
              Delete Action
            </MenuItem>
          </>
        );
      },
      [navigate, params, permissions, deleteDisclosure]
    );

    return (
      <>
        <Table<RequiredAction>
          data={data}
          infinite={infinite}
          columns={columns}
          count={count}
          primaryAction={
            permissions.has(Permissions.Quality.ActionTypes.Create) && (
              <New
                label={t`Required Action`}
                to={`${path.to.newRequiredAction}?${params.toString()}`}
              />
            )
          }
          renderContextMenu={renderContextMenu}
          title={t`Required Actions`}
        />
        {selectedRequiredAction && (
          <ConfirmDelete
            action={path.to.deleteRequiredAction(selectedRequiredAction.id)}
            isOpen={deleteDisclosure.isOpen}
            onCancel={deleteDisclosure.onClose}
            onSubmit={deleteDisclosure.onClose}
            name={selectedRequiredAction.name ?? "required action"}
            text={t`Are you sure you want to delete this required action?`}
          />
        )}
      </>
    );
  }
);

RequiredActionsTable.displayName = "RequiredActionsTable";
export default RequiredActionsTable;
