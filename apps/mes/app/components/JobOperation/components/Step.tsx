// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { storage } from "@carbon/files";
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
  VStack
} from "@carbon/react";
import { hasStepDescription, measurementInRange } from "@carbon/shop-floor";
import { useMeasurementLimits } from "@carbon/shop-floor/ui";
import { PassFailButtons } from "@carbon/shop-floor/ui";
import { recordsResults } from "@carbon/utils/inspection-spec";
import {
  isCurrentStepFile,
  parsePhotoCaptures
} from "@carbon/utils/photo-captures";
import { stripSpecialCharacters } from "@carbon/utils/string";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import { nanoid } from "nanoid";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Fragment, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { LuCamera, LuCircleCheck, LuFile, LuPaperclip } from "react-icons/lu";
import { useFetchers, useSubmit } from "react-router";
import { DateTime } from "#/components";
import FileDropzone from "#/components/FileDropzone";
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
import { CorrectionPrompt } from "./CorrectionPrompt";
import { InspectionResultBody } from "./InspectionResults";
import type { PhotoSequenceFile } from "./PhotoSequence";
import {
  EarlierPhotos,
  missingRequiredPhotos,
  PhotoSequence,
  photoSequenceFiles,
  usePhotoCountLabel
} from "./PhotoSequence";
import { WorkInstruction } from "./WorkInstruction";

const COMPLETE_TASK_FETCHER = "complete-task-step:";

/**
 * The Task step's "Complete": records it done for the shown record set. One
 * fetcher per step, so two steps can be completed at once; `pendingStepIds`
 * names the ones still saving.
 */
export function useCompleteTaskStep({
  index,
  unitId
}: {
  index: number;
  /** The serial unit the record is for; the server keys the record by it. */
  unitId?: string;
}) {
  const submit = useSubmit();
  const fetchers = useFetchers();
  const pendingStepIds = new Set(
    fetchers.flatMap((fetcher) =>
      fetcher.key.startsWith(COMPLETE_TASK_FETCHER) && fetcher.state !== "idle"
        ? [fetcher.key.slice(COMPLETE_TASK_FETCHER.length)]
        : []
    )
  );
  const onComplete = (step: { id: string }) => {
    const formData = new FormData();
    formData.set("index", String(index));
    if (unitId) formData.set("trackedEntityId", unitId);
    formData.set("jobOperationStepId", step.id);
    formData.set("booleanValue", "true");
    submit(formData, {
      method: "post",
      action: path.to.record,
      navigate: false,
      fetcherKey: `${COMPLETE_TASK_FETCHER}${step.id}`
    });
  };
  return { onComplete, pendingStepIds };
}

/** The steps' records in one record set, by step id. */
export function recordsAtIndex(steps: JobOperationStep[], index: number) {
  const records = new Map<
    string,
    JobOperationStep["jobOperationStepRecord"][number]
  >();
  for (const step of steps) {
    const record = step.jobOperationStepRecord.find((r) => r.index === index);
    if (record) records.set(step.id, record);
  }
  return records;
}

/** The parts a step's description @-mentions, for `StepMedia`'s `renderMentions`. */
export function renderStepMentions(itemIds: string[]) {
  return <ItemsSummaryTable itemsIds={itemIds} />;
}

function ItemsSummaryTable({ itemsIds }: { itemsIds: string[] }) {
  const [allItems] = useItems();
  const itemsById = useMemo(
    () => new Map(allItems.map((item) => [item.id, item])),
    [allItems]
  );
  const items = itemsIds.map((id) => itemsById.get(id));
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
      <StepRecordValue step={step} record={record} />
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

/**
 * What was recorded, as text. A File or an Inspection step renders nothing
 * here: its file and photos are the caller's to show.
 */
export function StepRecordValue({
  step,
  record
}: {
  step: Pick<
    JobOperationStep,
    "type" | "minValue" | "maxValue" | "unitOfMeasureCode"
  >;
  record: Pick<
    JobOperationStep["jobOperationStepRecord"][number],
    "value" | "numericValue" | "booleanValue" | "userValue"
  >;
}) {
  const [employees] = usePeople();
  const numberFormatter = useNumberFormatter();

  switch (step.type) {
    case "Task":
      return (
        <span className="inline-flex items-center gap-1 text-sm text-emerald-500">
          <LuCircleCheck aria-hidden="true" />
          <Trans>Completed</Trans>
        </span>
      );
    case "Checkbox":
      return (
        <span className="text-sm">
          {record.booleanValue ? <Trans>Yes</Trans> : <Trans>No</Trans>}
        </span>
      );
    case "Value":
    case "List":
      return <p className="text-sm">{record.value}</p>;
    case "Measurement":
      return typeof record.numericValue === "number" ? (
        <p
          className={cn(
            "text-sm",
            !measurementInRange(record.numericValue, step) && "text-red-500"
          )}
        >
          {numberFormatter.format(record.numericValue)} {step.unitOfMeasureCode}
        </p>
      ) : null;
    case "Timestamp":
      return (
        <p className="text-sm">
          <DateTime value={record.value} variant="absolute" />
        </p>
      );
    case "Person":
      return (
        <p className="text-sm">
          {employees.find((e) => e.id === record.userValue)?.name}
        </p>
      );
    default:
      return null;
  }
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
            : recordsResults(attribute.inspectionSpec)
              ? "xlarge"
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
        ) : recordsResults(attribute.inspectionSpec) ? (
          <InspectionResultBody
            step={attribute}
            activeStep={activeStep}
            unitId={unitId}
            onClose={close}
            onSuggestCorrection={setSuggestion}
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
            <WorkInstruction
              className="flex flex-col gap-2"
              content={attribute.description as JSONContent}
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
