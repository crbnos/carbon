// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { partialIdTagStatus } from "@carbon/database/lifecycle";
import { useAction, useLoaderQuery } from "@carbon/query";
import {
  Badge,
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  toast
} from "@carbon/react";
import { SCALE_FORMAT } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import { useEffect, useRef, useState } from "react";
import { LuBan, LuDownload, LuPrinter } from "react-icons/lu";
import { DateTime, PrintButton } from "#/components";
import EmployeeAvatar from "#/components/EmployeeAvatar";
import { usePrinting } from "#/hooks";
import type { loader as partialIdTagsLoader } from "#/routes/api+/partial-id-tags";
import type { action as voidPartialIdTagAction } from "#/routes/x+/partial-id-tag.$id.void";
import type { PartialIdTag } from "#/services/types";
import type { PrinterPlace } from "#/utils/partialIdTags";
import { path } from "#/utils/path";
import { TagDownloadLinks } from "./PartialIdTagsOutcome";

/** A job's partial ID tags: reprint an Active one, or void a wrong one. */
export function PartialIdTagsModal({
  jobId,
  place,
  open,
  onClose
}: {
  jobId: string;
  /** Where the Reprint printer is picked. */
  place: PrinterPlace;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <ModalContent size="large">
        <ModalHeader>
          <ModalTitle>
            <Trans>Partial ID Tags</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>The job's partial ID tags, newest first</Trans>
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <PartialIdTagsBody jobId={jobId} place={place} />
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" size="lg" onClick={onClose}>
            <Trans>Close</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function PartialIdTagsBody({
  jobId,
  place
}: {
  jobId: string;
  place: PrinterPlace;
}) {
  const { t } = useLingui();
  const query = useLoaderQuery<typeof partialIdTagsLoader>(
    path.to.api.partialIdTags(jobId),
    // A tag saved or voided at another station marks nothing stale here.
    { refetchOnMount: "always" }
  );
  const onDownload = useRefetchOnReturn(query.refetch);
  // The tag whose Void waits for its confirmation; one at a time.
  const [confirming, setConfirming] = useState<string | null>(null);
  const voidTag = useAction<typeof voidPartialIdTagAction>({
    onSuccess: () => toast.success(t`Tag voided`),
    onError: (data) => toast.error(data.message || t`Failed to void the tag`)
  });

  if (query.isError) {
    return (
      <p className="py-8 text-center text-sm text-destructive">
        <Trans>
          Failed to load the partial ID tags. Close this and try again.
        </Trans>
      </p>
    );
  }
  if (!query.data) {
    return (
      <div className="flex justify-center py-8">
        <Spinner className="size-6" aria-label={t`Loading...`} />
      </div>
    );
  }
  if (query.data.tags.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        <Trans>No partial ID tags for this job</Trans>
      </p>
    );
  }
  return (
    <ul className="divide-y rounded-lg border">
      {query.data.tags.map((tag) => (
        <PartialIdTagItem
          key={tag.id}
          tag={tag}
          place={place}
          onDownload={onDownload}
          isConfirming={confirming === tag.id}
          isVoiding={
            voidTag.isPending &&
            voidTag.formAction === path.to.partialIdTagVoid(tag.id)
          }
          isBusy={voidTag.isPending}
          onVoid={() => setConfirming(tag.id)}
          onKeep={() => setConfirming(null)}
          onConfirmVoid={() => {
            setConfirming(null);
            voidTag.submit(null, {
              method: "post",
              action: path.to.partialIdTagVoid(tag.id)
            });
          }}
        />
      ))}
    </ul>
  );
}

/**
 * A download opens in a new window and records its print row as it is served,
 * after the click: read the list at the click, and again when the operator
 * comes back to this window, so the download shows in the tag's prints.
 */
function useRefetchOnReturn(refetch: () => unknown) {
  const armed = useRef(false);
  useEffect(() => {
    const onReturn = () => {
      if (!armed.current || document.visibilityState === "hidden") return;
      armed.current = false;
      refetch();
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [refetch]);
  return () => {
    armed.current = true;
    refetch();
  };
}

function PartialIdTagItem({
  tag,
  place,
  onDownload,
  isConfirming,
  isVoiding,
  isBusy,
  onVoid,
  onKeep,
  onConfirmVoid
}: {
  tag: PartialIdTag;
  place: PrinterPlace;
  onDownload: () => void;
  isConfirming: boolean;
  isVoiding: boolean;
  isBusy: boolean;
  onVoid: () => void;
  onKeep: () => void;
  onConfirmVoid: () => void;
}) {
  const { t } = useLingui();
  const { printerRoutes } = usePrinting();
  const numberFormatter = useNumberFormatter(SCALE_FORMAT);
  const quantity = numberFormatter.format(tag.quantity);
  const n = tag.containerNumber;
  const count = tag.containerCount;
  const tagNumber = tag.partialIdTagId ?? tag.id;
  const isVoid = tag.status === "Void";
  // A void tag never prints again (`resolvePartialIdTagData`).
  const canReprint = tag.status === "Active";
  // `next`, not `can`: `can` also accepts staying put, so a Void tag would pass.
  const canVoid = partialIdTagStatus.next(tag.status).includes("Void");

  return (
    <li className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-2">
            <span className="font-mono text-base/6 font-medium">
              {tagNumber}
            </span>
            {isVoid ? (
              <Badge variant="red">
                <Trans>Void</Trans>
              </Badge>
            ) : (
              <Badge variant="green">
                <Trans>Active</Trans>
              </Badge>
            )}
          </span>
          {tag.jobOperation?.description && (
            <span className="text-sm text-muted-foreground">
              {tag.jobOperation.description}
            </span>
          )}
          <span className="text-sm tabular-nums">
            {quantity} {tag.unitOfMeasureCode}
            <span className="ml-3 text-muted-foreground">
              {t`${n} of ${count}`}
            </span>
          </span>
          {tag.remarks && <span className="text-sm">{tag.remarks}</span>}
        </div>
        {(canReprint || canVoid) && (
          <div className="flex flex-wrap items-center gap-2">
            {isConfirming ? (
              <>
                <Button
                  variant="destructive"
                  size="lg"
                  aria-label={t`Confirm void of ${tagNumber}`}
                  onClick={onConfirmVoid}
                >
                  <Trans>Confirm void</Trans>
                </Button>
                <Button variant="secondary" size="lg" onClick={onKeep}>
                  <Trans>Keep</Trans>
                </Button>
              </>
            ) : (
              <>
                {canReprint &&
                  (printerRoutes.length > 0 ? (
                    <PrintButton
                      sourceDocument="PartialIdTag"
                      sourceDocumentId={tag.id}
                      locationId={place.locationId}
                      context="workCenter"
                      workCenterId={place.workCenterId}
                      size="lg"
                      // The tag's number names the button among the rows'.
                      label={
                        <>
                          <Trans>Reprint</Trans>
                          <span className="sr-only"> {tagNumber}</span>
                        </>
                      }
                    />
                  ) : (
                    // No printer: the tag's own 4x6 files, not PrintButton's
                    // label sizes, which would all download the same 4x6.
                    <TagDownloadLinks
                      ids={[tag.id]}
                      name={tagNumber}
                      className=""
                      onDownload={onDownload}
                    />
                  ))}
                {canVoid && (
                  <Button
                    variant="secondary"
                    size="lg"
                    leftIcon={<LuBan />}
                    aria-label={t`Void ${tagNumber}`}
                    isDisabled={isBusy}
                    isLoading={isVoiding}
                    onClick={onVoid}
                  >
                    <Trans>Void</Trans>
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        <EmployeeAvatar employeeId={tag.createdBy} />
        <DateTime value={tag.createdAt} variant="absolute" />
      </div>
      {isVoid && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span>
            <Trans>Voided</Trans>
          </span>
          <EmployeeAvatar employeeId={tag.voidedBy} />
          {tag.voidedAt && <DateTime value={tag.voidedAt} variant="absolute" />}
        </div>
      )}
      <PartialIdTagPrints
        tagNumber={tagNumber}
        prints={tag.partialIdTagPrint}
      />
    </li>
  );
}

/** Who printed a tag and how, newest first: each printer print and download. */
function PartialIdTagPrints({
  tagNumber,
  prints
}: {
  tagNumber: string;
  prints: PartialIdTag["partialIdTagPrint"];
}) {
  const { t } = useLingui();

  if (prints.length === 0) {
    return (
      <span className="text-sm text-muted-foreground">
        <Trans>Not printed yet</Trans>
      </span>
    );
  }

  return (
    <ul
      aria-label={t`Prints of ${tagNumber}`}
      className="flex flex-col gap-1 text-sm text-muted-foreground"
    >
      {prints.map((print) => {
        const printerName = print.printerName;
        return (
          <li
            key={print.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1"
          >
            {print.output === "Printer" ? (
              <LuPrinter className="size-4 shrink-0" />
            ) : (
              <LuDownload className="size-4 shrink-0" />
            )}
            <span>
              {print.output === "PDF"
                ? t`Downloaded as PDF`
                : print.output === "ZPL"
                  ? t`Downloaded as ZPL`
                  : printerName
                    ? t`Printed on ${printerName}`
                    : t`Printed`}
            </span>
            <EmployeeAvatar employeeId={print.createdBy} />
            <DateTime value={print.createdAt} variant="absolute" />
          </li>
        );
      })}
    </ul>
  );
}
