// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { storage } from "@carbon/files";
import { TiptapText } from "@carbon/files/markdown";
import {
  Combobox,
  DateTimePicker,
  Hidden,
  Input as InputField,
  Number,
  Select,
  Submit,
  ValidatedForm
} from "@carbon/form";
import { useAction } from "@carbon/query";
import type { JSONContent } from "@carbon/react";
import {
  Button,
  cn,
  generateHTML,
  IconButton,
  ImageZoomViewer,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Switch,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  toast,
  toastError,
  useDisclosure,
  VStack
} from "@carbon/react";
import {
  isCurrentStepFile,
  parsePhotoCaptures
} from "@carbon/utils/photo-captures";
import { stripSpecialCharacters } from "@carbon/utils/string";
import {
  documentHasImages,
  parseMentionsFromDocument
} from "@carbon/utils/tiptap";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import { nanoid } from "nanoid";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  LuCamera,
  LuCheck,
  LuChevronDown,
  LuChevronRight,
  LuCircleCheck,
  LuFile,
  LuPaperclip,
  LuTrash
} from "react-icons/lu";
import { useFetcher } from "react-router";
import { DateTime } from "#/components";
import { PassFailButtons } from "#/components/Inspection/PassFail";
import ItemThumbnail from "#/components/ItemThumbnail";
import { useUser } from "#/hooks";
import {
  measurementStepRecordValidator,
  stepRecordValidator
} from "#/services/models";
import type { CorrectionSuggestion } from "#/services/operations.service";
import type { JobOperationStep } from "#/services/types";
import { useItems, usePeople } from "#/stores";
import { getPrivateUrl, path } from "#/utils/path";
import FileDropzone from "../../FileDropzone";
import { CorrectionPrompt } from "./CorrectionPrompt";
import type { PhotoSequenceFile } from "./PhotoSequence";
import {
  EarlierPhotos,
  missingRequiredPhotos,
  PhotoSequence,
  photoSequenceFiles,
  usePhotoCountLabel
} from "./PhotoSequence";

// Reference-image annotation pins (mirrors ImageZoomViewer's Annotation shape). The
// slide row stores these as JSON, so we cast when passing them to the viewer.
type SlideAnnotation = {
  id: string;
  x: number;
  y: number;
  label?: string | null;
  color?: string | null;
  toolId?: string | null;
};

/**
 * An empty step description is persisted by the ERP editors as
 * JSON.stringify({}) === "{}" (and some legacy rows carry it as a tiptap doc
 * whose only text is literally "{}"). Treat an empty object, empty doc, or
 * "{}"-only text as "no description" so we render nothing instead of a bare "{}".
 */
export function hasStepDescription(
  description: JobOperationStep["description"]
): boolean {
  if (!description) return false;
  const doc = description as JSONContent;
  const text = TiptapText(doc).toString().trim();
  if (text.length > 0 && text !== "{}") return true;
  if (parseMentionsFromDocument(doc).length > 0) return true;
  // A step's reference imagery is frequently an image-only description (no text,
  // no @-mention). Without this the description block — and its <img> — is hidden.
  return documentHasImages(doc);
}

/**
 * The limits a Measurement must fall within, in its unit, as the step lists
 * and the record windows state them. Both limits are inclusive: a value equal
 * to either one passes.
 */
export function useMeasurementLimits(step: {
  minValue: number | null;
  maxValue: number | null;
  unitOfMeasureCode: string | null;
}) {
  const { t } = useLingui();
  const { minValue, maxValue } = step;
  const unitOfMeasureCode = step.unitOfMeasureCode ?? "";
  if (minValue !== null && maxValue !== null) {
    return t`Must be between ${minValue} and ${maxValue} ${unitOfMeasureCode}`;
  }
  if (minValue !== null)
    return t`Must be at least ${minValue} ${unitOfMeasureCode}`;
  if (maxValue !== null)
    return t`Must be at most ${maxValue} ${unitOfMeasureCode}`;
  return null;
}

/**
 * The moment the operator records this step, brings the next unrecorded step
 * into view and focuses its action, so they never hunt for it. Only on a
 * change of this step's own record set (not a unit switch, nor another
 * operator's record arriving over realtime).
 */
