// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { type PageId, pageOfTable } from "@carbon/database/access";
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
import { Trans, useLingui } from "@lingui/react/macro";
import type { FileObject } from "@supabase/storage-js";
import type { ChangeEvent } from "react";
import { useCallback } from "react";
import { LuEllipsisVertical, LuUpload } from "react-icons/lu";
import { Outlet, useFetchers, useSubmit } from "react-router";
import { DateTime, DocumentPreview, FileDropzone } from "~/components";
import DocumentIcon from "~/components/DocumentIcon";
import { useFileUpload, usePermissions, useUser } from "~/hooks";
import { path } from "~/utils/path";
import { stripSpecialCharacters } from "~/utils/string";

const logger = getLogger("erp", "supplierinteractiondocuments");

/** The page that owns each supplier interaction document's table; its level gates the files. */
export const SUPPLIER_INTERACTION_PAGES: Record<
  | "Supplier Quote"
  | "Purchase Order"
  | "Purchase Invoice"
  | "Purchasing Request for Quote",
  PageId
> = {
  "Purchasing Request for Quote": pageOfTable("purchasingRfq"),
  "Supplier Quote": pageOfTable("supplierQuote"),
  "Purchase Order": pageOfTable("purchaseOrder"),
  "Purchase Invoice": pageOfTable("purchaseInvoice")
};

type SupplierInteractionDocumentsProps = {
  attachments: FileObject[];
  id: string;
  interactionId: string;
  isReadOnly?: boolean;
  type:
    | "Supplier Quote"
    | "Purchase Order"
    | "Purchase Invoice"
    | "Purchasing Request for Quote";
};

const SupplierInteractionDocuments = ({
  attachments,
  id,
  interactionId,
  isReadOnly,
  type
}: SupplierInteractionDocumentsProps) => {
  const { canDelete, download, deleteAttachment, getPath, upload } =
    useSupplierInteractionDocuments({
      interactionId,
      id,
      type
    });

  const { t } = useLingui();
  const onDrop = useCallback(
    (acceptedFiles: File[]) => {
      upload(acceptedFiles);
    },
    [upload]
  );

  return (
    <>
      <Card>
        <HStack className="justify-between items-start">
          <CardHeader>
            <CardTitle>
              <Trans>Files</Trans>
            </CardTitle>
          </CardHeader>
          <CardAction className="max-md:hidden">
            {!isReadOnly && (
              <SupplierInteractionDocumentForm
                interactionId={interactionId}
                id={id}
                type={type}
              />
            )}
          </CardAction>
        </HStack>
        <CardContent>
          <Table>
            <Thead className={cn(attachments.length === 0 && "max-md:hidden")}>
              <Tr>
                <Th>Name</Th>
                <Th>Size</Th>
                <Th>Created</Th>
                <Th></Th>
              </Tr>
            </Thead>
            <Tbody>
              {attachments.length ? (
                attachments.map((attachment) => (
                  <Tr key={attachment.id}>
                    <Td>
                      <HStack>
                        <DocumentIcon type={getDocumentType(attachment.name)} />
                        <span
                          role="button"
                          tabIndex={0}
                          onKeyDown={(
                            e: React.KeyboardEvent<HTMLSpanElement>
                          ) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              e.currentTarget.click();
                            }
                          }}
                          className="font-medium"
                          onClick={() => download(attachment)}
                        >
                          {["PDF", "Image"].includes(
                            getDocumentType(attachment.name)
                          ) ? (
                            <DocumentPreview
                              bucket="private"
                              pathToFile={getPath(attachment)}
                              // @ts-expect-error
                              type={getDocumentType(attachment.name)}
                            >
                              {attachment.name}
                            </DocumentPreview>
                          ) : (
                            attachment.name
                          )}
                        </span>
                      </HStack>
                    </Td>
                    <Td className="text-xs font-mono">
                      {convertKbToString(
                        Math.floor((attachment.metadata?.size ?? 0) / 1024)
                      )}
                    </Td>
                    <Td className="text-xs font-mono">
                      <DateTime
                        value={attachment.created_at}
                        variant="date"
                        fallback="--"
                      />
                    </Td>
                    <Td>
                      <div className="flex justify-end gap-2">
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
                              onClick={() => download(attachment)}
                            >
                              <Trans>Download</Trans>
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              destructive
                              disabled={!canDelete || isReadOnly}
                              onClick={() => deleteAttachment(attachment)}
                            >
                              <Trans>Delete</Trans>
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </Td>
                  </Tr>
                ))
              ) : (
                <Tr>
                  <Td
                    colSpan={24}
                    className="py-8 text-muted-foreground text-center"
                  >
                    <Trans>No files uploaded</Trans>
                  </Td>
                </Tr>
              )}
            </Tbody>
          </Table>
          {!isReadOnly && <FileDropzone onDrop={onDrop} />}
        </CardContent>
      </Card>

      <Outlet />
    </>
  );
};

