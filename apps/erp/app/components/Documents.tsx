// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import type { PageId } from "@carbon/database/access";
import {
  convertKbToString,
  downloadUrl,
  getDocumentType,
  storage
} from "@carbon/files";
import { getLogger } from "@carbon/logger";
import { useRevalidator } from "@carbon/query";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  File,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  toast,
  toastError
} from "@carbon/react";
import { MODEL_RAW_KEEP_MAX_BYTES } from "@carbon/utils/const";
import { requireAffected } from "@carbon/utils/require-affected";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ChangeEvent } from "react";
import { useCallback } from "react";
import { LuAxis3D, LuEllipsisVertical, LuUpload } from "react-icons/lu";
import { Link, useFetchers, useSubmit } from "react-router";
import {
  DocumentPreview,
  FileDropzone,
  Hyperlink,
  ModelOptimizedIndicator
} from "~/components";
import DocumentIcon from "~/components/DocumentIcon";
import { useFileUpload, usePermissions, useUser } from "~/hooks";
import type { OptimisticFileObject } from "~/modules/shared/types";
import type { ModelUpload, StorageItem } from "~/types";
import { downloadModelFile } from "~/utils/download";
import { path } from "~/utils/path";
import { stripSpecialCharacters } from "~/utils/string";
import { DateTime } from "./DateTime";

const logger = getLogger("erp", "documents");

type DocumentsProps = {
  files: StorageItem[];
  modelUpload?: ModelUpload;
  sourceDocument?: "Job" | "Issue" | "Gauge Calibration Record";
  sourceDocumentId?: string;
  sourceDocumentLineId?: string;
  writeBucket: string;
  /** The page whose level gates upload and delete. */
  writePage: PageId;
};

