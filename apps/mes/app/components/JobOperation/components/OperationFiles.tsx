// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { RoundingMode, round } from "@carbon/database/precision";
import { convertKbToString } from "@carbon/files";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { Suspense } from "react";
import { LuAxis3D, LuDownload, LuEllipsisVertical } from "react-icons/lu";
import { Await } from "react-router";
import { FileIcon, FilePreview } from "#/components";
import type { Job, StorageItem } from "#/services/types";
import { getFileType } from "#/utils/fileType";
import { path } from "#/utils/path";
import { useFiles } from "../hooks/useFiles";
import { TableSkeleton } from "./TableSkeleton";

/**
 * The files of an operation's job, its quote or order line and its item, with
 * the item's 3D model first. Shared by the operation view and the guided screen.
 */
export function OperationFiles({
  files,
  job,
  operationId,
  modelUpload
}: {
  files: Promise<StorageItem[]>;
  job: Job;
  operationId: string | undefined;
  modelUpload?: {
    modelId: string | null;
    modelName: string | null;
    modelSize: number | null;
  } | null;
}) {
  const { t } = useLingui();
  const { downloadFile, downloadModel, getFilePath } = useFiles(job);

  return (
    <Suspense key={`files-${operationId}`} fallback={<TableSkeleton />}>
      <Await resolve={files}>
        {(resolvedFiles) => (
          <div className="w-full overflow-hidden rounded-lg border bg-card">
            <Table className="w-full text-base">
              <Thead className="bg-muted/40">
                <Tr>
                  <Th className="text-sm">
                    <Trans>Name</Trans>
                  </Th>
                  <Th className="text-sm">
                    <Trans>Size</Trans>
                  </Th>
                  <Th></Th>
                </Tr>
              </Thead>
              <Tbody className="[&>tr]:border-b [&>tr:last-child]:border-0">
                {resolvedFiles.length === 0 && !modelUpload ? (
                  <Tr>
                    <Td
                      colSpan={24}
                      className="py-8 text-muted-foreground text-center"
                    >
                      <Trans>No files</Trans>
                    </Td>
                  </Tr>
                ) : (
                  <>
                    {modelUpload?.modelName && (
                      <Tr className="[&>td]:py-3">
                        <Td>
                          <HStack>
                            <LuAxis3D className="text-emerald-500 w-6 h-6" />
                            <span>{modelUpload.modelName}</span>
                          </HStack>
                        </Td>
                        <Td className="text-sm font-mono">
                          {modelUpload.modelSize
                            ? convertKbToString(
                                round(
                                  (modelUpload.modelSize ?? 0) / 1024,
                                  0,
                                  RoundingMode.Down
                                )
                              )
                            : "--"}
                        </Td>
                        <Td>
                          <div className="flex justify-end w-full">
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <IconButton
                                  aria-label={t`More`}
                                  icon={<LuEllipsisVertical />}
                                  variant="secondary"
                                />
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem
                                  shortcut={MENU_ITEM_SHORTCUTS.download}
                                  onClick={() => downloadModel(modelUpload)}
                                >
                                  <DropdownMenuIcon icon={<LuDownload />} />
                                  <Trans>Download</Trans>
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </Td>
                      </Tr>
                    )}
                    {resolvedFiles.map((file) => {
                      const type = getFileType(file.name);
                      const canPreview = ["PDF", "Image"].includes(type);
                      const openPreview = () =>
                        window.open(
                          path.to.file.previewFile(
                            `${"private"}/${getFilePath(file)}`
                          ),
                          "_blank"
                        );
                      return (
                        <Tr key={`file-${file.id}`} className="[&>td]:py-3">
                          <Td>
                            <HStack>
                              <FileIcon type={type} />
                              {canPreview ? (
                                <span
                                  className="font-medium"
                                  role="button"
                                  tabIndex={0}
                                  onClick={openPreview}
                                  onKeyDown={(event) => {
                                    if (
                                      event.key === "Enter" ||
                                      event.key === " "
                                    ) {
                                      event.preventDefault();
                                      openPreview();
                                    }
                                  }}
                                >
                                  <FilePreview
                                    bucket="private"
                                    pathToFile={getFilePath(file)}
                                    // @ts-expect-error
                                    type={type}
                                  >
                                    {file.name}
                                  </FilePreview>
                                </span>
                              ) : (
                                <span className="font-medium">{file.name}</span>
                              )}
                            </HStack>
                          </Td>
                          <Td className="text-sm font-mono">
                            {convertKbToString(
                              round(
                                (file.metadata?.size ?? 0) / 1024,
                                0,
                                RoundingMode.Down
                              )
                            )}
                          </Td>
                          <Td>
                            <div className="flex justify-end w-full">
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <IconButton
                                    aria-label={t`More`}
                                    icon={<LuEllipsisVertical />}
                                    variant="secondary"
                                  />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  <DropdownMenuItem
                                    shortcut={MENU_ITEM_SHORTCUTS.download}
                                    onClick={() => downloadFile(file)}
                                  >
                                    <DropdownMenuIcon icon={<LuDownload />} />
                                    <Trans>Download</Trans>
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          </Td>
                        </Tr>
                      );
                    })}
                  </>
                )}
              </Tbody>
            </Table>
          </div>
        )}
      </Await>
    </Suspense>
  );
}