type SupplierInteractionDocumentFormProps = {
  interactionId: string;
  id: string;
  type:
    | "Supplier Quote"
    | "Purchase Order"
    | "Purchase Invoice"
    | "Purchasing Request for Quote";
};

export const useSupplierInteractionDocuments = ({
  id,
  interactionId,
  type
}: SupplierInteractionDocumentFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const { company } = useUser();
  const { carbon } = useCarbon();
  const revalidator = useRevalidator();
  const submit = useSubmit();

  const canDelete = permissions.has({
    [SUPPLIER_INTERACTION_PAGES[type]]: "Full"
  }); // TODO: or is document owner

  const getPath = useCallback(
    (attachment: { name: string }) => {
      return `${
        company.id
      }/supplier-interaction/${interactionId}/${stripSpecialCharacters(
        attachment.name
      )}`;
    },
    [company.id, interactionId]
  );

  const deleteAttachment = useCallback(
    async (attachment: FileObject) => {
      if (!carbon) {
        toast.error("Error deleting file");
        return;
      }
      const { error } = await storage(carbon)
        .company(company.id)
        .remove([getPath(attachment)]);

      if (error) {
        toastError("Error deleting file", error);
        return;
      }

      toast.success(`${attachment.name} deleted successfully`);
      revalidator.revalidate();
    },
    [carbon, getPath, revalidator, company.id]
  );

  const download = useCallback(
    async (attachment: FileObject) => {
      const url = path.to.file.previewFile(`private/${getPath(attachment)}`);
      try {
        await downloadUrl(url, attachment.name);
      } catch (error) {
        toastError(t`Error downloading file`, error);
        logger.error("Error", { error: error });
      }
    },
    [getPath, t]
  );

  const createDocumentRecord = useCallback(
    ({
      path: filePath,
      name,
      size
    }: {
      path: string;
      name: string;
      size: number;
    }) => {
      const formData = new FormData();
      formData.append("path", filePath);
      formData.append("name", name);
      formData.append("size", Math.round(size / 1024).toString());
      formData.append("sourceDocument", type);
      formData.append("sourceDocumentId", id);

      submit(formData, {
        method: "post",
        action: path.to.newDocument,
        navigate: false,
        fetcherKey: `interaction:${name}`
      });
    },
    [id, submit, type]
  );

  const { upload: uploadFiles, isUploading } = useFileUpload();
  const upload = useCallback(
    async (files: File[]) => {
      await uploadFiles(files, {
        getPath,
        onSuccess: (file, uploadedPath) => {
          toast.success(t`Uploaded: ${file.name}`);
          createDocumentRecord({
            path: uploadedPath,
            name: file.name,
            size: file.size
          });
        }
      });
      revalidator.revalidate();
    },
    [uploadFiles, getPath, createDocumentRecord, revalidator, t]
  );

  return {
    canDelete,
    deleteAttachment,
    download,
    upload,
    isUploading,
    getPath
  };
};

const SupplierInteractionDocumentForm = (
  props: SupplierInteractionDocumentFormProps
) => {
  const { company } = useUser();
  const { carbon } = useCarbon();
  const permissions = usePermissions();

  const { upload } = useSupplierInteractionDocuments(props);

  const uploadFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && carbon && company) {
      upload(Array.from(e.target.files));
    }
  };

  return (
    <File
      isDisabled={
        !permissions.has({ [SUPPLIER_INTERACTION_PAGES[props.type]]: "Edit" })
      }
      leftIcon={<LuUpload />}
      onChange={uploadFiles}
      multiple
    >
      <Trans>New</Trans>
    </File>
  );
};

export default SupplierInteractionDocuments;

type OptimisticFileObject = Omit<
  FileObject,
  | "owner"
  | "updated_at"
  | "created_at"
  | "last_accessed_at"
  | "buckets"
  | "metadata"
> & { metadata: { size: number; mimetype: string } };
export const usePendingItems = () => {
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
