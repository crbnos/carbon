// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Badge,
  HStack,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  useDisclosure,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import {
  LuAward,
  LuBookOpen,
  LuClock,
  LuRepeat,
  LuShapes,
  LuStar,
  LuTag,
  LuTrash,
  LuUser
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { EmployeeAvatar, Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { ConfirmDelete } from "~/components/Modals";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions } from "~/hooks";
import type { TrainingListItem } from "~/modules/resources/types";
import { path } from "~/utils/path";
import TrainingStatus from "./TrainingStatus";

type TrainingsTableProps = {
  data: TrainingListItem[];
  count: number;
  infinite: InfiniteOptions;
  tags: Array<{ name: string }>;
};

const TrainingsTable = memo((props: TrainingsTableProps) => {
  const { data, count, infinite, tags } = props;
  const { t } = useLingui();
  const navigate = useNavigate();
  const permissions = usePermissions();

  const deleteDisclosure = useDisclosure();
  const [selectedTraining, setSelectedTraining] =
    useState<TrainingListItem | null>(null);

  const columns = useMemo<ColumnDef<TrainingListItem>[]>(() => {
    const defaultColumns: ColumnDef<TrainingListItem>[] = [
      {
        accessorKey: "name",
        header: t`Name`,
        cell: ({ row }) => (
          <Hyperlink to={path.to.training(row.original.id!)}>
            {row.original.name}
          </Hyperlink>
        ),
        meta: {
          mobile: "P1",
          icon: <LuBookOpen />
        }
      },
      {
        accessorKey: "status",
        header: t`Status`,
        cell: ({ row }) => <TrainingStatus status={row.original.status} />,
        meta: {
          mobile: "P2",
          filter: {
            type: "static",
            options: [
              { value: "Draft", label: <TrainingStatus status="Draft" /> },
              { value: "Active", label: <TrainingStatus status="Active" /> },
              {
                value: "Archived",
                label: <TrainingStatus status="Archived" />
              }
            ]
          },
          icon: <LuStar />
        }
      },
      {
        accessorKey: "type",
        header: t`Type`,
        cell: ({ row }) => (
          <Badge
            variant={
              row.original.type === "Mandatory" ? "default" : "secondary"
            }
          >
            {row.original.type}
          </Badge>
        ),
        meta: {
          mobile: "P2",
          filter: {
            type: "static",
            options: [
              { value: "Mandatory", label: "Mandatory" },
              { value: "Optional", label: "Optional" }
            ]
          },
          icon: <LuShapes />
        }
      },
      {
        accessorKey: "frequency",
        header: t`Frequency`,
        cell: ({ row }) => (
          <Badge variant="secondary">{row.original.frequency}</Badge>
        ),
        meta: {
          icon: <LuRepeat />,
          filter: {
            type: "static",
            options: [
              { value: "Once", label: "Once" },
              { value: "Quarterly", label: "Quarterly" },
              { value: "Annual", label: "Annual" }
            ]
          }
        }
      },
      {
        accessorKey: "grantsAbilityId",
        header: t`Grants Ability`,
        cell: ({ row }) => (
          <Enumerable value={row.original.grantsAbilityName ?? null} />
        ),
        meta: {
          icon: <LuAward />,
          filter: {
            type: "fetcher",
            endpoint: path.to.api.abilities,
            transform: (data: { id: string; name: string }[] | null) =>
              data?.map((ability) => ({
                value: ability.id,
                label: ability.name
              })) ?? []
          }
        }
      },
      {
        accessorKey: "estimatedDuration",
        header: t`Duration`,
        cell: ({ row }) =>
          row.original.estimatedDuration ? (
            <div className="flex items-center gap-1">
              <LuClock />{" "}
              <span className="text-xs text-muted-foreground">
                {row.original.estimatedDuration}
              </span>
            </div>
          ) : (
            "-"
          ),
        meta: {
          icon: <LuClock />
        }
      },
      {
        accessorKey: "assignee",
        header: t`Assignee`,
        cell: ({ row }) => (
          <EmployeeAvatar employeeId={row.original.assignee} />
        ),
        meta: {
          mobile: "P3",
          icon: <LuUser />
        }
      },
      {
        accessorKey: "tags",
        header: t`Tags`,
        cell: ({ row }) => (
          <HStack spacing={0} className="gap-1">
            {row.original.tags?.map((tag) => (
              <Badge key={tag} variant="secondary">
                {tag}
              </Badge>
            ))}
          </HStack>
        ),
        meta: {
          filter: {
            type: "static",
            options: tags.map((tag) => ({
              value: tag.name,
              label: <Badge variant="secondary">{tag.name}</Badge>
            })),
            isArray: true
          },
          icon: <LuTag />
        }
      }
    ];
    return [...defaultColumns];
  }, [tags, t]);

  const renderContextMenu = useCallback(
    (row: TrainingListItem) => {
      return (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            disabled={!permissions.has(Permissions.Resources.Training.Edit)}
            onClick={() => {
              navigate(`${path.to.training(row.id!)}`);
            }}
          >
            <MenuIcon icon={<EditIcon />} />
            <Trans>Edit Training</Trans>
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={!permissions.has(Permissions.Resources.Training.Full)}
            onClick={() => {
              flushSync(() => {
                setSelectedTraining(row);
              });
              deleteDisclosure.onOpen();
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            <Trans>Delete Training</Trans>
          </MenuItem>
        </>
      );
    },
    [navigate, permissions, deleteDisclosure]
  );

  return (
    <>
      <Table<TrainingListItem>
        data={data}
        infinite={infinite}
        columns={columns}
        count={count}
        primaryAction={
          permissions.has(Permissions.Resources.Training.Create) && (
            <New label={t`Training`} to={path.to.newTraining} />
          )
        }
        renderContextMenu={renderContextMenu}
        title={t`Training`}
        table="training"
        withSavedView
      />
      {selectedTraining && (
        <ConfirmDelete
          action={path.to.deleteTraining(selectedTraining.id!)}
          isOpen={deleteDisclosure.isOpen}
          onCancel={() => {
            deleteDisclosure.onClose();
          }}
          onSubmit={() => {
            deleteDisclosure.onClose();
          }}
          name={selectedTraining.name ?? "training"}
          text="Are you sure you want to delete this training?"
        />
      )}
    </>
  );
});

TrainingsTable.displayName = "TrainingsTable";
export default TrainingsTable;
