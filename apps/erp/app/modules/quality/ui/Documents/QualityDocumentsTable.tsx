// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { useAction } from "@carbon/query";
import {
  Badge,
  Button,
  HStack,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  Popover,
  PopoverContent,
  PopoverTrigger,
  toast,
  useDisclosure,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import {
  LuBookMarked,
  LuCalendar,
  LuEllipsisVertical,
  LuFolderUp,
  LuGitPullRequest,
  LuTag,
  LuTrash,
  LuUser
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { EmployeeAvatar, Hyperlink, New, Table } from "~/components";
import { ConfirmDelete } from "~/components/Modals";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions } from "~/hooks";
import type { QualityDocuments } from "~/modules/quality/types";
import type { action as seedAction } from "~/routes/api+/quality.documents.seed";
import { path } from "~/utils/path";
import QualityDocumentStatus from "./QualityDocumentStatus";

type QualityDocumentsTableProps = {
  data: QualityDocuments[];
  count: number;
  infinite: InfiniteOptions;
  tags: Array<{ name: string }>;
};

const QualityDocumentsTable = memo(
  ({ data, count, tags, infinite }: QualityDocumentsTableProps) => {
    const navigate = useNavigate();
    const { t } = useLingui();
    const permissions = usePermissions();
    const seedFetcher = useAction<typeof seedAction>({
      onSuccess: () => toast.success(t`Successfully seeded documents`)
    });

    const deleteDisclosure = useDisclosure();
    const [selectedQualityDocument, setSelectedQualityDocument] =
      useState<QualityDocuments | null>(null);

    const columns = useMemo<ColumnDef<QualityDocuments>[]>(() => {
      const defaultColumns: ColumnDef<QualityDocuments>[] = [
        {
          accessorKey: "name",
          header: t`Name`,
          cell: ({ row }) => (
            <div className="flex flex-col gap-0">
              <Hyperlink to={path.to.qualityDocument(row.original.id!)}>
                {row.original.name}
              </Hyperlink>
              <span className="text-sm text-muted-foreground">
                Version {row.original.version}
              </span>
            </div>
          ),
          meta: {
            mobile: "P1",
            icon: <LuBookMarked />
          }
        },

        {
          accessorKey: "status",
          header: t`Status`,
          cell: ({ row }) => (
            <QualityDocumentStatus status={row.original.status} />
          ),
          meta: {
            mobile: "P2",
            mobilePill: true,
            icon: <LuCalendar />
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
        },
        {
          id: "versions",
          header: t`Versions`,
          cell: ({ row }) => {
            const versions = row.original?.versions as Array<{
              id: string;
              version: number;
              status: "Draft" | "Active" | "Archived";
            }>;

            return (
              <Popover>
                <PopoverTrigger
                  aria-label={t`Versions of ${row.original.name} (${versions?.length ?? 0})`}
                  className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Badge variant="secondary" className="cursor-pointer">
                    {versions?.length ?? 0} Version
                    {versions?.length === 1 ? "" : "s"}
                    <LuEllipsisVertical className="w-3 h-3 ml-2" />
                  </Badge>
                </PopoverTrigger>
                <PopoverContent
                  aria-label={t`Versions of ${row.original.name}`}
                >
                  <div className="flex flex-col w-full gap-4 text-sm">
                    {(versions ?? [])
                      .sort((a, b) => a.version - b.version)
                      .map((version) => (
                        <div
                          key={version.id}
                          className="flex items-center justify-between gap-2"
                        >
                          <Hyperlink
                            to={path.to.qualityDocument(version.id)}
                            className="flex items-center justify-start gap-1"
                          >
                            Version {version.version}
                          </Hyperlink>
                          <div className="flex items-center justify-end">
                            <QualityDocumentStatus status={version.status} />
                          </div>
                        </div>
                      ))}
                  </div>
                </PopoverContent>
              </Popover>
            );
          },
          meta: {
            icon: <LuGitPullRequest />,
            exportValue: (row) => {
              const versions = ((row as any)?.versions ?? []) as Array<{
                version: number;
              }>;
              return `${versions.length} Version${versions.length === 1 ? "" : "s"}`;
            }
          }
        }
      ];
      return [...defaultColumns];
    }, [tags, t]);

    const renderContextMenu = useCallback(
      (row: QualityDocuments) => {
        return (
          <>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.edit}
              disabled={
                !permissions.has(Permissions.Quality.QualityDocuments.Edit)
              }
              onClick={() => {
                navigate(`${path.to.qualityDocument(row.id!)}`);
              }}
            >
              <MenuIcon icon={<EditIcon />} />
              Edit Document
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.delete}
              destructive
              disabled={
                !permissions.has(Permissions.Quality.QualityDocuments.Full)
              }
              onClick={() => {
                flushSync(() => {
                  setSelectedQualityDocument(row);
                });
                deleteDisclosure.onOpen();
              }}
            >
              <MenuIcon icon={<LuTrash />} />
              Delete Document
            </MenuItem>
          </>
        );
      },
      [navigate, permissions, deleteDisclosure]
    );

    return (
      <>
        <Table<QualityDocuments>
          data={data}
          infinite={infinite}
          columns={columns}
          count={count}
          primaryAction={
            permissions.has(Permissions.Quality.QualityDocuments.Create) && (
              <div className="flex items-center gap-2">
                {data.length === 0 && (
                  <seedFetcher.Form
                    method="post"
                    action={path.to.api.seedQualityDocuments}
                  >
                    <Button
                      leftIcon={<LuFolderUp />}
                      isLoading={seedFetcher.state !== "idle"}
                      isDisabled={seedFetcher.state !== "idle"}
                      variant="primary"
                      type="submit"
                    >
                      <Trans>Load Templates</Trans>
                    </Button>
                  </seedFetcher.Form>
                )}
                <New
                  label={t`Document`}
                  variant={data.length === 0 ? "secondary" : "primary"}
                  to={path.to.newQualityDocument}
                />
              </div>
            )
          }
          renderContextMenu={renderContextMenu}
          title={t`Quality Documents`}
          table="qualityDocument"
          withSavedView
        />
        {selectedQualityDocument && (
          <ConfirmDelete
            action={path.to.deleteQualityDocument(selectedQualityDocument.id!)}
            isOpen={deleteDisclosure.isOpen}
            onCancel={deleteDisclosure.onClose}
            onSubmit={deleteDisclosure.onClose}
            name={selectedQualityDocument.name ?? "quality document"}
            text={t`Are you sure you want to delete this quality document?`}
          />
        )}
      </>
    );
  }
);

QualityDocumentsTable.displayName = "QualityDocumentsTable";
export default QualityDocumentsTable;