function useAdvanceOnRecord(
  rowRef: RefObject<HTMLDivElement | null>,
  recordedByMe: boolean,
  activeStep: number
) {
  const prev = useRef({ recordedByMe, activeStep });
  useEffect(() => {
    const was = prev.current;
    prev.current = { recordedByMe, activeStep };
    if (was.activeStep !== activeStep || was.recordedByMe || !recordedByMe)
      return;
    let next = rowRef.current?.nextElementSibling;
    while (next && next.getAttribute("data-recorded") === "true") {
      next = next.nextElementSibling;
    }
    if (!(next instanceof HTMLElement)) return;
    next.scrollIntoView({ behavior: "smooth", block: "center" });
    next
      .querySelector<HTMLElement>("[data-step-action]")
      ?.focus({ preventScroll: true });
  }, [recordedByMe, activeStep, rowRef]);
}

/** Images on the step: slides, or pictures in its description. */
export function stepHasMedia(step: JobOperationStep) {
  return (
    (step.jobOperationStepSlide ?? []).some((slide) => !!slide.imagePath) ||
    documentHasImages(step.description as JSONContent)
  );
}

type StepActionProps = {
  step: JobOperationStep;
  stepNumber?: number;
  activeStep: number;
  /** The serial unit the record is for; the server keys the record by it. */
  unitId?: string;
  onRecord: (step: JobOperationStep) => void;
  onDelete: (step: JobOperationStep) => void;
  // The operator may not record on this operation (ability policy 'block')
  disabled?: boolean;
  /** The first step not yet recorded: the one action the screen leads with. */
  isNext?: boolean;
};

/** Order and state in one mark: the number, or a check once done. */
function StepMark({
  number,
  done,
  isNext,
  className
}: {
  number?: number;
  done: boolean;
  isNext: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full font-semibold tabular-nums",
        done
          ? "bg-emerald-600 text-white"
          : isNext
            ? "bg-foreground text-background"
            : "border border-border text-muted-foreground",
        className
      )}
    >
      {done ? <LuCheck className="size-4" /> : number}
    </span>
  );
}

/** Record / Complete a step, or update and delete its record. */
function StepAction({
  step,
  stepNumber,
  activeStep,
  unitId,
  onRecord,
  onDelete,
  disabled = false,
  isNext = false
}: StepActionProps) {
  const { t } = useLingui();
  const fetcher = useFetcher<{ success: boolean }>();
  const user = useUser();
  const { name, type } = step;
  // "step 2: Torque bolts" — names which step each action acts on.
  const stepLabel =
    stepNumber === undefined ? name : t`step ${stepNumber}: ${name}`;
  const record = step.jobOperationStepRecord.find(
    (r) => r.index === activeStep
  );
  const variant = isNext ? "primary" : "outline";

  if (record) {
    const notMine = disabled || record.createdBy !== user?.id;
    return (
      <>
        {type !== "Task" && (
          <Button
            variant="ghost"
            size="lg"
            isDisabled={notMine}
            onClick={() => onRecord(step)}
            aria-label={t`Update ${stepLabel}`}
          >
            <Trans>Update</Trans>
          </Button>
        )}
        <IconButton
          aria-label={t`Delete ${stepLabel}`}
          variant="ghost"
          size="lg"
          icon={<LuTrash />}
          isDisabled={notMine}
          onClick={() => onDelete(step)}
        />
      </>
    );
  }
  if (type === "Task") {
    return (
      <fetcher.Form method="post" action={path.to.record}>
        <input type="hidden" name="index" value={activeStep} />
        {unitId && (
          <input type="hidden" name="trackedEntityId" value={unitId} />
        )}
        <input type="hidden" name="jobOperationStepId" value={step.id} />
        <input type="hidden" name="booleanValue" value="true" />
        <Button
          type="submit"
          variant={variant}
          size="lg"
          leftIcon={<LuCheck />}
          isLoading={fetcher.state !== "idle"}
          isDisabled={disabled || fetcher.state !== "idle"}
          data-step-action
          aria-label={t`Complete ${stepLabel}`}
        >
          <Trans>Complete</Trans>
        </Button>
      </fetcher.Form>
    );
  }
  return (
    <Button
      variant={variant}
      size="lg"
      isDisabled={disabled}
      onClick={() => onRecord(step)}
      data-step-action
      aria-label={t`Record ${stepLabel}`}
    >
      <Trans>Record</Trans>
    </Button>
  );
}

