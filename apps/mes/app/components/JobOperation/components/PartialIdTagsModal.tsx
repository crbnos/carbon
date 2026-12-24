// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { partialIdTagStatus } from "@carbon/database/lifecycle";
import { useAction, useLoaderQuery, useTableChanges } from "@carbon/query";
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
import { type RefObject, useCallback, useId, useRef, useState } from "react";
import { LuBan, LuDownload, LuPrinter, LuTag } from "react-icons/lu";
import { DateTime, PrintButton } from "#/components";
import EmployeeAvatar from "#/components/EmployeeAvatar";
import { usePartialIdTagSave } from "#/components/JobOperation/hooks/usePartialIdTagSave";
import { useReturnFocus } from "#/components/JobOperation/hooks/useReturnFocus";
import { usePrinting, useUser } from "#/hooks";
import type { loader as partialIdTagsLoader } from "#/routes/api+/partial-id-tags";
import type { action as voidPartialIdTagAction } from "#/routes/x+/partial-id-tag.$id.void";
import type { PartialIdTag, UntaggedLog } from "#/services/types";
import {
  linesMatch,
  MAX_UNTAGGED_LOGS,
  type PrinterPlace,
  tagLaterBlock
} from "#/utils/partialIdTags";
import { path } from "#/utils/path";
import { PartialIdTagFields, usePartialIdTagDraft } from "./PartialIdTagFields";
import { PartialIdTagsOutcome, TagDownloadLinks } from "./PartialIdTagsOutcome";

type TagSave = ReturnType<typeof usePartialIdTagSave>;

/** Where the operator's untagged logs are tagged: the operation on screen. */
type TagLater = {
  jobOperationId: string;
  /** A batch part's tags name its lot. */
  isBatchPart: boolean;
  /** The lot open on the screen; null when none is. */
  lotId: string | null;
  /** Under an ability Block the save refuses every production write. */
  abilityBlocked: boolean;
};

/**
 * A job's partial ID tags: reprint an Active one, or void a wrong one. Also
 * the operator's own logs on this operation that have no tags (made with the
 * switch off, from the Batch Complete grid, or whose tag save was lost), each
 * tagged here as Log Completed would have.
 */
export function PartialIdTagsModal({
  jobId,
  place,
  tagLater,
  returnFocusRef,
  open,
  onClose
}: {
  jobId: string;
  /** Where the Reprint and tag printers are picked. */
  place: PrinterPlace;
  tagLater: TagLater;
  // Where focus goes on close when the control that opened the modal is gone
  // (an item in a sheet that closed as the modal opened).
  returnFocusRef?: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
}) {
  const focus = useReturnFocus(returnFocusRef);
  // The save of a log tagged here: lifted so Close waits for it, as Log
  // Completed's does, and its outcome is never lost to a closed modal.
  const tagSave = usePartialIdTagSave();
  // The log being tagged; null shows the list.
  const [tagging, setTagging] = useState<UntaggedLog | null>(null);
  const close = () => {
    if (!tagSave.isSettled()) return;
    setTagging(null);
    onClose();
  };
  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) close();
      }}
    >
      <ModalContent
        size="large"
        onOpenAutoFocus={focus.onOpenAutoFocus}
        onCloseAutoFocus={focus.onCloseAutoFocus}
      >
        <ModalHeader>
          <ModalTitle>
            <Trans>Partial ID Tags</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>The job's partial ID tags, newest first</Trans>
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <PartialIdTagsBody
            jobId={jobId}
            place={place}
            tagLater={tagLater}
            tagSave={tagSave}
            tagging={tagging}
            onTag={setTagging}
            onDoneTagging={() => setTagging(null)}
          />
        </ModalBody>
        <ModalFooter>
          <Button
            variant="secondary"
            size="lg"
            isDisabled={tagSave.isSaving}
            onClick={close}
          >
            <Trans>Close</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function PartialIdTagsBody({
  jobId,
  place,
  tagLater,
  tagSave,
  tagging,
  onTag,
  onDoneTagging
}: {
  jobId: string;
  place: PrinterPlace;
  tagLater: TagLater;
  tagSave: TagSave;
  tagging: UntaggedLog | null;
  onTag: (log: UntaggedLog) => void;
  onDoneTagging: () => void;
}) {
  const { t } = useLingui();
  const query = useLoaderQuery<typeof partialIdTagsLoader>(
    path.to.api.partialIdTags(jobId, tagLater.jobOperationId),
    // A tag saved or voided at another station marks nothing stale here.
    { refetchOnMount: "always" }
  );
  // A print recorded once the printer took it, a download, or a void at
  // another station: each changes this list without an action here.
  const { company } = useUser();
  useTableChanges({
    companyId: company.id,
    table: "partialIdTagPrint",
    onChange: () => void query.refetch()
  });
  useTableChanges({
    companyId: company.id,
    table: "partialIdTag",
    onChange: () => void query.refetch()
  });
  // The tag whose Void waits for its confirmation; one at a time.
  const [confirming, setConfirming] = useState<string | null>(null);
  // Logs tagged here: kept out of the untagged list until the re-read drops them.
  const [tagged, setTagged] = useState<ReadonlySet<string>>(() => new Set());
  // Back from tagging a log: the list's first heading takes focus once.
  const focusOnReturn = useRef(false);
  const takeFocus = (node: HTMLElement | null) => {
    if (node && focusOnReturn.current) {
      focusOnReturn.current = false;
      node.focus();
    }
  };
  const voidTag = useAction<typeof voidPartialIdTagAction>({
    onSuccess: () => toast.success(t`Tag voided`),
    onError: (data) => toast.error(data.message || t`Failed to void the tag`)
  });

  // Before the read's state: a re-read that fails while a log is tagged
  // keeps the form and its outcome.
  if (tagging) {
    return (
      <TagLogForm
        key={tagging.id}
        log={tagging}
        place={place}
        tagLater={tagLater}
        tagSave={tagSave}
        onSaved={() => setTagged((ids) => new Set(ids).add(tagging.id))}
        onDone={() => {
          focusOnReturn.current = true;
          onDoneTagging();
          // Realtime re-reads too; this covers a change it has not sent yet.
          void query.refetch();
        }}
      />
    );
  }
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
  const untagged = query.data.untagged.filter((log) => !tagged.has(log.id));
  return (
    <div className="flex flex-col gap-6">
      {untagged.length > 0 && (
        <UntaggedLogs
          logs={untagged}
          tagLater={tagLater}
          headingRef={takeFocus}
          onTag={onTag}
        />
      )}
      <PartialIdTagList
        tags={query.data.tags}
        headingRef={untagged.length > 0 ? undefined : takeFocus}
        showHeading={untagged.length > 0}
        place={place}
        confirming={confirming}
        voidTag={voidTag}
        onConfirming={setConfirming}
      />
    </div>
  );
}

