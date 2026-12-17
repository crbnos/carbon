// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { convertKbToString, storage } from "@carbon/files";
import { useRevalidator } from "@carbon/query";
import {
  Badge,
  HStack,
  IconButton,
  Spinner,
  Subheading,
  toastError,
  VStack
} from "@carbon/react";
import {
  PO_EMAIL_ATTACHMENT_LIMIT_MB,
  PO_EMAIL_ATTACHMENT_WARN_MB
} from "@carbon/utils/const";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback, useMemo } from "react";
import { useDropzone } from "react-dropzone";
import { LuCloudUpload, LuFileText, LuX } from "react-icons/lu";
import { useUser } from "~/hooks";

export type ResolvedAttachmentItem = {
  source: "company" | "supplier" | "item" | "po";
  name: string;
  size: number | null;
  path: string;
};

const sourceLabel: Record<ResolvedAttachmentItem["source"], string> = {
  company: "From Company",
  supplier: "From Supplier",
  item: "From Item",
  po: "Ad-hoc"
};

type AttachmentsListProps = {
  /** Stores the dropped files and records them on the document. */
  onUpload: (files: File[]) => void;
  isUploading: boolean;
  pinned?: Array<{ name: string; sizeKb?: number; label?: string }>;
  attachments: ResolvedAttachmentItem[];
};

const WARN_KB = PO_EMAIL_ATTACHMENT_WARN_MB * 1024;
const LIMIT_KB = PO_EMAIL_ATTACHMENT_LIMIT_MB * 1024;

const sourceBadgeVariant: Record<
  ResolvedAttachmentItem["source"],
  "blue" | "green" | "orange" | "purple"
> = {
  po: "blue",
  item: "green",
  supplier: "orange",
  company: "purple"
};

export default function AttachmentsList({
  onUpload,
  isUploading,
  pinned = [],
  attachments
}: AttachmentsListProps) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const { company } = useUser();
  const revalidator = useRevalidator();

  const totalKb = useMemo(() => {
    const pinnedKb = pinned.reduce((sum, p) => sum + (p.sizeKb ?? 0), 0);
    const attKb = attachments.reduce((sum, a) => sum + (a.size ?? 0), 0);
    return pinnedKb + attKb;
  }, [attachments, pinned]);

  const overLimit = totalKb > LIMIT_KB;
  const warning = totalKb > WARN_KB && !overLimit;

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: onUpload,
    multiple: true
  });

  const onRemovePoFile = useCallback(
    async (a: ResolvedAttachmentItem) => {
      if (!carbon) return;
      const { error } = await storage(carbon)
        .company(company.id)
        .remove([a.path]);
      if (error) {
        toastError(t`Error removing file`, error);
      } else {
        revalidator.revalidate();
      }
    },
    [carbon, company.id, revalidator, t]
  );

  return (
    <VStack spacing={2} className="w-full">
      <Subheading variant="heavy" className="block">
        <Trans>Attachments</Trans>
      </Subheading>

      <VStack spacing={1} className="w-full">
        {pinned.map((p) => (
          <HStack
            key={`pinned-${p.name}`}
            className="w-full justify-between border rounded-md px-3 py-2 bg-muted/30"
          >
            <HStack className="gap-2">
              <LuFileText className="flex-shrink-0 text-muted-foreground" />
              <span className="text-sm font-medium truncate max-w-[200px]">
                {p.name}
              </span>
              <Badge variant="gray" className="flex-shrink-0">
                {p.label ?? t`PO PDF`}
              </Badge>
            </HStack>
            <span className="text-xs font-mono text-muted-foreground flex-shrink-0 ml-2 whitespace-nowrap">
              {p.sizeKb ? convertKbToString(p.sizeKb) : "--"}
            </span>
          </HStack>
        ))}

        {attachments.length === 0 && pinned.length === 0 && (
          <div className="text-sm text-muted-foreground italic px-3 py-2">
            <Trans>No attachments.</Trans>
          </div>
        )}

        {attachments.map((a) => (
          <HStack
            key={a.path}
            className="w-full justify-between border rounded-md px-3 py-2"
          >
            <HStack className="gap-2">
              <LuFileText className="flex-shrink-0 text-muted-foreground" />
              <span className="text-sm truncate max-w-[200px]">{a.name}</span>
              <Badge
                variant={sourceBadgeVariant[a.source]}
                className="flex-shrink-0"
              >
                {sourceLabel[a.source]}
              </Badge>
            </HStack>
            <HStack className="gap-2 flex-shrink-0 ml-2">
              <span className="text-xs font-mono text-muted-foreground whitespace-nowrap">
                {a.size != null ? convertKbToString(a.size) : "--"}
              </span>
              {a.source === "po" && (
                <IconButton
                  aria-label={t`Remove`}
                  icon={<LuX />}
                  size="sm"
                  variant="ghost"
                  onClick={() => onRemovePoFile(a)}
                />
              )}
            </HStack>
          </HStack>
        ))}
      </VStack>

      <div
        {...getRootProps()}
        className={`mt-2 w-full border-2 border-dashed rounded-md p-4 text-center cursor-pointer transition-colors ${
          isDragActive
            ? "border-primary bg-primary/10"
            : "border-muted hover:border-primary/50"
        }`}
      >
        <input {...getInputProps()} />
        {isUploading ? (
          <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner /> <Trans>Uploading…</Trans>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1 text-sm text-muted-foreground">
            <LuCloudUpload className="h-6 w-6" />
            <Trans>Drag &amp; drop files, or click to browse</Trans>
          </div>
        )}
      </div>

      <div
        className={`w-full text-xs font-mono ${
          overLimit
            ? "text-destructive"
            : warning
              ? "text-amber-700"
              : "text-muted-foreground"
        }`}
      >
        {convertKbToString(totalKb)} / {convertKbToString(LIMIT_KB)}
        {overLimit && (
          <span className="ml-2">
            <Trans>
              Exceeds {PO_EMAIL_ATTACHMENT_LIMIT_MB} MB total — remove some
              attachments to send.
            </Trans>
          </span>
        )}
        {warning && (
          <span className="ml-2">
            <Trans>Approaching {PO_EMAIL_ATTACHMENT_LIMIT_MB} MB cap.</Trans>
          </span>
        )}
      </div>
    </VStack>
  );
}