export function StepsListItem({
  className,
  operationId,
  compact = false,
  isSelected = false,
  onSelect,
  ...actionProps
}: StepActionProps & {
  operationId?: string;
  className: string;
  /**
   * From md, the step's media shows in the focus pane, not the row: the row
   * is a one-line entry that selects it. Phones keep the media inline.
   */
  compact?: boolean;
  isSelected?: boolean;
  onSelect?: () => void;
}) {
  const { step, activeStep, stepNumber, isNext = false } = actionProps;
  const user = useUser();
  const { name, description, type } = step;
  const limits = useMeasurementLimits(step);
  const hasDescription = hasStepDescription(description);
  const record = step.jobOperationStepRecord.find(
    (r) => r.index === activeStep
  );
  // Open while there is work to do; a done step folds to its result. In an
  // image-heavy list (compact) a step with pictures opens only when it is
  // next, so a phone is not a wall of them; text stays open.
  const foldsMedia = compact && stepHasMedia(step);
  const disclosure = useDisclosure({
    defaultIsOpen: hasDescription && !record && (!foldsMedia || isNext)
  });
  const rowRef = useRef<HTMLDivElement>(null);
  useAdvanceOnRecord(
    rowRef,
    !!record && record.createdBy === user?.id,
    activeStep
  );

  if (!operationId) return null;

  return (
    <div
      ref={rowRef}
      data-recorded={!!record}
      aria-current={isSelected ? "step" : undefined}
      // The whole row selects, except its own controls.
      onClick={
        onSelect
          ? (e) => {
              if (!(e.target as HTMLElement).closest("button,a,input,form"))
                onSelect();
            }
          : undefined
      }
      className={cn(
        "border-b px-4 py-4 lg:px-5",
        isNext && "bg-primary/[0.04]",
        onSelect && "md:cursor-pointer md:hover:bg-muted/50",
        isSelected &&
          "md:bg-muted/60 md:shadow-[inset_3px_0_0_hsl(var(--foreground))]",
        className
      )}
    >
      <div className="flex w-full flex-wrap items-start gap-3 @md:flex-nowrap">
        <StepMark
          number={stepNumber}
          done={!!record}
          isNext={isNext}
          className="mt-0.5 size-7 text-xs"
        />
        <div className="flex min-w-0 flex-1 basis-0 flex-col gap-0.5 pt-1">
          {onSelect ? (
            <button
              type="button"
              onClick={onSelect}
              className={cn(
                "text-left text-sm font-medium",
                record ? "text-muted-foreground" : "text-foreground"
              )}
            >
              {name}
            </button>
          ) : (
            <span
              className={cn(
                "text-sm font-medium",
                record ? "text-muted-foreground" : "text-foreground"
              )}
            >
              {name}
            </span>
          )}
          {type === "Measurement" && (
            <span className="text-xs text-muted-foreground">{limits}</span>
          )}
          {/* What was recorded, under the step it answers. */}
          <PreviewStepRecord
            step={step}
            activeStep={activeStep}
            className="min-w-0 text-left text-foreground"
          />
          <div className={cn(compact && "md:hidden")}>
            <StepMedia
              description={description}
              slides={step.jobOperationStepSlide ?? []}
              showDescription={disclosure.isOpen && hasDescription}
            />
          </div>
        </div>
        {/* Beside the step when the list is wide; under it, full width, when
            it is narrow (a phone, or the side panel), so the text keeps the
            row. Keyed to the list's width, not the screen's. A compact row
            leaves its action to the focus pane from md. */}
        <div
          className={cn(
            "flex w-full shrink-0 items-center justify-end gap-1 pl-10 [&>button:first-child]:flex-1 [&>form>button]:w-full [&>form]:flex-1 @md:w-auto @md:pl-0 @md:[&>button:first-child]:flex-none @md:[&>form>button]:w-auto @md:[&>form]:flex-none",
            compact && "md:hidden"
          )}
        >
          <StepAction {...actionProps} />
          {hasDescription && (record || foldsMedia) && (
            <IconButton
              aria-expanded={disclosure.isOpen}
              aria-label={
                disclosure.isOpen ? "Hide description" : "Show description"
              }
              variant="ghost"
              size="lg"
              className={cn(compact && "md:hidden")}
              icon={disclosure.isOpen ? <LuChevronDown /> : <LuChevronRight />}
              onClick={disclosure.onToggle}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * One step, large: its name, limits and result, its action, then its
 * description and images at full size. The main pane of an image-heavy
 * procedure.
 */
export function StepFocus(props: StepActionProps) {
  const { step, activeStep, stepNumber, isNext = false } = props;
  const limits = useMeasurementLimits(step);
  const record = step.jobOperationStepRecord.find(
    (r) => r.index === activeStep
  );
  return (
    <article className="flex flex-col gap-5">
      <div className="flex items-start gap-4">
        <StepMark
          number={stepNumber}
          done={!!record}
          isNext={isNext}
          className="mt-0.5 size-9 text-sm"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="text-xl font-semibold leading-snug">{step.name}</h2>
          {step.type === "Measurement" && (
            <span className="text-sm text-muted-foreground">{limits}</span>
          )}
          <PreviewStepRecord
            step={step}
            activeStep={activeStep}
            className="min-w-0 text-left"
          />
          {/* Under the title, so a long name keeps the width. */}
          <div className="mt-2 flex items-center gap-1 [&>button:first-child]:min-w-40 [&>form>button]:min-w-40">
            <StepAction {...props} />
          </div>
        </div>
      </div>
      <StepMedia
        description={step.description}
        slides={step.jobOperationStepSlide ?? []}
        showDescription={hasStepDescription(step.description)}
      />
    </article>
  );
}

type StepSlide = {
  id: string;
  imagePath: string | null;
  caption: string | null;
  sortOrder: number | null;
  annotations: unknown;
};

/**
 * A step's reference material: its image slides from the Bill of Process (a
 * slide is image XOR model; model slides need a modelUpload join these loaders
 * don't fetch, so only image slides render), the rich-text description, and
 * the parts it @-mentions. Shared by the job's step list and the batch view.
 */
export function StepMedia({
  description,
  slides,
  showDescription
}: {
  description: JobOperationStep["description"];
  slides: StepSlide[];
  showDescription: boolean;
}) {
  const { t } = useLingui();
  const imageSlides = slides
    .filter((slide) => !!slide.imagePath)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    .map((slide) => ({
      id: slide.id,
      url: getPrivateUrl(slide.imagePath as string),
      caption: slide.caption,
      // Slides copied from the method (get-method) can persist annotations as a
      // non-array JSON value ({}), so normalize before the viewer calls .map().
      annotations: Array.isArray(slide.annotations)
        ? (slide.annotations as SlideAnnotation[])
        : []
    }));
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const activeSlide =
    viewerIndex !== null ? (imageSlides[viewerIndex] ?? null) : null;
  const mentionIds = hasStepDescription(description)
    ? parseMentionsFromDocument(description as JSONContent)
    : [];

  return (
    <>
      {imageSlides.length > 0 && (
        <div
          className={cn(
            "mt-4 grid min-w-0 gap-2",
            imageSlides.length > 1 && "md:grid-cols-2"
          )}
        >
          {imageSlides.map((slide, i) => (
            <div
              key={slide.id}
              className={cn(
                "min-w-0",
                imageSlides.length > 1 &&
                  imageSlides.length % 2 === 1 &&
                  i === imageSlides.length - 1 &&
                  "md:col-span-2"
              )}
            >
              <button
                type="button"
                aria-label={slide.caption || `${t`Reference image`} ${i + 1}`}
                onClick={() => setViewerIndex(i)}
                className="w-full min-w-0 overflow-hidden rounded-lg border bg-muted/40 text-left transition-transform active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <img
                  src={slide.url}
                  alt={slide.caption || ""}
                  className="block max-h-[65vh] w-full object-contain"
                />
              </button>
              {slide.caption && (
                <p
                  aria-hidden="true"
                  className="mt-1 text-sm text-muted-foreground"
                >
                  {slide.caption}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
      {showDescription && (
        <div
          className="mb-1 mt-2 max-w-[72ch] text-sm prose prose-sm dark:prose-invert [&_img]:max-h-[65vh] [&_img]:w-full [&_img]:object-contain"
          dangerouslySetInnerHTML={{
            __html: generateHTML(description as JSONContent)
          }}
        />
      )}
      {mentionIds.length > 0 && <ItemsSummaryTable itemsIds={mentionIds} />}
      <ImageZoomViewer
        open={viewerIndex !== null}
        src={activeSlide?.url ?? null}
        caption={activeSlide?.caption}
        annotations={activeSlide?.annotations ?? []}
        onClose={() => setViewerIndex(null)}
      />
    </>
  );
}

function ItemsSummaryTable({ itemsIds }: { itemsIds: string[] }) {
  const [allItems] = useItems();
  const items = useMemo(() => {
    return itemsIds.map((id) => allItems.find((item) => item.id === id));
  }, [itemsIds, allItems]);
  return (
    <Table className="border rounded-md">
      <Thead className="sr-only">
        <Tr>
          <Th>
            <Trans>Image</Trans>
          </Th>
          <Th>
            <Trans>Item</Trans>
          </Th>
        </Tr>
      </Thead>
      <Tbody>
        {items.map(
          (item) =>
            item && (
              <Tr className="bg-muted/50 hover:bg-muted/80" key={item.id}>
                <Td className="flex-shrink-0 py-3 w-[60px]">
                  <ItemThumbnail
                    size="lg"
                    thumbnailPath={item?.thumbnailPath ?? undefined}
                    onClick={() => {
                      if (item?.thumbnailPath) {
                        window.open(
                          getPrivateUrl(item.thumbnailPath),
                          "_blank"
                        );
                      }
                    }}
                  />
                </Td>
                <Td className="flex-grow">
                  <div className="flex flex-col gap-1">
                    <span className="text-base font-medium">{item.name}</span>
                    <span className="text-sm font-mono text-muted-foreground">
                      {item.readableIdWithRevision ?? item.id}
                    </span>
                  </div>
                </Td>
              </Tr>
            )
        )}
      </Tbody>
    </Table>
  );
}

export function PreviewStepRecord({
  activeStep,
  step,
  className
}: {
  activeStep: number;
  step: JobOperationStep;
  className?: string;
}) {
  const [employees] = usePeople();
  const numberFormatter = useNumberFormatter();
  const record = step.jobOperationStepRecord?.find(
    (r) => r.index === activeStep
  );
  const photoCount = record?.jobOperationStepRecordFile?.length ?? 0;
  const photoCountLabel = usePhotoCountLabel()(photoCount);

  if (!step.jobOperationStepRecord) return null;
  // Nothing recorded, nothing to preview. A Checkbox with no answer yet
  // (null) is neither Yes nor No.
  if (!record) return null;
  if (step.type === "Checkbox" && record.booleanValue == null) return null;

  return (
    <div className={cn("truncate font-medium", className)}>
      {step.type === "Task" && (
        <span className="inline-flex items-center gap-1 text-sm text-emerald-500">
          <LuCircleCheck aria-hidden="true" />
          <Trans>Completed</Trans>
        </span>
      )}
      {step.type === "Checkbox" && (
        <span className="text-sm">
          {record?.booleanValue ? <Trans>Yes</Trans> : <Trans>No</Trans>}
        </span>
      )}
      {step.type === "Value" && <p className="text-sm">{record?.value}</p>}
      {step.type === "Measurement" &&
        typeof record?.numericValue === "number" && (
          <p
            className={cn(
              "text-sm",
              step.minValue !== null &&
                record?.numericValue < step.minValue &&
                "text-red-500",
              step.maxValue !== null &&
                record?.numericValue > step.maxValue &&
                "text-red-500"
            )}
          >
            {numberFormatter.format(record?.numericValue)}{" "}
            {step.unitOfMeasureCode}
          </p>
        )}
      {step.type === "Timestamp" && (
        <p className="text-sm">
          <DateTime value={record?.value} variant="absolute" />
        </p>
      )}
      {step.type === "List" && <p className="text-sm">{record?.value}</p>}
      {step.type === "Person" && (
        <p className="text-sm">
          {employees.find((e) => e.id === record?.userValue)?.name}
        </p>
      )}
      {step.type === "File" && record?.value && (
        <div className="flex gap-2 text-sm">
          <LuPaperclip className="size-4 text-muted-foreground" />
        </div>
      )}
      {step.type === "Inspection" && (
        <div className="flex items-center gap-2 text-sm">
          {photoCount > 0 && (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <LuCamera className="size-4" aria-hidden="true" />
              <span className="tabular-nums" aria-hidden="true">
                {photoCount}
              </span>
              <span className="sr-only">{photoCountLabel}</span>
            </span>
          )}
          {record.booleanValue === true ? (
            <span className="text-emerald-600">
              <Trans>Passed</Trans>
            </span>
          ) : record.booleanValue === false ? (
            <span className="text-red-500">
              <Trans>Failed</Trans>
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function RecordModal({
  attribute,
  activeStep,
  unitId,
  open = true,
  onClose,
  onScrap,
  onQualityIssue
}: {
  attribute: JobOperationStep;
  activeStep: number;
  /** The serial unit the record is for; the server keys the record by it. */
  unitId?: string;
  open?: boolean;
  onClose: () => void;
  // Offered by the correction prompt once a unit has used a correction its
  // limit number of times.
  onScrap?: () => void;
  onQualityIssue?: () => void;
}) {
  // A recorded result mapped to a correction turns the window into the
  // correction prompt instead of closing it.
  const [suggestion, setSuggestion] = useState<CorrectionSuggestion | null>(
    null
  );
  // The window can stay mounted between openings, so a prompt that was
  // answered or dismissed must not come back the next time the operator opens
  // the step to change its value.
  const close = () => {
    setSuggestion(null);
    onClose();
  };
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          close();
        }
      }}
    >
      <ModalContent
        // A list of views needs room for the list beside the stage, and a
        // reference needs room beside the operator's photo.
        size={
          attribute.type !== "Inspection"
            ? undefined
            : inspectionWindowSize(attribute.photoCaptures)
        }
      >
        {suggestion ? (
          <CorrectionPrompt
            suggestion={suggestion}
            onClose={close}
            onScrap={onScrap}
            onQualityIssue={onQualityIssue}
          />
        ) : (
          <RecordBody
            attribute={attribute}
            activeStep={activeStep}
            unitId={unitId}
            onClose={close}
            onSuggestCorrection={setSuggestion}
          />
        )}
      </ModalContent>
    </Modal>
  );
}

/**
 * The record window's width for an Inspection: a list of views sits beside
 * the stage, and a reference image sits beside the operator's photo.
 */
function inspectionWindowSize(photoCaptures: unknown) {
  const { items } = parsePhotoCaptures(photoCaptures);
  if (items.length === 0) return undefined;
  return items.some((item) => item.referenceImagePath) ? "xxlarge" : "xlarge";
}

function RecordBody({
  attribute,
  activeStep,
  unitId,
  onClose,
  onSuggestCorrection
}: {
  attribute: JobOperationStep;
  activeStep: number;
  unitId?: string;
  onClose: () => void;
  onSuggestCorrection?: (suggestion: CorrectionSuggestion) => void;
}) {
  const [employees] = usePeople();
  const employeeOptions = useMemo(() => {
    return employees.map((employee) => ({
      label: employee.name,
      value: employee.id
    }));
  }, [employees]);

  const { t } = useLingui();
  const { carbon } = useCarbon();
  const { company } = useUser();
  const limits = useMeasurementLimits(attribute);
  const [file, setFile] = useState<File | null>(null);
  const [filePath, setFilePath] = useState<string | null>(null);
  // Bumped on every drop/remove so a stale in-flight upload can't set state
  const uploadIdRef = useRef(0);

  const record = attribute?.jobOperationStepRecord.find(
    (r) => r.index === activeStep
  );

  // Inspection photos. The window uploads each one as it is taken. A photo no
  // record ends up using is removed by the nightly cleanup, not from here.
  const [photoFiles, setPhotoFiles] = useState<PhotoSequenceFile[]>(() =>
    photoSequenceFiles(
      attribute.photoCaptures,
      record?.jobOperationStepRecordFile ?? []
    )
  );
  const [photoUploading, setPhotoUploading] = useState(false);

  const uploadPhoto = async (photo: File) => {
    if (!carbon) return null;
    const safeName = stripSpecialCharacters(photo.name) || "photo.jpg";
    const photoPath = `${company.id}/job/${attribute.operationId}/${attribute.id}/${nanoid()}/${safeName}`;
    const upload = await storage(carbon)
      .company(company.id)
      .upload(photoPath, photo, {
        cacheControl: `${12 * 60 * 60}`,
        upsert: true
      });
    if (upload.error || !upload.data?.path) {
      toastError(t`Failed to upload file: ${photo.name}`, upload.error);
      return null;
    }
    return { path: upload.data.path };
  };

  // The operator's Pass or Fail. A new record has none: nothing is assumed.
  const [result, setResult] = useState<boolean | null>(
    record?.booleanValue ?? null
  );

  const missingPhotos =
    attribute.type === "Inspection"
      ? missingRequiredPhotos(attribute.photoCaptures, photoFiles)
      : [];
  const missingPhotoLabels = missingPhotos.join(", ");
  const recordBlockedReason =
    attribute.type !== "Inspection"
      ? undefined
      : photoUploading
        ? t`Wait for the photo to upload`
        : missingPhotos.length > 0
          ? t`Take a photo for: ${missingPhotoLabels}`
          : result === null
            ? t`Choose Pass or Fail`
            : undefined;

  const fetcher = useAction<{
    success: boolean;
    correction?: CorrectionSuggestion | null;
  }>({
    onSuccess: (data) => {
      if (!data?.success) return;
      if (data.correction && onSuggestCorrection) {
        onSuggestCorrection(data.correction);
      } else {
        onClose();
      }
    }
  });

  const removeFile = () => {
    uploadIdRef.current += 1;
    setFile(null);
    setFilePath(null);
  };

  const onDrop = async (acceptedFiles: File[]) => {
    if (!acceptedFiles[0] || !carbon) return;
    const fileUpload = acceptedFiles[0];
    const uploadId = ++uploadIdRef.current;

    setFile(fileUpload);
    toast.info(t`Uploading ${fileUpload.name}`);

    const safeName = stripSpecialCharacters(fileUpload.name) || "file";
    const fileName = `${company.id}/job/${attribute.operationId}/${attribute.id}/${nanoid()}/${safeName}`;

    const upload = await storage(carbon)
      .company(company.id)
      .upload(fileName, fileUpload, {
        cacheControl: `${12 * 60 * 60}`,
        upsert: true
      });

    if (uploadIdRef.current !== uploadId) return;

    if (upload.error) {
      toastError(t`Failed to upload file: ${fileUpload.name}`, upload.error);
      removeFile();
    } else if (upload.data?.path) {
      toast.success(t`Uploaded: ${fileUpload.name}`);
      setFilePath(upload.data.path);
    }
  };

  const [booleanControlled, setBooleanControlled] = useState(
    record?.booleanValue ?? false
  );

  // Enter on a value switch records the step (Space still toggles it). Record's
  // own Enter shortcut stands down while focus is on another control, so the
  // switch presses Record itself; a disabled Record ignores the click.
  const submitRef = useRef<HTMLButtonElement>(null);
  // Enter on Pass or Fail chooses it and records, like the inspection matrix.
  const chooseAndRecord = (
    passed: boolean,
    event: ReactKeyboardEvent<HTMLButtonElement>
  ) => {
    if (event.key !== "Enter" || event.ctrlKey || event.metaKey || event.altKey)
      return;
    event.preventDefault();
    // The hidden input must hold the result before the form reads it.
    flushSync(() => setResult(passed));
    submitRef.current?.click();
  };
  const recordOnEnter = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Enter" || event.ctrlKey || event.metaKey || event.altKey)
      return;
    event.preventDefault();
    submitRef.current?.click();
  };

  return (
    <ValidatedForm
      method="post"
      validator={
        attribute.type === "Measurement"
          ? measurementStepRecordValidator
          : stepRecordValidator
      }
      action={path.to.record}
      defaultValues={{
        index: activeStep,
        jobOperationStepId: attribute.id,
        value:
          record?.value ??
          (attribute.type === "Timestamp" ? new Date().toISOString() : ""),
        // Empty until recorded: a prefilled 0 could be recorded as a
        // real measurement.
        numericValue: record?.numericValue ?? undefined,
        userValue: record?.userValue ?? ""
      }}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>
          {/* A unit names the set; without one, the set number does. */}
          {unitId ? (
            attribute.name
          ) : (
            <Trans>
              {attribute.name} · Set {activeStep + 1}
            </Trans>
          )}
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Hidden name="id" />
        <Hidden name="jobOperationStepId" />
        <Hidden name="index" />
        {unitId && <Hidden name="trackedEntityId" value={unitId} />}
        {attribute.type === "Checkbox" && (
          <Hidden
            name="booleanValue"
            value={booleanControlled ? "true" : "false"}
          />
        )}
        {attribute.type === "File" && (
          <Hidden name="value" value={filePath ?? ""} />
        )}
        {attribute.type === "Inspection" && (
          <>
            {result !== null && (
              <Hidden name="booleanValue" value={result ? "true" : "false"} />
            )}
            <Hidden name="filesSent" value="true" />
            {photoFiles.map((photo, i) => (
              <Fragment key={photo.path}>
                <input
                  type="hidden"
                  name={`files[${i}].path`}
                  value={photo.path}
                />
                <input
                  type="hidden"
                  name={`files[${i}].photoCaptureId`}
                  value={photo.photoCaptureId ?? ""}
                />
              </Fragment>
            ))}
          </>
        )}
        <VStack spacing={4}>
          {hasStepDescription(attribute.description) && (
            <div
              className="flex flex-col gap-2"
              dangerouslySetInnerHTML={{
                __html: generateHTML(attribute.description as JSONContent)
              }}
            />
          )}
          {attribute.type === "Value" && (
            <InputField
              name="value"
              label=""
              aria-label={attribute.name}
              size="lg"
            />
          )}
          {attribute.type === "Measurement" && (
            <Number
              name="numericValue"
              label={attribute.unitOfMeasureCode ?? ""}
              // The visible label is only the unit; name the measure too.
              aria-label={
                attribute.unitOfMeasureCode
                  ? `${attribute.name} (${attribute.unitOfMeasureCode})`
                  : attribute.name
              }
              helperText={limits ?? undefined}
              size="lg"
            />
          )}
          {attribute.type === "Timestamp" && (
            <DateTimePicker
              name="value"
              label=""
              aria-label={attribute.name}
              size="lg"
            />
          )}
          {attribute.type === "Checkbox" && (
            <Switch
              aria-label={attribute.name}
              checked={booleanControlled}
              onCheckedChange={(checked) => setBooleanControlled(!!checked)}
              onKeyDown={recordOnEnter}
            />
          )}
          {attribute.type === "Person" && (
            <Combobox
              name="userValue"
              label=""
              aria-label={attribute.name}
              options={employeeOptions}
              size="lg"
            />
          )}
          {attribute.type === "List" && (
            <Select
              name="value"
              label=""
              aria-label={attribute.name}
              size="lg"
              options={(attribute.listValues ?? []).map((value) => ({
                label: value,
                value
              }))}
            />
          )}
          {attribute.type === "File" &&
            (file ? (
              <div className="flex flex-col gap-2 items-center justify-center py-6 w-full">
                <LuFile className="size-10 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">{file.name}</p>
                <Button variant="secondary" size="sm" onClick={removeFile}>
                  <Trans>Remove</Trans>
                </Button>
              </div>
            ) : (
              <FileDropzone onDrop={onDrop} />
            ))}
          {attribute.type === "Inspection" && (
            <>
              <EarlierPhotos
                files={(record?.jobOperationStepRecordFile ?? []).filter(
                  (file) =>
                    !isCurrentStepFile(
                      attribute.photoCaptures,
                      file.photoCaptureId
                    )
                )}
              />
              <PhotoSequence
                photoCaptures={attribute.photoCaptures}
                value={photoFiles}
                onChange={setPhotoFiles}
                uploadFile={uploadPhoto}
                onUploadingChange={setPhotoUploading}
                isDisabled={fetcher.state !== "idle"}
              />
            </>
          )}
          {/* A tablet has no hover: the reason Record waits is shown, not
              only put in its tooltip. An Inspection shows it beside its
              result, below. */}
          {recordBlockedReason && attribute.type !== "Inspection" && (
            <p className="w-full text-sm text-muted-foreground">
              {recordBlockedReason}
            </p>
          )}
        </VStack>
      </ModalBody>
      {attribute.type === "Inspection" && (
        // Outside the scrolling body: the verdict and what Record waits for
        // stay in view however long the step's instructions are.
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t px-6 py-4">
          {/* A phone needs the row: the buttons' group already says "Result". */}
          <span className="hidden text-sm font-medium sm:inline">
            <Trans>Result</Trans>
          </span>
          <PassFailButtons
            value={result}
            onChange={setResult}
            onKeyDown={chooseAndRecord}
            disabled={fetcher.state !== "idle"}
            className="w-full sm:w-auto"
          />
          <p
            aria-live="polite"
            className="min-w-0 flex-1 text-sm text-muted-foreground sm:text-right"
          >
            {recordBlockedReason}
          </p>
        </div>
      )}
      <ModalFooter>
        <Button variant="secondary" size="lg" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Submit
          ref={submitRef}
          size="lg"
          isLoading={fetcher.state !== "idle"}
          isDisabled={
            fetcher.state !== "idle" ||
            (attribute.type === "File" && !filePath) ||
            recordBlockedReason !== undefined
          }
          title={recordBlockedReason}
          rightIcon={<LuCircleCheck />}
          // Focus in a field submits natively on Enter; this covers focus
          // elsewhere in the modal and renders the ↵ badge.
          shortcut="enter"
          // Enter on a focused control (Cancel, Remove, the dropzone, a
          // combobox) stays that control's: Button's own guard stands
          // down. The switches record through `recordOnEnter`.
          type="submit"
        >
          <Trans>Record</Trans>
        </Submit>
      </ModalFooter>
    </ValidatedForm>
  );
}

export function DeleteStepRecordModal({
  open = true,
  onClose,
  id,
  title,
  description
}: {
  open?: boolean;
  onClose: () => void;
  id: string;
  title: string;
  description: string;
}) {
  return (
    <Modal open={open} onOpenChange={onClose}>
      <ModalContent>
        <DeleteStepRecordBody
          onClose={onClose}
          id={id}
          title={title}
          description={description}
        />
      </ModalContent>
    </Modal>
  );
}

function DeleteStepRecordBody({
  onClose,
  id,
  title,
  description
}: {
  onClose: () => void;
  id: string;
  title: string;
  description: string;
}) {
  const fetcher = useAction<{ success: boolean }>({
    onSuccess: (data) => {
      if (data?.success) {
        onClose();
      }
    }
  });

  return (
    <>
      <ModalHeader>
        <ModalTitle>{title}</ModalTitle>
        <ModalDescription>{description}</ModalDescription>
      </ModalHeader>
      <ModalFooter>
        <Button variant="secondary" size="lg" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <fetcher.Form method="post" action={path.to.recordDelete(id)}>
          <Button
            size="lg"
            isLoading={fetcher.state !== "idle"}
            isDisabled={fetcher.state !== "idle"}
            type="submit"
            variant="destructive"
          >
            <Trans>Delete</Trans>
          </Button>
        </fetcher.Form>
      </ModalFooter>
    </>
  );
}