const Documents = ({
  files,
  modelUpload,
  sourceDocument,
  sourceDocumentId,
  sourceDocumentLineId,
  writeBucket,
  writePage
}: DocumentsProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const revalidator = useRevalidator();
  const { carbon } = useCarbon();
  const { company } = useUser();
  const submit = useSubmit();

  const canDelete = permissions.has({ [writePage]: "Full" });
  const canUpdate = permissions.has({ [writePage]: "Edit" });

  const attachmentsByName = new Map<string, StorageItem | OptimisticFileObject>(
    files.map((file) => [file.name, file])
  );
  const pendingItems = usePendingItems();
  for (let pendingItem of pendingItems) {
    let item = attachmentsByName.get(pendingItem.name);
    let merged = item ? { ...item, ...pendingItem } : pendingItem;
    attachmentsByName.set(pendingItem.name, merged);
  }

  const allFiles = Array.from(attachmentsByName.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  ) as StorageItem[];

  const getReadPath = useCallback(
    (file: StorageItem) => {
      const id = sourceDocumentLineId || sourceDocumentId;
      return `${company.id}/${file.bucket ?? writeBucket}/${id}/${file.name}`;
    },
    [company.id, sourceDocumentId, sourceDocumentLineId, writeBucket]
  );

  const getWritePath = useCallback(
    (file: { name: string }) => {
      const id = sourceDocumentLineId || sourceDocumentId;
      return `${company.id}/${writeBucket}/${id}/${stripSpecialCharacters(
        file.name
      )}`;
    },
    [company.id, sourceDocumentId, sourceDocumentLineId, writeBucket]
  );

  const deleteFile = useCallback(
    async (file: StorageItem) => {
      if (!carbon) {
        toast.error(t`Error deleting file`);
        return;
      }
      const { error } = await storage(carbon)
        .company(company.id)
        .remove([getReadPath(file)]);

      if (error) {
        toastError(t`Error deleting file`, error);
        return;
      }

      toast.success(t`${file.name} deleted successfully`);
      revalidator.revalidate();
    },
    [carbon, getReadPath, revalidator, t, company.id]
  );

  const downloadModel = useCallback(
    async (model: ModelUpload) => {
      const result = await downloadModelFile(model);
      if (result === "unavailable") {
        toast.error(t`The original model file is no longer available`);
      } else if (result === "error") {
        toast.error(t`Error downloading file`);
      }
    },

    [t]
  );

  const deleteModel = useCallback(async () => {
    if (!carbon || !sourceDocumentId) return;

    if (sourceDocument === "Job") {
      const result = await requireAffected(
        carbon
          .from("job")
          .update({ modelUploadId: null })
          .eq("id", sourceDocumentId)
          .select("id")
      );

      if (result.error) {
        toastError(
          t`Error removing model from ${sourceDocument}`,
          result.error
        );
        return;
      }
    } else if (sourceDocument === "Issue") {
      // no action required
    } else {
      toast.error(t`Unsupported source document type: ${sourceDocument}`);
      return;
    }

    toast.success(t`Model removed from ${sourceDocument}`);
    revalidator.revalidate();
  }, [carbon, sourceDocument, sourceDocumentId, revalidator, t]);

  const download = useCallback(
    async (file: StorageItem) => {
      const url = path.to.file.previewFile(`private/${getReadPath(file)}`);
      try {
        await downloadUrl(url, file.name);
      } catch (error) {
        toastError(t`Error downloading file`, error);
        logger.error("Error", { error: error });
      }
    },
    [getReadPath, t]
  );

  const { upload: uploadFiles } = useFileUpload();
  const upload = useCallback(
    async (files: File[]) => {
      await uploadFiles(files, {
        getPath: (file) => getWritePath({ name: file.name }),
        onSuccess: (file, uploadedPath) => {
          if (!sourceDocument || !sourceDocumentId) return;
          toast.success(t`Uploaded: ${file.name}`);
          const formData = new FormData();
          formData.append("path", uploadedPath);
          formData.append("name", file.name);
          formData.append("size", Math.round(file.size / 1024).toString());
          formData.append("sourceDocument", sourceDocument);
          formData.append("sourceDocumentId", sourceDocumentId);

          submit(formData, {
            method: "post",
            action: path.to.newDocument,
            navigate: false,
            fetcherKey: `${sourceDocument}:${file.name}`
          });
        }
      });
      revalidator.revalidate();
    },
    [
      uploadFiles,
      getWritePath,
      revalidator,
      submit,
      sourceDocument,
      sourceDocumentId,
      t
    ]
  );

  const onDrop = useCallback(
    (acceptedFiles: File[]) => {
      upload(acceptedFiles);
    },
    [upload]
  );

  return (
    <Card className="flex-grow">
      <HStack className="justify-between items-start">
        <CardHeader>
          <CardTitle>
            <Trans>Files</Trans>
          </CardTitle>
        </CardHeader>
        <CardAction className="max-md:hidden">
          <File
            isDisabled={!canUpdate}
            leftIcon={<LuUpload />}
            onChange={async (e: ChangeEvent<HTMLInputElement>) => {
              if (e.target.files && carbon && company) {
                upload(Array.from(e.target.files));
              }
            }}
            multiple
          >
            <Trans>New</Trans>
          </File>
        </CardAction>
      </HStack>
      <CardContent>
        <Table>
          <Thead
            className={cn(
              allFiles.length === 0 && !modelUpload && "max-md:hidden"
            )}
          >
            <Tr>
              <Th>
                <Trans>Name</Trans>
              </Th>
              <Th>
                <Trans>Size</Trans>
              </Th>
              <Th>
                <Trans>Created</Trans>
              </Th>
              <Th></Th>
            </Tr>
          </Thead>
          <Tbody>
            {modelUpload?.modelName &&
              (modelUpload.modelSize ?? 0) <= MODEL_RAW_KEEP_MAX_BYTES && (
                <Tr>
                  <Td>
                    <HStack>
                      <LuAxis3D className="text-emerald-500 w-6 h-6 shrink-0" />
                      <Hyperlink
                        target="_blank"
                        to={
                          modelUpload.modelId
                            ? path.to.file.cadModel(modelUpload.modelId)
                            : ""
                        }
                      >
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          {modelUpload.modelName}
                        </span>
                      </Hyperlink>
                      <ModelOptimizedIndicator
                        modelPath={modelUpload.modelPath}
                      />
                    </HStack>
                  </Td>
                  <Td className="text-xs font-mono">
                    {modelUpload.modelSize
                      ? convertKbToString(
                          Math.floor((modelUpload.modelSize ?? 0) / 1024)
                        )
                      : "--"}
                  </Td>
                  <Td className="text-xs font-mono">--</Td>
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
                        <DropdownMenuContent>
                          {/* Always offered: the server resolves the retained
                              original (xbf rows included); only legacy rows
                              404 → surfaced as a toast. */}
                          <DropdownMenuItem
                            shortcut={MENU_ITEM_SHORTCUTS.download}
                            onClick={() => downloadModel(modelUpload)}
                          >
                            <Trans>Download</Trans>
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            shortcut={MENU_ITEM_SHORTCUTS.view}
                            asChild
                          >
                            <Link
                              to={
                                modelUpload.modelId
                                  ? path.to.file.cadModel(modelUpload.modelId)
                                  : ""
                              }
                            >
                              <Trans>View</Trans>
                            </Link>
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={!canDelete}
                            destructive
                            onClick={() => deleteModel()}
                          >
                            <Trans>Delete</Trans>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </Td>
                </Tr>
              )}
            {allFiles.map((file) => {
              const type = getDocumentType(file.name);
              const isPreviewable = ["PDF", "Image"].includes(type);
              const openFile = () => {
                if (["PDF", "Image"].includes(type)) {
                  window.open(
                    path.to.file.previewFile(
                      `${"private"}/${getReadPath(file)}`
                    ),
                    "_blank"
                  );
                } else {
                  download(file);
                }
              };
              return (
                <Tr key={file.id}>
                  <Td>
                    <HStack>
                      <DocumentIcon type={type} />
                      <span
                        role="button"
                        tabIndex={0}
                        className="font-medium"
                        onClick={openFile}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            openFile();
                          }
                        }}
                      >
                        {isPreviewable ? (
                          <DocumentPreview
                            bucket="private"
                            pathToFile={getReadPath(file)}
                            // @ts-expect-error
                            type={getDocumentType(file.name)}
                          >
                            {file.name}
                          </DocumentPreview>
                        ) : (
                          file.name
                        )}
                      </span>
                    </HStack>
                  </Td>
                  <Td className="text-xs font-mono">
                    {convertKbToString(
                      Math.floor((file.metadata?.size ?? 0) / 1024)
                    )}
                  </Td>
                  <Td className="text-xs font-mono">
                    {file.created_at ? (
                      <DateTime value={file.created_at} variant="date" />
                    ) : (
                      "--"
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
                        <DropdownMenuContent>
                          <DropdownMenuItem
                            shortcut={MENU_ITEM_SHORTCUTS.download}
                            onClick={() => download(file)}
                          >
                            <Trans>Download</Trans>
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={!canDelete}
                            onClick={() => deleteFile(file)}
                            destructive
                          >
                            <Trans>Delete</Trans>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </Td>
                </Tr>
              );
            })}
            {allFiles.length === 0 && !modelUpload && (
              <Tr>
                <Td
                  colSpan={24}
                  className="py-8 text-muted-foreground text-center"
                >
                  <Trans>No files</Trans>
                </Td>
              </Tr>
            )}
          </Tbody>
        </Table>
        <FileDropzone onDrop={onDrop} />
      </CardContent>
    </Card>
  );
};

export default Documents;

const usePendingItems = () => {
  type PendingItem = ReturnType<typeof useFetchers>[number] & {
    formData: FormData;
  };

  return useFetchers()
    .filter((fetcher): fetcher is PendingItem => {
      return fetcher.formAction === path.to.newDocument;
    })
    .reduce<OptimisticFileObject[]>((acc, fetcher) => {
      const path = fetcher.formData.get("path") as string;
      const name = fetcher.formData.get("name") as string;
      const size = parseInt(fetcher.formData.get("size") as string, 10) * 1024;

      if (path && name && size) {
        const newItem: OptimisticFileObject = {
          id: path,
          name: name,
          bucket_id: "private",
          bucket: "private",
          metadata: {
            size,
            mimetype: getDocumentType(name)
          }
        };
        return [...acc, newItem];
      }
      return acc;
    }, []);
};