/**
 * The operator's own logs on this operation that no tag names, newest first,
 * each with Tag. Disabled, with the reason, when the save would refuse it.
 */
function UntaggedLogs({
  logs,
  tagLater,
  headingRef,
  onTag
}: {
  logs: UntaggedLog[];
  tagLater: TagLater;
  headingRef: (node: HTMLElement | null) => void;
  onTag: (log: UntaggedLog) => void;
}) {
  const { t } = useLingui();
  const headingId = useId();
  const reasonId = useId();
  const numberFormatter = useNumberFormatter(SCALE_FORMAT);
  const block = tagLaterBlock(tagLater);
  const max = MAX_UNTAGGED_LOGS;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="text-base font-medium outline-none"
      >
        <Trans>Logged without tags</Trans>
      </h3>
      <p className="text-sm text-muted-foreground">
        <Trans>
          Quantities you logged on this operation that have no tags. Tag one to
          split it into containers and print its tags.
        </Trans>
      </p>
      {block && (
        <p id={reasonId} className="text-sm text-muted-foreground">
          {block === "ability"
            ? t`You don't have this operation's ability, so you cannot tag its logs`
            : t`Open a lot on this operation to tag its logs: a batch part's tags name its lot`}
        </p>
      )}
      <ul className="divide-y rounded-lg border">
        {logs.map((log) => {
          const quantity = numberFormatter.format(log.quantity);
          return (
            <li
              key={log.id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-3"
            >
              <div className="flex flex-col gap-1">
                <span className="text-base/6 font-medium tabular-nums">
                  {quantity} {log.unitOfMeasureCode}
                </span>
                <span className="text-sm text-muted-foreground">
                  <DateTime value={log.createdAt} variant="absolute" />
                </span>
              </div>
              <Button
                variant="secondary"
                size="lg"
                leftIcon={<LuTag />}
                isDisabled={block !== null}
                aria-describedby={block ? reasonId : undefined}
                onClick={() => onTag(log)}
              >
                <Trans>Tag</Trans>
                <span className="sr-only">
                  {" "}
                  {quantity} {log.unitOfMeasureCode}
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
      {logs.length >= max && (
        <p className="text-sm text-muted-foreground">
          {t`Showing your newest ${max} logs without tags`}
        </p>
      )}
    </section>
  );
}

/**
 * Tags one logged quantity, as Log Completed would have: the quantity is the
 * log's and fixed; the quantity per container, the lines, the remarks and the
 * printer as in that dialog. Saved through the same route, with a key of its
 * own, naming the log.
 */
function TagLogForm({
  log,
  place,
  tagLater,
  tagSave,
  onSaved,
  onDone
}: {
  log: UntaggedLog;
  place: PrinterPlace;
  tagLater: TagLater;
  tagSave: TagSave;
  onSaved: () => void;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const numberFormatter = useNumberFormatter(SCALE_FORMAT);
  const draft = usePartialIdTagDraft({ total: log.quantity, place });
  // Sent: the fields lock, and the outcome shows (Try again on a failure).
  const [sent, setSent] = useState(false);
  const quantity = numberFormatter.format(log.quantity);
  const unit = log.unitOfMeasureCode ?? "";
  const outcome = tagSave.outcome;
  const isSaved = sent && outcome.status === "saved";
  // Stable, so it focuses once as the form mounts, never on a later render.
  const focusOnOpen = useCallback(
    (node: HTMLElement | null) => node?.focus(),
    []
  );

  const send = () => {
    tagSave.take({
      body: {
        jobOperationId: tagLater.jobOperationId,
        ...(tagLater.isBatchPart && tagLater.lotId
          ? { trackedEntityId: tagLater.lotId }
          : {}),
        ...(draft.printerRoute
          ? { printerRouteId: draft.printerRoute.id }
          : {}),
        lines: draft.lines.map(({ quantity, remarks }) => ({
          quantity,
          remarks
        }))
      },
      printerName: draft.printerRoute?.name ?? null
    });
    tagSave.saveLog(log.id);
    setSent(true);
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Focus lands here as the form opens, so a screen reader hears which log. */}
      <h3
        ref={focusOnOpen}
        tabIndex={-1}
        className="text-base font-medium outline-none"
      >
        {t`Tag ${quantity} ${unit}`}
      </h3>
      <p className="text-sm text-muted-foreground">
        <Trans>
          Logged <DateTime value={log.createdAt} variant="absolute" />
        </Trans>
      </p>
      <PartialIdTagFields
        draft={draft}
        total={log.quantity}
        formatOptions={SCALE_FORMAT}
        isDisabled={sent}
      />
      {sent && (
        <PartialIdTagsOutcome
          save={outcome}
          printerName={tagSave.printerName}
          onRetry={tagSave.save}
        />
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          size="lg"
          isDisabled={tagSave.isSaving}
          onClick={() => {
            if (isSaved) onSaved();
            onDone();
          }}
        >
          {isSaved ? <Trans>Done</Trans> : <Trans>Back</Trans>}
        </Button>
        {!sent && (
          <Button
            size="lg"
            leftIcon={<LuTag />}
            isDisabled={!linesMatch(log.quantity, draft.lines)}
            onClick={send}
          >
            <Trans>Save tags</Trans>
          </Button>
        )}
      </div>
    </div>
  );
}

/** The job's tags, newest first. */
function PartialIdTagList({
  tags,
  headingRef,
  showHeading,
  place,
  confirming,
  voidTag,
  onConfirming
}: {
  tags: PartialIdTag[];
  headingRef: ((node: HTMLElement | null) => void) | undefined;
  /** Beside the untagged logs, the tags take a heading of their own. */
  showHeading: boolean;
  place: PrinterPlace;
  confirming: string | null;
  voidTag: ReturnType<typeof useAction<typeof voidPartialIdTagAction>>;
  onConfirming: (id: string | null) => void;
}) {
  const heading = (
    <h3
      ref={headingRef}
      tabIndex={-1}
      className={showHeading ? "text-base font-medium outline-none" : "sr-only"}
    >
      <Trans>Tags</Trans>
    </h3>
  );
  if (tags.length === 0) {
    return (
      <section className="flex flex-col gap-2">
        {heading}
        <p className="py-8 text-center text-sm text-muted-foreground">
          <Trans>No partial ID tags for this job</Trans>
        </p>
      </section>
    );
  }
  return (
    <section className="flex flex-col gap-2">
      {heading}
      <ul className="divide-y rounded-lg border">
        {tags.map((tag) => (
          <PartialIdTagItem
            key={tag.id}
            tag={tag}
            place={place}
            isConfirming={confirming === tag.id}
            isVoiding={
              voidTag.isPending &&
              voidTag.formAction === path.to.partialIdTagVoid(tag.id)
            }
            isBusy={voidTag.isPending}
            onVoid={() => onConfirming(tag.id)}
            onKeep={() => onConfirming(null)}
            onConfirmVoid={() => {
              onConfirming(null);
              voidTag.submit(null, {
                method: "post",
                action: path.to.partialIdTagVoid(tag.id)
              });
            }}
          />
        ))}
      </ul>
    </section>
  );
}

function PartialIdTagItem({
  tag,
  place,
  isConfirming,
  isVoiding,
  isBusy,
  onVoid,
  onKeep,
  onConfirmVoid
}: {
  tag: PartialIdTag;
  place: PrinterPlace;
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
                    <TagDownloadLinks ids={[tag.id]} name={tagNumber} />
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
