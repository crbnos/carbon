// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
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
import {
  LuBookMarked,
  LuChartNoAxesColumnIncreasing,
  LuDna,
  LuTrash
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { ConfirmDelete } from "~/components/Modals";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions } from "~/hooks";
import type { IssueWorkflow } from "~/modules/quality/types";
import {
  getPriorityIcon,
  getSourceIcon
} from "~/modules/quality/ui/Issue/IssueIcons";
import { path } from "~/utils/path";

type IssueWorkflowsTableProps = {
  data: IssueWorkflow[];
  count: number;
  infinite: InfiniteOptions;
};

const IssueWorkflowsTable = memo(
  ({ data, count, infinite }: IssueWorkflowsTableProps) => {
    const navigate = useNavigate();
    const { t } = useLingui();
    const permissions = usePermissions();
    const deleteDisclosure = useDisclosure();
    const [selectedIssueWorkflow, setSelectedIssueWorkflow] =
      useState<IssueWorkflow | null>(null);

    const columns = useMemo<ColumnDef<IssueWorkflow>[]>(() => {
      const defaultColumns: ColumnDef<IssueWorkflow>[] = [
        {
          accessorKey: "name",
          header: t`Name`,
          cell: ({ row }) => (
            <div className="flex flex-col gap-0">
              <Hyperlink to={path.to.issueWorkflow(row.original.id!)}>
                {row.original.name}
              </Hyperlink>
            </div>
          ),
          meta: {
            mobile: "P1",
            icon: <LuBookMarked />
          }
        },
        {
          accessorKey: "source",
          header: t`Default Source`,
          cell: ({ row }) => (
            <div className="flex gap-2 items-center">
              {getSourceIcon(row.original.source, false)}
              {row.original.source}
            </div>
          ),
          meta: {
            mobile: "P3",
            icon: <LuDna />
          }
        },
        {
          accessorKey: "priority",
          header: t`Default Priority`,
          cell: ({ row }) => (
            <div className="flex gap-2 items-center">
              {getPriorityIcon(row.original.priority, false)}
              {row.original.priority}
            </div>
          ),
          meta: {
            mobile: "P2",
            icon: <LuChartNoAxesColumnIncreasing />
          }
        }
      ];
      return [...defaultColumns];
    }, [t]);

    const renderContextMenu = useCallback(
      (row: IssueWorkflow) => {
        return (
          <>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.edit}
              disabled={
                !permissions.has(Permissions.Quality.IssueWorkflows.Edit)
              }
              onClick={() => {
                navigate(`${path.to.issueWorkflow(row.id!)}`);
              }}
            >
              <MenuIcon icon={<EditIcon />} />
              Edit Template
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.delete}
              destructive
              disabled={
                !permissions.has(Permissions.Quality.IssueWorkflows.Full)
              }
              onClick={() => {
                flushSync(() => {
                  setSelectedIssueWorkflow(row);
                });
                deleteDisclosure.onOpen();
              }}
            >
              <MenuIcon icon={<LuTrash />} />
              Delete Template
            </MenuItem>
          </>
        );
      },
      [navigate, permissions, deleteDisclosure]
    );

    return (
      <>
        <Table<IssueWorkflow>
          data={data}
          infinite={infinite}
          columns={columns}
          count={count}
          primaryAction={
            permissions.has(Permissions.Quality.IssueWorkflows.Create) && (
              <New label={t`Issue Workflow`} to={path.to.newIssueWorkflow} />
            )
          }
          renderContextMenu={renderContextMenu}
          title={t`Issue Workflows`}
          table="nonConformanceWorkflow"
          withSavedView
        />
        {selectedIssueWorkflow && (
          <ConfirmDelete
            action={path.to.deleteIssueWorkflow(selectedIssueWorkflow.id!)}
            isOpen={deleteDisclosure.isOpen}
            onCancel={deleteDisclosure.onClose}
            onSubmit={deleteDisclosure.onClose}
            name={selectedIssueWorkflow.name ?? "issue workflow"}
            text={t`Are you sure you want to delete this issue workflow?`}
          />
        )}
      </>
    );
  }
);

IssueWorkflowsTable.displayName = "IssueWorkflowsTable";
export default IssueWorkflowsTable;
