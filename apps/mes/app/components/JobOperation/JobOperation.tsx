// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Result } from "@carbon/auth";
import { useCarbon } from "@carbon/auth";
import type { Database } from "@carbon/database";
import { round } from "@carbon/database/precision";
import { convertKbToString } from "@carbon/files";
import { getLogger } from "@carbon/logger";
import type { JSONContent } from "@carbon/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  Copy,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  generateHTML,
  Heading,
  HStack,
  IconButton,
  isRichTextEmpty,
  MENU_ITEM_SHORTCUTS,
  Separator,
  SidebarTrigger,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  toast,
  useDisclosure,
  useKeyboardWedge,
  useMode,
  useRouteData,
  useViewport
} from "@carbon/react";
import { operationTimerTypes, type WorkType } from "@carbon/shop-floor";
import {
  type Deferred,
  type JobOperationLink,
  type JobOperationRecordSet,
  JobOperationRun,
  joinDetails,
  type MentionTarget
} from "@carbon/shop-floor/ui";
import { getTestId } from "@carbon/testing";
import { batchPlanBreakdown } from "@carbon/utils/batch-duration";
import { convertDateStringToIsoString, formatDate } from "@carbon/utils/date";
import { ModelPreview } from "@carbon/viewer/model-preview";
import { modelPreviewUrls } from "@carbon/viewer/model-upload-preview";
import { OptimizeProgress } from "@carbon/viewer/optimize-progress";
import { useOptimizedModel } from "@carbon/viewer/use-optimized-model";
import { getLocalTimeZone, parseDate, today } from "@internationalized/date";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  LuAxis3D,
  LuBarcode,
  LuCheck,
  LuChevronDown,
  LuChevronLeft,
  LuCirclePlay,
  LuClipboardCheck,
  LuDownload,
  LuEllipsisVertical,
  LuHistory,
  LuLayers,
  LuListChecks,
  LuPrinter,
  LuQrCode,
  LuTriangleAlert
} from "react-icons/lu";
import { Await, Link, useFetcher, useNavigate, useParams } from "react-router";
import {
  DateTime,
  DeadlineIcon,
  FileIcon,
  FilePreview,
  OperationStatusIcon,
  PrintButton
} from "#/components";
import { MethodItemTypeIcon } from "#/components/Icons";
import ItemThumbnail from "#/components/ItemThumbnail";
import { useMesBottomBar } from "#/components/MesBottomBar";
import {
  MethodVersionBadge,
  releasedMethodVersion,
  withMethodVersion
} from "#/components/MethodVersion";
import { ReworkBadge } from "#/components/ReworkBadge";
import { UnitHoldBanner } from "#/components/UnitHoldBanner";
import { useDateFormatter, useUrlParams, useUser } from "#/hooks";
import { useAutoStartTimer } from "#/hooks/useAutoStartTimer";
import type { MethodVersion } from "#/services/operations.service";
import type {
  BatchMaterialTotal,
  BatchWorkInstructions,
  JobOperationBatch,
  KitPartUsedHere
} from "#/services/operations.service";
import type {
  Job,
  JobMakeMethod,
  JobMaterial,
  JobOperationParameter,
  JobOperationStep,
  Kanban,
  OperationWithDetails,
  ProductionEvent,
  StorageItem,
  TrackedEntity,
  TrackedInput
} from "#/services/types";
import { useItems } from "#/stores";
import { makeDurations } from "#/utils/durations";
import { getFileType } from "#/utils/fileType";
import {
  isKanbanCompleteScan,
  kanbanCompleteTarget,
  soleUnitId
} from "#/utils/kanban";
import { kitPartsByStep } from "#/utils/kitParts";
import { formatMethodVersion } from "#/utils/methodVersion";
import { useOrigin } from "#/utils/origin";
import { getPrivateUrl, path } from "#/utils/path";
import {
  autoStartAllowed,
  type StartGates,
  startBlocked
} from "#/utils/startGates";
import { holdingIssues, isUnitOnHold, type UnitHolds } from "#/utils/unitHold";
import { bySerialNumber } from "#/utils/units";
import {
  operationUnits,
  shownRecordIndex,
  isSerialEntityIncompleteForOperation
} from "#/utils/workUnit";
import { BatchCompleteModal } from "./components/BatchCompleteModal";
import { BatchOverview } from "./components/BatchOverview";
import { OperationChat, useOperationNotes } from "./components/Chat";
import { StartStopButton } from "./components/Controls";
import { InspectionResultChips } from "./components/InspectionResults";
import { IssueMaterialModal } from "./components/IssueMaterialModal";
import { MaintenanceDispatch } from "./components/MaintenanceDispatch";
import { OperationMaterials } from "./components/Materials";
import {
  NeedMaterialModal,
  type PresetItem
} from "./components/NeedMaterialModal";
import { PartMention } from "./components/PartMention";
import { QualityIssueModal } from "./components/QualityIssueModal";
import { QuantityModal } from "./components/QuantityModal";
import { ReworkModal } from "./components/ReworkModal";
import { useScrapParts } from "./components/ScrapPartsModal";
import { SerialSelectorModal } from "./components/SerialSelectorModal";
import { StartGateBanners } from "./components/StartGateBanners";
import {
  DeleteStepRecordModal,
  PreviewStepRecord,
  RecordModal,
  recordsAtIndex,
  renderStepMentions,
  useCompleteTaskStep
} from "./components/Step";
import { TableSkeleton } from "./components/TableSkeleton";
import { UnitStepRecordsModal } from "./components/UnitStepRecordsModal";
import { useFiles } from "./hooks/useFiles";
import { useItemScan } from "./hooks/useItemScan";
import { useOperation } from "./hooks/useOperation";
import { useTravelerScan } from "./hooks/useTravelerScan";
import { useWorkUnit } from "./hooks/useWorkUnit";

const log = getLogger("mes", "job-operation");

type JobOperationProps = {
  /** What stands between the operator and a timer Start. */
  gates: StartGates;
  // Present only when the op belongs to an Active/Completing batch; the loader
  // resolves it and swaps in the batch's events. In batch mode the timers and
  // completion act on the whole batch.
  batch: JobOperationBatch | null;
  // Batch mode: the combined per-item requirement/issued across every member,
  // so the materials panel shows the one shared pick (e.g. 6,500 seeds).
  batchMaterialTotals?: Record<string, BatchMaterialTotal> | null;
  batchWorkInstructions?: Promise<BatchWorkInstructions> | null;
  events: ProductionEvent[];
  expiredEntityPolicy?: "Warn" | "Block" | "BlockWithOverride";
  autoSelectMaterialWithoutPickingList?: boolean;
  files: Promise<StorageItem[]>;
  kanban: Kanban | null;
  /** The job's picking lists that are not cancelled, for the actions menu. */
  pickingLists?: { id: string; pickingListId: string }[];
  materials: Promise<{
    materials: JobMaterial[];
    trackedInputs: TrackedInput[];
    kitPartsUsedHere?: KitPartUsedHere[];
  }>;
  method: JobMakeMethod | null;
  methodVersion?: MethodVersion | null;
  nonConformanceActions: Promise<
    {
      id: string;
      nonConformanceId: string;
      actionTypeName: string;
      assignee: string;
      notes: JSONContent;
    }[]
  >;
  operation: OperationWithDetails;
  procedure: Promise<{
    attributes: JobOperationStep[];
    parameters: JobOperationParameter[];
  }>;
  job: Job;
  thumbnailPath: string | null;
  /** The correction this rework operation belongs to, if any. */
  correctionName?: string | null;
  trackedEntities: TrackedEntity[];
  /** The units on hold for an open quality issue (`readUnitHolds`). */
  unitHolds?: UnitHolds;
  isFirstOperation: boolean;
  isFirstOpenOperation?: boolean;
  requireTrackedMaterialsIssued?: boolean;
  workCenter: {
    name: string;
    id: string;
    isBlocked: boolean | null;
    blockingDispatchId: string | null;
    blockingDispatchReadableId: string | null;
  } | null;
};

/**
 * The operator's screen for one job operation. When the operation is in a
 * released batch, the same screen runs the batch: its details, timer and
 * completion.
 */
export const JobOperation = ({
  gates,
  batch,
  batchMaterialTotals,
  batchWorkInstructions,
  events,
  expiredEntityPolicy = "Block",
  autoSelectMaterialWithoutPickingList = false,
  files,
  job,
  kanban,
  pickingLists = [],
  materials,
  method,
  methodVersion = null,
  nonConformanceActions,
  operation: originalOperation,
  procedure,
  thumbnailPath,
  correctionName,
  trackedEntities,
  unitHolds,
  isFirstOperation,
  isFirstOpenOperation = false,
  requireTrackedMaterialsIssued = false,
  workCenter
}: JobOperationProps) => {
  const { t } = useLingui();
  const { isPhone } = useViewport();
  const { formatRelativeTime } = useDateFormatter();
  const [params, setParams] = useUrlParams();
  const origin = useOrigin();

  const parentIsSerial = method?.requiresSerialTracking;
  const parentIsBatch = method?.requiresBatchTracking;

  const trackedEntityParam = params.get("trackedEntityId");

  // Batch mode: the loader only passes `batch` when the op belongs to an
  // Active/Completing batch, so its presence is the switch. In batch mode the
  // Start/Stop timer, planned durations, and completion all act on the whole
  // batch rather than this single member.
  const isBatched = !!batch;
  useAutoStartTimer(
    originalOperation.id,
    !isBatched && events.length === 0 && autoStartAllowed(gates)
  );

  // Serial work names the unit in hand (`useWorkUnit`, shared with the
  // assembly view); a batch parent's lot entity is the default.
  const isSerialOperation = !!parentIsSerial && !isBatched;
  const units = operationUnits(
    trackedEntities,
    originalOperation.operationQuantity,
    isSerialOperation
      ? { operationId: originalOperation.id, holds: unitHolds }
      : undefined
  );
  // A unit on hold for an open quality issue is not open here: no work names
  // it and the screen moves past it, as the server does (`resolveWorkUnit`).
  const workUnit = useWorkUnit({
    serial: isSerialOperation,
    isFirstOperation,
    units,
    isOpen: (entity) =>
      isSerialEntityIncompleteForOperation(entity, originalOperation.id),
    isOnHold: (entity) => isUnitOnHold(unitHolds, entity.id)
  });
  const heldUnit = workUnit.unit;
  const writesBlocked = workUnit.writesBlocked;
  const heldUnitOpen = workUnit.unitIsOpen;
  const canPickUnit = workUnit.canPick;
  // The unit on screen: the held unit, or a finished one looked back at.
  const shownUnitId = isSerialOperation
    ? workUnit.reviewUnitId
    : (trackedEntityParam ?? trackedEntities[0]?.id);
  // The unit a write that needs an open unit names (and a timer).
  const trackedEntityId = isSerialOperation ? workUnit.workUnitId : shownUnitId;
  // The open issues that hold the unit on screen.
  const shownUnitHolds = isSerialOperation
    ? holdingIssues(unitHolds, shownUnitId)
    : [];
  const stepUnitId = isSerialOperation ? trackedEntityId : undefined;
  // A batched operation opens on the whole batch; "?scope=job" narrows to this
  // job's own details. Kept in the URL so a member link can land on either.
  const scope: "batch" | "job" =
    isBatched && params.get("scope") !== "job" ? "batch" : "job";
  const isCompleting = batch?.status === "Completing";
  // What the header says about the batch as a whole — never one
  // member's values, which is what made the batch scope read as a job.
  const batchFacts = useMemo(() => {
    if (!batch) return null;
    const members = batch.operations ?? [];
    const jobs = members.map(
      (m) =>
        m.job as {
          deadlineType?: string | null;
          dueDate?: string | null;
          customer?: { name?: string | null } | null;
        } | null
    );
    const unique = (values: (string | null | undefined)[]) => [
      ...new Set(values.filter((v): v is string => !!v))
    ];
    const dueDates = jobs
      .filter(
        (j) =>
          j?.dueDate && !["ASAP", "No Deadline"].includes(j.deadlineType ?? "")
      )
      .map((j) => (j?.dueDate as string).slice(0, 10))
      .sort();
    return {
      customers: unique(jobs.map((j) => j?.customer?.name)),
      items: unique(
        members.map((m) => m.jobMakeMethod?.item?.readableIdWithRevision)
      ),
      dueDate: dueDates[0] ?? null,
      deadline: dueDates[0]
        ? null
        : jobs.some((j) => j?.deadlineType === "ASAP")
          ? "ASAP"
          : "No Deadline"
    };
  }, [batch]);
  // Same day comparison the job's own deadline uses (useOperation).
  const batchOverdue = batchFacts?.dueDate
    ? parseDate(batchFacts.dueDate).compare(today(getLocalTimeZone())) < 0
    : false;
  const batchCompleteModal = useDisclosure();
  // The completion fetcher lives HERE, not in BatchCompleteModal: a successful
  // completion flips the batch out of Active/Completing, the loader stops
  // passing `batch`, and the modal unmounts mid-flight.
  const batchCompleteFetcher = useFetcher<{ completed?: boolean }>();

  const recordIndex = shownRecordIndex(
    workUnit,
    Math.max(
      trackedEntities.findIndex((entity) => entity.id === shownUnitId),
      0
    )
  );
  const serialIndex = recordIndex ?? 0;
  const listedUnits = bySerialNumber(trackedEntities);
  // The steps as the step list takes them, with no records until a unit is
  // picked.
  const shownSteps = (steps: JobOperationStep[]) =>
    steps.map((step) => ({
      ...step,
      slides: step.jobOperationStepSlide,
      jobOperationStepRecord:
        recordIndex === null ? [] : step.jobOperationStepRecord
    }));
  // `serialIndex` keys the step records, so it counts every unit of the job.
  // The "N of M" heading counts only the units this operation works: a
  // correction or rework operation works the units sent into it. It counts them
  // as listed, by serial number.
  const unitPosition = Math.max(
    bySerialNumber(units).findIndex((entity) => entity.id === shownUnitId),
    0
  );

  const navigate = useNavigate();
  useEffect(() => {
    if (
      batchCompleteFetcher.state === "idle" &&
      batchCompleteFetcher.data?.completed
    ) {
      navigate(path.to.authenticatedRoot);
    }
  }, [batchCompleteFetcher.state, batchCompleteFetcher.data, navigate]);
  const { carbon } = useCarbon();
  const {
    id: userId,
    company: { id: companyId }
  } = useUser();

  const [items] = useItems();
  // The steps wait for the kit parts they use, so a step never shows without
  // them. A failed read shows the steps without kit parts.
  const procedureWithKitParts = useMemo(
    () =>
      Promise.all([
        procedure,
        materials.then(
          (resolved) => resolved.kitPartsUsedHere ?? [],
          () => [] as KitPartUsedHere[]
        )
      ]).then(([resolved, kitPartsUsedHere]) => ({
        ...resolved,
        kitPartsUsedHere
      })),
    [procedure, materials]
  );
  const { downloadFile, downloadModel, getFilePath } = useFiles(job);

  const attributeRecordModal = useDisclosure();
  const attributeRecordDeleteModal = useDisclosure();
  const maintenanceModal = useDisclosure();
  const qualityIssueModal = useDisclosure();
  const needMaterialModal = useDisclosure();
  // The part a work instruction's mention asked for; none from the menu.
  const [requestedItem, setRequestedItem] = useState<PresetItem>();
  const requestMaterial = (item?: PresetItem) => {
    setRequestedItem(item);
    needMaterialModal.onOpen();
  };
  const stepRecordsModal = useDisclosure();
  const [stepRecordsUnit, setStepRecordsUnit] = useState<TrackedEntity>();
  const showStepRecords = (unit: TrackedEntity) => {
    setStepRecordsUnit(unit);
    stepRecordsModal.onOpen();
  };
  const [activeStep, setActiveStep] = useState(
    parentIsSerial ? serialIndex : 0
  );
  const [hasMultipleRecords, setHasMultipleRecords] = useState(false);

  useEffect(() => {
    if (parentIsSerial) {
      setActiveStep(serialIndex);
    }
  }, [parentIsSerial, serialIndex]);

  const isModalOpen =
    attributeRecordModal.isOpen || attributeRecordDeleteModal.isOpen;

  // The More actions sheet closes as its action's modal opens, so the modal
  // returns focus to the button that opened the sheet.
  const actionsSheetOpenerRef = useRef<HTMLElement | null>(null);
  const bottomBarRef = useMesBottomBar();

  const {
    actionsSheet,
    active,
    activeTab,
    completeModal,
    eventType,
    finishModal,
    isOverdue,
    issueModal,
    laborProductionEvent,
    machineProductionEvent,
    operation,
    progress,
    reworkModal,
    scrapModal,
    selectedMaterial,
    setActiveTab,
    setSelectedMaterial,
    setupProductionEvent
  } = useOperation({
    operation: originalOperation,
    events,
    pauseInterval: isModalOpen || workUnit.pickerOpen,
    procedure,
    // In batch mode the realtime subscription follows the batch's events (all
    // members) rather than this operation's own.
    batchId: batch?.id,
    // Operators work from the instructions; the job's facts are a tab away.
    defaultTab: isRichTextEmpty(
      originalOperation.workInstruction as JSONContent
    )
      ? "details"
      : "procedure"
  });
  // Images or more than a few paragraphs: the instruction is the main read.
  // Batch mode: the selected material's outstanding requirement ACROSS the
  // batch — the shared pick is split pro-rata over every member, so defaulting
  // to one member's share would under-serve all of them.
  const selectedBatchRemaining = (() => {
    if (!isBatched || !selectedMaterial?.itemId) return undefined;
    const totals = batchMaterialTotals?.[selectedMaterial.itemId];
    return totals
      ? Math.max(0, round(totals.required - totals.issued))
      : undefined;
  })();

  // In batch mode the shared timer is judged against the batch's TOTAL plan:
  // ONE shared setup (the largest member's — that is the point of batching), the
  // per-type labor/machine buckets (the `Times` denominators), and a wall-clock
  // `duration` (setup + each member's run — the longer of its labor and machine
  // — combined per the process's batch type), shared with the scheduler and the
  // ERP surfaces via `@carbon/utils` `batchPlanBreakdown`. `displayOperation`
  // feeds the info-bar duration, the header timers, the Times denominators,
  // so a batch timer reads against the whole batch, not one
  // member. A batch with no planned time anywhere still gets a Machine timer
  // (fallback of 1).
  const displayOperation = useMemo<OperationWithDetails>(() => {
    if (!batch) return operation;
    const durations = (batch.operations ?? []).map((m) => {
      try {
        const d = makeDurations({
          setupTime: m.setupTime ?? 0,
          setupUnit: (m.setupUnit ?? "Total Minutes") as string,
          laborTime: m.laborTime ?? 0,
          laborUnit: (m.laborUnit ?? "Minutes/Piece") as string,
          machineTime: m.machineTime ?? 0,
          machineUnit: (m.machineUnit ?? "Minutes/Piece") as string,
          operationQuantity: m.operationQuantity
        });
        return {
          setupDuration: d.setupDuration,
          laborDuration: d.laborDuration,
          machineDuration: d.machineDuration
        };
      } catch {
        // A member without times contributes nothing.
        return { setupDuration: 0, laborDuration: 0, machineDuration: 0 };
      }
    });
    const plan = batchPlanBreakdown(
      durations,
      batch.process?.batchType ?? "Sequential"
    );
    const totals = {
      setupDuration: plan.setup,
      laborDuration: plan.labor,
      machineDuration: plan.machine
    };
    let duration = plan.total;
    // No planned time anywhere → keep a drawable Machine timer so the operator
    // can still record work (the total follows the fallback bucket).
    if (
      totals.setupDuration === 0 &&
      totals.laborDuration === 0 &&
      totals.machineDuration === 0
    ) {
      totals.machineDuration = 1;
      duration = 1;
    }
    return {
      ...operation,
      ...totals,
      duration
    };
  }, [batch, operation]);

  const projectedCompletionDate = operation.projectedCompletionAt
    ? operation.projectedCompletionAt.slice(0, 10)
    : null;
  const daysBehindTarget =
    projectedCompletionDate && operation.operationDueDate
      ? parseDate(projectedCompletionDate).compare(
          parseDate(operation.operationDueDate.slice(0, 10))
        )
      : 0;
  const isBehindTarget = daysBehindTarget > 0;
  const behindTargetLabel = useBehindTargetLabel(daysBehindTarget);

  // The status bar's quantity meter counts the whole run when batched.
  const quantityProgress = useMemo(() => {
    if (!batch) {
      return {
        complete: operation.quantityComplete,
        target: operation.targetQuantity,
        reworked: operation.quantityReworked ?? 0,
        scrapped: operation.quantityScrapped ?? 0
      };
    }
    const members = batch.operations ?? [];
    return {
      complete: members.reduce((n, m) => n + (m.quantityComplete ?? 0), 0),
      target: members.reduce((n, m) => n + (m.operationQuantity ?? 0), 0),
      reworked: 0,
      scrapped: members.reduce((n, m) => n + (m.quantityScrapped ?? 0), 0)
    };
  }, [batch, operation]);

  // Notes are one job's thread, so a Notes tab left open in the job scope falls
  // back to Details on the batch.
  const tab = scope === "batch" && activeTab === "chat" ? "details" : activeTab;
  const mode = useMode();
  const { operationId } = useParams();

  const modelUpload =
    job.modelPath || operation.itemModelPath
      ? {
          modelPath: operation.itemModelPath ?? job.modelPath,
          modelId: operation.itemModelId ?? job.modelId,
          modelName: operation.itemModelName ?? job.modelName,
          modelSize: operation.itemModelSize ?? job.modelSize
        }
      : null;

  const modelPath = operation.itemModelPath ?? job.modelPath ?? null;
  // Prefer the authoritative id (mirrors the modelPath precedence) over deriving
  // it from the path — legacy paths whose basename isn't the id would otherwise
  // resolve a phantom id and 404 the artifacts/reoptimise lookups.
  const modelUploadId = operation.itemModelId ?? job.modelId ?? null;
  const {
    artifacts,
    awaitingModel: modelPending,
    showOptimizeProgress,
    backgroundOptimizing,
    optimizeFailed,
    canRetry,
    optimizeQueued,
    retry: onModelRetry,
    retryLabel: modelRetryLabel,
    cancel: onModelCancel,
    actionBusy: modelActionBusy
  } = useOptimizedModel({ modelPath, modelUploadId, companyId });

  const fetcher = useFetcher<Result>();

  // Lazy creation of Inspection steps for non-conformance actions
  useEffect(() => {
    async function createInspectionStepsForNonConformanceActions() {
      if (!carbon || !operationId) return;

      try {
        const activeActions = await nonConformanceActions;
        const resolvedProcedure = await procedure;

        if (activeActions.length === 0) return;

        // Check which actions already have corresponding inspection steps
        const existingSteps = resolvedProcedure.attributes.filter(
          (step: any) =>
            step.type === "Inspection" && step.nonConformanceActionId != null
        );

        const existingActionIds = new Set(
          existingSteps.map((step: any) => step.nonConformanceActionId)
        );

        // Create inspection steps for actions that don't have them
        const newSteps: Database["public"]["Tables"]["jobOperationStep"]["Insert"][] =
          [];
        let maxSortOrder = Math.max(
          ...resolvedProcedure.attributes.map((s) => s.sortOrder ?? 0),
          0
        );

        for (const action of activeActions) {
          // Assuming the action object has an id field
          const actionId = action.id;
          if (!actionId || existingActionIds.has(actionId)) continue;

          newSteps.push({
            companyId,
            createdBy: userId,
            operationId,
            name: `${action.actionTypeName} - ${action.nonConformanceId}`,
            type: "Inspection" as const,
            sortOrder: ++maxSortOrder,
            nonConformanceActionId: actionId
          });
        }

        if (newSteps.length > 0) {
          fetcher.submit(JSON.stringify(newSteps), {
            method: "post",
            action: path.to.inspectionSteps,
            encType: "application/json"
          });
        }
      } catch (error) {
        log.error(
          "Failed to create inspection steps for non-conformance actions",
          { error }
        );
      }
    }

    createInspectionStepsForNonConformanceActions();
    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
  }, [
    carbon,
    operationId,
    nonConformanceActions,
    procedure,
    companyId,
    userId
  ]);

  const [selectedStep, setSelectedStep] = useState<JobOperationStep | null>(
    null
  );

  const onRecordStepRecord = (attribute: JobOperationStep) => {
    flushSync(() => {
      setSelectedStep(attribute);
    });
    attributeRecordModal.onOpen();
  };

  const onDeleteStepRecord = (attribute: JobOperationStep) => {
    flushSync(() => {
      setSelectedStep(attribute);
    });
    attributeRecordDeleteModal.onOpen();
  };

  const onDeselectStep = () => {
    attributeRecordModal.onClose();
    attributeRecordDeleteModal.onClose();
  };

  const layoutData = useRouteData<{ location: string }>(
    path.to.authenticatedRoot
  );
  const locationId = layoutData?.location;

  // The process requires an ability this operator lacks and its policy is
  // 'block': no production work here. The routes refuse it too.
  const abilityBlocked = gates.ability?.policy === "Block";
  const completeTask = useCompleteTaskStep({
    index: activeStep,
    unitId: stepUnitId
  });
  // What the shared step list (`@carbon/shop-floor`) records through.
  const stepListConfig = (steps: JobOperationStep[]) => ({
    records: recordsAtIndex(steps, activeStep),
    recordIndex: activeStep,
    userId,
    disabled: abilityBlocked || writesBlocked,
    pendingStepIds: completeTask.pendingStepIds,
    onRecord: onRecordStepRecord,
    onComplete: completeTask.onComplete,
    onDelete: onDeleteStepRecord,
    resolveImageUrl: getPrivateUrl,
    renderMentions: renderStepMentions,
    renderMention,
    renderResults: (step: JobOperationStep) => (
      <InspectionResultChips step={step} activeStep={activeStep} />
    )
  });
  // A batch spans jobs, so it has no one method version.
  const shownMethodVersion = scope === "batch" ? null : methodVersion;

  // Space starts and pauses one timer: the running one, else the selected.
  const timerTypes = operationTimerTypes({
    setup: displayOperation.setupDuration,
    labor: displayOperation.laborDuration,
    machine: displayOperation.machineDuration
  });
  const shortcutType =
    timerTypes.find(
      (type) => active[type.toLowerCase() as keyof typeof active]
    ) ??
    (timerTypes.includes(eventType as WorkType) ? eventType : timerTypes[0]);
  // Only one of the header and the phone app bar mounts (`phone`), so each
  // timer's form and test id exist once.
  const renderTimer = (type: WorkType) => (
    <StartStopButton
      key={type}
      shortcut={type === shortcutType}
      elapsedMs={progress[type.toLowerCase() as keyof typeof progress]}
      eventType={type}
      job={job}
      operation={operation}
      setupProductionEvent={setupProductionEvent}
      laborProductionEvent={laborProductionEvent}
      machineProductionEvent={machineProductionEvent}
      isTrackedActivity={
        !isBatched &&
        (method?.requiresSerialTracking === true ||
          method?.requiresBatchTracking === true)
      }
      trackedEntityId={trackedEntityId}
      startDisabled={startBlocked(gates, type)}
      requirePauseReason={gates.requirePauseReason}
    />
  );
  const logCompletedDisabled =
    abilityBlocked || (isSerialOperation && !heldUnitOpen);
  const openLogCompleted = isBatched
    ? batchCompleteModal.onOpen
    : completeModal.onOpen;
  const askForUnit = () => {
    toast.info(t`Select a unit first`);
    workUnit.askForUnit();
  };

  const completeFetcher = useFetcher<Result>();
  useKeyboardWedge({
    test: (input) => !!kanban && isKanbanCompleteScan(input, kanban),
    callback: () => {
      // Complete the unit the operator holds, never one the server picks: at a
      // later operation that pick need not be the unit in their hands.
      const target = kanbanCompleteTarget({
        requiresSerialTracking: !!parentIsSerial,
        isFirstOperation,
        selectedEntityId: heldUnit?.id ?? null,
        selectedIsIncomplete: heldUnitOpen,
        soleUnitId: soleUnitId(trackedEntities, operation.operationQuantity)
      });
      if (target.action === "select") return askForUnit();
      const endPath = path.to.endOperation(operation.id);
      return completeFetcher.load(
        target.trackedEntityId
          ? `${endPath}?trackedEntityId=${target.trackedEntityId}`
          : endPath
      );
    },
    inTextFields: true,
    // The wedge completes this single op via endOperation — never for a batched
    // member; the batch completes as a whole.
    active: !!kanban?.id && !isBatched && !abilityBlocked
  });

  // A traveler scan issues the unit into this operation, opens the unit it
  // already sits in, or goes to its traveler.
  useTravelerScan({
    operationId: operation.id,
    parentTrackedEntityId: trackedEntityId,
    active: !issueModal.isOpen && !isBatched && !abilityBlocked,
    onUnitOpened: workUnit.pick,
    onUnitRequired: askForUnit
  });

  const item = items.find((it) => it.id === operation.itemId);

  const scrapParts = useScrapParts(operation.id);
  const notes = useOperationNotes(operation.id);

  const openIssueModal = (material: JobMaterial | null) => {
    flushSync(() => {
      setSelectedMaterial(material);
    });
    issueModal.onOpen();
  };

  // A part mentioned in the work instruction or a step: its card, with Issue
  // and Scrap for the job's matching material.
  const renderMention = (target: MentionTarget) => (
    <PartMention
      target={target}
      operationId={operation.id}
      materials={materials}
      onIssue={openIssueModal}
      onScrap={(material) => scrapParts.open(material.id ?? undefined)}
      onRequest={requestMaterial}
      disabled={abilityBlocked || (writesBlocked && !shownUnitId)}
    />
  );

  // An item sticker scan issues one piece of a part (all the job still needs
  // of a material or consumable). When the operator must choose (a serial
  // part, a short lot), the Issue dialog opens on the material. A scan made
  // with the dialog open still issues, and that issue closes the dialog: its
  // item link is no lot number.
  useItemScan({
    operationId: operation.id,
    parentTrackedEntityId: trackedEntityId,
    active: !isBatched && !abilityBlocked,
    isDialogOpen: issueModal.isOpen,
    onIssued: issueModal.onClose,
    unitRequired: writesBlocked,
    onUnitRequired: askForUnit,
    onChoose: (materialId) =>
      materials.then((resolved) =>
        openIssueModal(
          resolved.materials.find((material) => material.id === materialId) ??
            null
        )
      )
  });

  // Mounted by BOTH the per-job materials table and the batch overview —
  // the batch scope's Pick opens the same shared-pick modal.
  const renderIssueModal = (
    resolvedMaterials: Awaited<typeof materials> | undefined
  ) => (
    <IssueMaterialModal
      open={issueModal.isOpen}
      operationId={operation.id}
      // The process view issues the whole quantity at
      // once, so picked lots may pre-fill when the
      // parent is a single entity. The modal enforces
      // the full rule: a picking list exists AND (the
      // parent is not serialized OR the operation
      // makes exactly one unit).
      allowPrefill
      parentUnitCount={operation.operationQuantity ?? undefined}
      expiredEntityPolicy={expiredEntityPolicy}
      autoSelectMaterialWithoutPickingList={
        autoSelectMaterialWithoutPickingList
      }
      locationId={locationId}
      workCenterId={operation.workCenterId ?? undefined}
      material={selectedMaterial ?? undefined}
      batchId={batch?.id ?? undefined}
      batchRemainingQuantity={selectedBatchRemaining}
      // Unconsume may name a finished unit; Issue waits for an open one.
      parentId={shownUnitId ?? ""}
      issueBlocked={writesBlocked}
      parentOnHold={shownUnitHolds.length > 0}
      parentIdIsSerialized={method?.requiresSerialTracking ?? false}
      trackedInputs={resolvedMaterials?.trackedInputs ?? []}
      onClose={issueModal.onClose}
    />
  );

  // The job's pages, listed under More actions. External ones open a tab.
  const jobLinks: JobOperationLink[] = [
    ...(scope === "job"
      ? [
          {
            key: "traveler",
            href: path.to.file.jobTraveler(operation.jobMakeMethodId),
            icon: <LuQrCode />,
            label: <Trans>Job Traveler</Trans>
          },
          {
            key: "job",
            // A subassembly's operation opens its own make method, not the
            // job header.
            link: (
              <Link
                to={
                  operation.parentMaterialId
                    ? path.to.jobMakeMethodDetail(
                        operation.jobId,
                        operation.jobMakeMethodId
                      )
                    : path.to.jobDetail(operation.jobId)
                }
              />
            ),
            icon: <LuCirclePlay />,
            label: <Trans>Job Details</Trans>
          },
          ...pickingLists.map((list) => ({
            key: list.id,
            link: <Link to={path.to.pickingDetail(list.id)} />,
            icon: <LuListChecks />,
            label: (
              <>
                <Trans>Pick List</Trans> {list.pickingListId}
              </>
            )
          }))
        ]
      : []),
    ...(scope === "batch" && batch
      ? [
          {
            key: "batch",
            href: path.to.batchDetail(batch.id as string),
            icon: <LuLayers />,
            label: <Trans>Batch Details</Trans>
          },
          {
            key: "batch-list",
            href: path.to.file.batchList(batch.id as string),
            icon: <LuPrinter />,
            label: <Trans>Print batch list</Trans>
          }
        ]
      : []),
    ...(item && (scope === "job" || batchFacts?.items.length === 1)
      ? [
          {
            key: "item",
            link: <Link to={path.to.itemMaster(item.id, item.type)} />,
            icon: <MethodItemTypeIcon type={item.type} />,
            label: <Trans>Item Master</Trans>
          }
        ]
      : [])
  ];

  // One control for "which part of the batch am I looking at": the batch,
  // this job, or (via the chevron) another member job.
  const scopeControl = batch ? (
    <div className="flex shrink-0 items-center rounded-full border bg-card p-0.5 text-sm">
      <button
        type="button"
        aria-pressed={scope === "batch"}
        aria-label={t`Whole batch`}
        onClick={() => setParams({ scope: "" })}
        className={cn(
          "flex items-center gap-1.5 rounded-full px-3 py-1 transition-[background-color,color,scale] active:scale-[0.98]",
          scope === "batch"
            ? "bg-accent text-foreground"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        <LuLayers className="size-3.5" />
        <span className="font-medium tabular-nums">{batch.readableId}</span>
        <span className="opacity-60">
          {t`${(batch.operations ?? []).length} jobs`}
        </span>
        {isCompleting && (
          <Badge variant="yellow" className="ml-0.5">
            <Trans>Completing</Trans>
          </Badge>
        )}
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-pressed={scope === "job"}
            aria-label={t`Choose a job`}
            className={cn(
              "flex items-center gap-1 rounded-full py-1 pl-3 pr-2 font-medium transition-[background-color,color,scale] active:scale-[0.98]",
              scope === "job"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {scope === "job" ? operation.jobReadableId : <Trans>Jobs</Trans>}
            <LuChevronDown className="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-[240px]">
          <DropdownMenuLabel>
            <Trans>Open a job in this batch</Trans>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {[...(batch.operations ?? [])]
            .sort((a, b) =>
              (
                (a.job as { jobId?: string | null } | null)?.jobId ?? ""
              ).localeCompare(
                (b.job as { jobId?: string | null } | null)?.jobId ?? "",
                undefined,
                { numeric: true }
              )
            )
            .map((member) => {
              const isOpen = scope === "job" && member.id === operation.id;
              return (
                <DropdownMenuItem key={member.id} asChild>
                  <Link to={`${path.to.operation(member.id)}?scope=job`}>
                    <DropdownMenuIcon
                      icon={
                        isOpen ? (
                          <LuCheck className="text-emerald-500" />
                        ) : (
                          <LuClipboardCheck />
                        )
                      }
                    />
                    <span className="truncate">
                      {(member.job as { jobId?: string | null } | null)
                        ?.jobId ?? member.id}
                      {member.jobMakeMethod?.item?.readableIdWithRevision
                        ? ` — ${member.jobMakeMethod.item.readableIdWithRevision}`
                        : ""}
                    </span>
                  </Link>
                </DropdownMenuItem>
              );
            })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  ) : undefined;

  // The steps as the screen shows them, in order, with the record set they
  // show and how they record.
  const procedureFor = (resolved: Awaited<typeof procedureWithKitParts>) => {
    const steps = shownSteps(resolved.attributes).toSorted(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
    );
    const maxRecords = parentIsSerial
      ? trackedEntities.length
      : operation.operationQuantity + operation.quantityScrapped;
    const isRecordSetStarted = recordSetIsStarted(steps, activeStep);
    const canNavigateNext =
      isRecordSetStarted &&
      activeStep < operation.operationQuantity + operation.quantityScrapped - 1;
    const showNavigation =
      hasMultipleRecords ||
      steps.some((step) => step.jobOperationStepRecord.length > 1);
    const recordSet: JobOperationRecordSet = {
      unit: parentIsSerial
        ? recordIndex === null
          ? null
          : {
              position: unitPosition,
              count: Math.max(units.length, operation.operationQuantity ?? 0)
            }
        : undefined,
      index: activeStep,
      paging:
        showNavigation && !parentIsSerial
          ? {
              canNext: canNavigateNext,
              onPrevious: () => setActiveStep(activeStep - 1),
              onNext: () => setActiveStep(activeStep + 1)
            }
          : undefined,
      newRecord:
        !parentIsSerial && isRecordSetStarted
          ? {
              disabled: activeStep + 1 >= maxRecords,
              onClick: () => {
                const nextRecord = activeStep + 1;
                if (nextRecord >= maxRecords) {
                  toast.warning(t`Maximum number of records reached`);
                  return;
                }
                setHasMultipleRecords(true);
                setActiveStep(nextRecord);
              }
            }
          : undefined
    };
    return {
      steps,
      parameters: resolved.parameters,
      instructions: {
        ...stepListConfig(steps),
        // Serial work is one unit at a time; other work covers the operation.
        kitParts: kitPartsByStep(
          resolved.kitPartsUsedHere,
          items,
          parentIsSerial ? undefined : operation.operationQuantity
        )
      },
      recordSet
    };
  };
  const deferredProcedure: Deferred<ReturnType<typeof procedureFor>> = (
    render,
    fallback
  ) => (
    <Suspense key={`procedure-${operationId}`} fallback={fallback}>
      <Await resolve={procedureWithKitParts}>
        {(resolved) => render(procedureFor(resolved))}
      </Await>
    </Suspense>
  );

  const dueLabel = ["ASAP", "No Deadline"].includes(operation.jobDeadlineType)
    ? operation.jobDeadlineType
    : operation.jobDueDate
      ? t`Due ${formatRelativeTime(
          convertDateStringToIsoString(operation.jobDueDate)
        )}`
      : "–";
  const deadlineIcon = (
    <DeadlineIcon
      deadlineType={operation.jobDeadlineType}
      overdue={isOverdue}
    />
  );

  return (
    <>
      <JobOperationRun
        key={`operation-${operation.id}`}
        tab={tab}
        onTabChange={setActiveTab}
        phone={isPhone}
        // The outlet frame is only min-height bounded (other MES screens
        // page-scroll), so the shell takes the viewport itself, less the
        // frame's md:my-2 inset.
        className="h-svh op-md:h-[calc(100svh-1rem)]"
        title={
          scope === "batch" && batch
            ? batch.readableId
            : operation.jobReadableId
        }
        subtitle={joinDetails(
          operation.itemReadableId,
          releasedMethodVersion(shownMethodVersion),
          operation.description
        )}
        phoneSubtitle={withMethodVersion(shownMethodVersion, origin.label)}
        badges={<MethodVersionBadge methodVersion={shownMethodVersion} />}
        leading={<SidebarTrigger className="size-9" />}
        back={{ label: origin.label, link: <Link to={origin.to} /> }}
        planned={{
          setup: displayOperation.setupDuration,
          labor: displayOperation.laborDuration,
          machine: displayOperation.machineDuration
        }}
        elapsed={progress}
        active={active}
        renderTimer={renderTimer}
        quantity={quantityProgress}
        batch={isBatched}
        onLogCompleted={openLogCompleted}
        logCompletedDisabled={logCompletedDisabled}
        logCompletedTestId={getTestId("action", "operation.logCompleted")}
        onSelectUnit={canPickUnit ? workUnit.askForUnit : undefined}
        actions={{
          blocked: abilityBlocked,
          writesBlocked,
          // Scrap and Rework are per-operation writes; on a batch the batch
          // completion records scrap per member instead.
          onScrap: isBatched ? undefined : scrapModal.onOpen,
          onRework: isBatched ? undefined : reworkModal.onOpen,
          onScrapParts: () => scrapParts.open(),
          onQualityIssue: qualityIssueModal.onOpen,
          onNeedMaterial: () => requestMaterial(),
          onMaintenance:
            workCenter && !gates.maintenance
              ? maintenanceModal.onOpen
              : undefined,
          onFinish: isBatched ? batchCompleteModal.onOpen : finishModal.onOpen,
          onStepRecords:
            isSerialOperation && heldUnit
              ? () => showStepRecords(heldUnit)
              : undefined,
          links: jobLinks
        }}
        sheetOpen={actionsSheet.isOpen}
        onSheetOpenChange={(open) =>
          open ? actionsSheet.onOpen() : actionsSheet.onClose()
        }
        sheetOpenerRef={actionsSheetOpenerRef}
        scope={scopeControl}
        facts={{
          customer:
            scope === "batch" && batchFacts
              ? batchFacts.customers.length === 0
                ? null
                : batchFacts.customers.length === 1
                  ? batchFacts.customers[0]
                  : t`${batchFacts.customers.length} customers`
              : job.customer?.name,
          description: operation.description,
          status:
            scope === "batch" && batch
              ? {
                  icon: <LuLayers className="text-muted-foreground" />,
                  label: isCompleting ? t`Completing` : t`Released`
                }
              : operation.operationStatus
                ? {
                    icon: (
                      <OperationStatusIcon
                        status={
                          operation.jobStatus === "Paused"
                            ? "Paused"
                            : operation.operationStatus
                        }
                      />
                    ),
                    label:
                      operation.jobStatus === "Paused"
                        ? "Paused"
                        : operation.operationStatus
                  }
                : null,
          methodVersion:
            scope !== "batch" && methodVersion
              ? formatMethodVersion(methodVersion)
              : null,
          // Batch mode shows the batch's planned total (shared setup +
          // summed work).
          plannedDurationMs: displayOperation.duration,
          due:
            scope === "batch" && batchFacts
              ? {
                  icon: (
                    <DeadlineIcon
                      deadlineType={
                        (batchFacts.deadline ??
                          "Hard Deadline") as typeof operation.jobDeadlineType
                      }
                      overdue={batchOverdue}
                    />
                  ),
                  label: batchFacts.dueDate
                    ? t`First due ${formatRelativeTime(
                        convertDateStringToIsoString(batchFacts.dueDate)
                      )}`
                    : (batchFacts.deadline ?? ""),
                  overdue: batchOverdue
                }
              : operation.jobDeadlineType
                ? { icon: deadlineIcon, label: dueLabel, overdue: isOverdue }
                : null
        }}
        workInstruction={operation.workInstruction as JSONContent}
        procedure={deferredProcedure}
        renderMention={renderMention}
        renderRecordedValue={(step, className) => (
          <PreviewStepRecord
            step={step}
            activeStep={activeStep}
            className={className || undefined}
          />
        )}
        batchInstructions={
          scope === "batch" && batch ? (
            <BatchOverview
              view="instructions"
              batch={batch}
              totals={batchMaterialTotals ?? {}}
              currentMaterials={[]}
              onIssue={() => {}}
              workInstructions={batchWorkInstructions}
              onDownloadFile={downloadFile}
            />
          ) : undefined
        }
        banners={
          <>
            {isCompleting && (
              <div className="px-4 pt-4 op-lg:px-6">
                <Card>
                  <CardContent className="py-4">
                    <HStack className="justify-between">
                      <span className="text-sm">
                        <Trans>
                          A previous completion did not finish. Retrying resumes
                          the remaining steps — quantities are not
                          double-counted.
                        </Trans>
                      </span>
                      <Badge variant="yellow">
                        <Trans>Completing</Trans>
                      </Badge>
                    </HStack>
                  </CardContent>
                </Card>
              </div>
            )}
            <StartGateBanners
              gates={gates}
              runsMachine={displayOperation.machineDuration > 0}
              className="px-4 pt-4 op-lg:px-6"
            />
            {shownUnitHolds.length > 0 && (
              <div className="px-4 pt-4 op-lg:px-6">
                <UnitHoldBanner
                  serialNumber={heldUnit?.readableId}
                  issues={shownUnitHolds}
                />
              </div>
            )}
            {scope === "job" && batch && (
              <div className="px-4 pt-4 op-lg:px-6">
                <Alert>
                  <LuLayers />
                  <AlertTitle>
                    <Trans>
                      {operation.jobReadableId} runs in batch {batch.readableId}
                    </Trans>
                  </AlertTitle>
                  <AlertDescription>
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                      <span className="text-pretty">
                        <Trans>
                          The timer and completion are shared by all{" "}
                          {(batch.operations ?? []).length} jobs. Steps,
                          materials and files here are this job's own.
                        </Trans>
                      </span>
                      <Button
                        variant="secondary"
                        leftIcon={<LuChevronLeft />}
                        onClick={() => setParams({ scope: "" })}
                      >
                        <Trans>Back to batch</Trans>
                      </Button>
                    </div>
                    {/* Member links land here, so the planner's notes
                        follow the operator out of the batch view. */}
                    {batch.notes?.trim() && (
                      <div className="mt-3 border-t pt-3">
                        <p className="font-medium text-foreground">
                          <Trans>Batch notes</Trans>
                        </p>
                        <p className="whitespace-pre-wrap break-words">
                          {batch.notes}
                        </p>
                      </div>
                    )}
                  </AlertDescription>
                </Alert>
              </div>
            )}
          </>
        }
        batchOverview={
          scope === "batch" && batch ? (
            <Suspense
              key={`batch-overview-${operationId}`}
              fallback={<TableSkeleton />}
            >
              <Await resolve={materials}>
                {(resolvedMaterials) => (
                  <BatchOverview
                    batch={batch}
                    totals={batchMaterialTotals ?? {}}
                    currentMaterials={resolvedMaterials?.materials ?? []}
                    onIssue={openIssueModal}
                    workInstructions={batchWorkInstructions}
                    onDownloadFile={downloadFile}
                  />
                )}
              </Await>
            </Suspense>
          ) : undefined
        }
        summary={{
          thumbnail: thumbnailPath ? (
            <ItemThumbnail thumbnailPath={thumbnailPath} size="xl" />
          ) : null,
          title: operation.description,
          badges: operation.reworkId ? (
            <ReworkBadge correctionName={correctionName} />
          ) : null,
          itemId: operation.itemReadableId,
          timePerPieceMs:
            ((progress.setup ?? 0) +
              (progress.labor ?? 0) +
              (progress.machine ?? 0)) /
            // Batch mode: the timer is shared, so the per-piece rate is
            // elapsed over ALL members' completed parts — a quantity-weighted
            // average, matching how completion slices the shared time
            // (weight = operationQuantity).
            Math.max(
              batch
                ? (batch.operations ?? []).reduce(
                    (sum, m) => sum + (m.quantityComplete ?? 0),
                    0
                  )
                : operation.quantityComplete,
              1
            ),
          unitOfMeasure: operation.itemUnitOfMeasure,
          completed: operation.quantityComplete,
          target: operation.targetQuantity,
          scrapped: operation.quantityScrapped,
          due: {
            label: dueLabel,
            overdue: isOverdue,
            icon: deadlineIcon,
            date: operation.jobDueDate ? (
              <DateTime value={operation.jobDueDate} variant="date" />
            ) : null,
            neededBy:
              operation.operationDueDate &&
              operation.operationDueDate.slice(0, 10) !==
                operation.jobDueDate?.slice(0, 10)
                ? formatDate(operation.operationDueDate)
                : null,
            projected: projectedCompletionDate
              ? {
                  date: formatDate(projectedCompletionDate),
                  behind: isBehindTarget ? behindTargetLabel : null
                }
              : null
          }
        }}
        notices={
          <Suspense key={`non-conformance-actions-${operationId}`}>
            <Await resolve={nonConformanceActions}>
              {(resolvedNonConformanceActions) => {
                return resolvedNonConformanceActions.map((action) => {
                  if (Object.keys(action.notes).length === 0) {
                    return null;
                  }

                  return (
                    <>
                      <Separator />
                      <div className="flex flex-col items-start justify-between w-full">
                        <div className="flex flex-col gap-4 p-4 op-lg:p-6 w-full">
                          <div className="flex flex-col gap-0.5">
                            <Heading size="h3">{action.actionTypeName}</Heading>
                            <div>
                              <Badge variant="outline">
                                {action.nonConformanceId}
                              </Badge>
                            </div>
                          </div>
                          <div
                            className="prose dark:prose-invert prose-sm max-w-none"
                            dangerouslySetInnerHTML={{
                              __html: generateHTML(action.notes)
                            }}
                          />
                        </div>
                      </div>
                    </>
                  );
                });
              }}
            </Await>
          </Suspense>
        }
        materials={{
          content: (
            <Suspense
              key={`materials-${operationId}`}
              fallback={<TableSkeleton />}
            >
              <Await resolve={materials}>
                {(resolvedMaterials) => (
                  <OperationMaterials
                    materials={resolvedMaterials?.materials ?? []}
                    kitPartsUsedHere={resolvedMaterials?.kitPartsUsedHere ?? []}
                    operationId={operation.id}
                    parentIsSerial={parentIsSerial ?? false}
                    batchMaterialTotals={
                      isBatched ? batchMaterialTotals : undefined
                    }
                    onIssue={openIssueModal}
                    onScrap={(material) =>
                      scrapParts.open(material.id ?? undefined)
                    }
                    // A finished unit looked back at still opens the Issue
                    // dialog, for Unconsume only.
                    disabled={abilityBlocked || (writesBlocked && !shownUnitId)}
                  />
                )}
              </Await>
            </Suspense>
          ),
          onIssue: () => openIssueModal(null),
          // A finished unit looked back at opens it for Unconsume.
          issueDisabled: abilityBlocked || (writesBlocked && !shownUnitId)
        }}
        files={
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
                                      Math.floor(
                                        (modelUpload.modelSize ?? 0) / 1024
                                      )
                                    )
                                  : "--"}
                              </Td>
                              <Td>
                                <div className="flex justify-end w-full">
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <IconButton
                                        aria-label="More"
                                        icon={<LuEllipsisVertical />}
                                        variant="secondary"
                                      />
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end">
                                      <DropdownMenuItem
                                        shortcut={MENU_ITEM_SHORTCUTS.download}
                                        onClick={() =>
                                          downloadModel(modelUpload)
                                        }
                                      >
                                        <DropdownMenuIcon
                                          icon={<LuDownload />}
                                        />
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
                              <Tr
                                key={`file-${file.id}`}
                                className="[&>td]:py-3"
                              >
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
                                      <span className="font-medium">
                                        {file.name}
                                      </span>
                                    )}
                                  </HStack>
                                </Td>
                                <Td className="text-sm font-mono">
                                  {convertKbToString(
                                    Math.floor(
                                      (file.metadata?.size ?? 0) / 1024
                                    )
                                  )}
                                </Td>
                                <Td>
                                  <div className="flex justify-end w-full">
                                    <DropdownMenu>
                                      <DropdownMenuTrigger asChild>
                                        <IconButton
                                          aria-label="More"
                                          icon={<LuEllipsisVertical />}
                                          variant="secondary"
                                        />
                                      </DropdownMenuTrigger>
                                      <DropdownMenuContent align="end">
                                        <DropdownMenuItem
                                          shortcut={
                                            MENU_ITEM_SHORTCUTS.download
                                          }
                                          onClick={() => downloadFile(file)}
                                        >
                                          <DropdownMenuIcon
                                            icon={<LuDownload />}
                                          />
                                          Download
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
        }
        serials={
          parentIsSerial
            ? {
                actions: trackedEntities?.length > 0 && (
                  <HStack>
                    <PrintButton
                      sourceDocument="Operation"
                      sourceDocumentId={operationId!}
                      locationId={locationId}
                      context="workCenter"
                      workCenterId={operation.workCenterId ?? undefined}
                      size="lg"
                      fileRoutes={{
                        pdf: path.to.file.operationLabelsPdf,
                        zpl: path.to.file.operationLabelsZpl
                      }}
                    />
                    <Button
                      variant="secondary"
                      size="lg"
                      leftIcon={<LuBarcode />}
                      onClick={workUnit.askForUnit}
                    >
                      <Trans>Scan</Trans>
                    </Button>
                  </HStack>
                ),
                content: (
                  <div className="w-full overflow-hidden rounded-lg border bg-card">
                    <Table className="w-full text-base">
                      <Thead className="bg-muted/40">
                        <Tr>
                          <Th className="text-sm">
                            <Trans>Serial</Trans>
                          </Th>
                          <Th className="text-right" />
                        </Tr>
                      </Thead>
                      <Tbody className="[&>tr]:border-b [&>tr:last-child]:border-0">
                        {trackedEntities?.length === 0 ? (
                          <Tr>
                            <Td
                              colSpan={24}
                              className="py-8 text-muted-foreground text-center"
                            >
                              <LuTriangleAlert className="text-red-500 size-4" />
                              <Trans>No serial numbers</Trans>
                            </Td>
                          </Tr>
                        ) : (
                          listedUnits.map((entity) => (
                            <Tr
                              key={`serial-${entity.id}`}
                              className={cn(
                                "[&>td]:py-3",
                                (entity.status === "Scrapped" ||
                                  entity.inOperationScope === false) &&
                                  "opacity-60"
                              )}
                            >
                              <Td>
                                <div className="flex gap-2 items-center">
                                  <div className="flex flex-col min-w-0">
                                    {entity.readableId ? (
                                      <>
                                        <span className="font-medium truncate">
                                          {entity.readableId}
                                        </span>
                                        <span className="text-xs text-muted-foreground font-mono truncate">
                                          {entity.id}
                                        </span>
                                      </>
                                    ) : (
                                      <>
                                        <span className="font-medium text-muted-foreground truncate">
                                          <Trans>No serial number</Trans>
                                        </span>
                                        <span className="text-xs text-muted-foreground font-mono truncate">
                                          {entity.id}
                                        </span>
                                      </>
                                    )}
                                  </div>
                                  {entity.id === shownUnitId && (
                                    <LuCheck className="text-emerald-500 size-4 shrink-0" />
                                  )}
                                  <Copy text={entity.readableId || entity.id} />
                                  {entity.status === "Scrapped" && (
                                    <Badge variant="red">
                                      <Trans>Scrapped</Trans>
                                    </Badge>
                                  )}
                                </div>
                                {/* The list keeps every unit (step records
                                          are keyed by position); a unit this
                                          rework doesn't apply to can't be picked. */}
                                {entity.inOperationScope === false && (
                                  <span className="text-sm text-muted-foreground">
                                    <Trans>Not in this operation</Trans>
                                  </span>
                                )}
                              </Td>

                              <Td className="text-right">
                                <div className="flex justify-end gap-2">
                                  <IconButton
                                    aria-label={`${t`Step Records`}: ${entity.readableId || entity.id}`}
                                    variant="secondary"
                                    size="lg"
                                    icon={<LuHistory />}
                                    onClick={() => showStepRecords(entity)}
                                  />
                                  <PrintButton
                                    sourceDocument="Entity"
                                    sourceDocumentId={entity.id}
                                    locationId={locationId}
                                    context="workCenter"
                                    workCenterId={
                                      operation.workCenterId ?? undefined
                                    }
                                    size="lg"
                                    fileRoutes={{
                                      pdf: path.to.file.trackedEntityLabelPdf,
                                      zpl: path.to.file.trackedEntityLabelZpl
                                    }}
                                  />
                                  <Button
                                    variant="secondary"
                                    size="lg"
                                    isDisabled={
                                      entity.id === shownUnitId ||
                                      entity.status === "Scrapped" ||
                                      entity.inOperationScope === false
                                    }
                                    onClick={() =>
                                      isSerialOperation
                                        ? workUnit.pick(entity.id)
                                        : setParams({
                                            trackedEntityId: entity.id
                                          })
                                    }
                                  >
                                    <Trans>Select</Trans>
                                  </Button>
                                </div>
                              </Td>
                            </Tr>
                          ))
                        )}
                      </Tbody>
                    </Table>
                  </div>
                )
              }
            : null
        }
        model={
          modelPath ? (
            <>
              <ModelPreview
                key={modelPath}
                awaitingModel={modelPending}
                optimizing={backgroundOptimizing}
                optimizeFailed={optimizeFailed}
                sourceMissing={artifacts?.sourceAvailable === false}
                {...modelPreviewUrls(artifacts)}
                mode={mode}
                className="rounded-none"
                onRetry={canRetry ? onModelRetry : undefined}
                retryLabel={modelRetryLabel}
              />
              {showOptimizeProgress && (
                <div className="absolute inset-0 z-30 flex items-center justify-center bg-background/95 p-6">
                  <OptimizeProgress
                    key={`${modelPath}:${artifacts?.optimizeStatus}`}
                    queued={optimizeQueued}
                    onCancel={onModelCancel}
                    cancelling={modelActionBusy}
                  />
                </div>
              )}
            </>
          ) : undefined
        }
        notes={{
          content: <OperationChat operation={operation} notes={notes} />,
          count: notes.messages.length,
          // Notes are kept per job operation — on the batch there is no one
          // thread to show, so Notes opens from a job.
          disabled: scope === "batch"
        }}
        barRef={bottomBarRef}
      />
      {/* One Issue dialog for the materials table, the batch overview and
          the part cards a mention opens. */}
      <Suspense fallback={null}>
        <Await resolve={materials}>{renderIssueModal}</Await>
      </Suspense>
      {scrapParts.modal}
      {reworkModal.openCount > 0 && (
        <ReworkModal
          key={`rework-${reworkModal.openCount}`}
          operation={operation}
          jobId={job.id!}
          isOpen={reworkModal.isOpen}
          onClose={reworkModal.onClose}
          unitHolds={unitHolds}
          trackedEntities={trackedEntities}
          parentIsSerial={parentIsSerial}
          parentIsBatch={parentIsBatch}
          returnFocusRef={actionsSheetOpenerRef}
        />
      )}
      {scrapModal.openCount > 0 && (
        <QuantityModal
          key={`scrap-${scrapModal.openCount}`}
          open={scrapModal.isOpen}
          type="scrap"
          laborProductionEvent={laborProductionEvent}
          machineProductionEvent={machineProductionEvent}
          operation={operation}
          parentIsSerial={parentIsSerial}
          parentIsBatch={parentIsBatch}
          setupProductionEvent={setupProductionEvent}
          trackedEntityId={trackedEntityId}
          trackedEntityReadableId={
            trackedEntities.find((entity) => entity.id === trackedEntityId)
              ?.readableId ?? undefined
          }
          returnFocusRef={actionsSheetOpenerRef}
          onClose={scrapModal.onClose}
        />
      )}
      {completeModal.openCount > 0 && (
        <Suspense
          key={`complete-modal-${operationId}-${completeModal.openCount}`}
        >
          <Await resolve={materials}>
            {(resolvedMaterials) => {
              return (
                <QuantityModal
                  open={completeModal.isOpen}
                  type="complete"
                  laborProductionEvent={laborProductionEvent}
                  machineProductionEvent={machineProductionEvent}
                  materials={resolvedMaterials.materials}
                  operation={operation}
                  parentIsSerial={parentIsSerial}
                  parentIsBatch={parentIsBatch}
                  setupProductionEvent={setupProductionEvent}
                  trackedEntityId={trackedEntityId}
                  trackedEntityReadableId={heldUnit?.readableId ?? undefined}
                  isFirstOpenOperation={isFirstOpenOperation}
                  requireTrackedMaterialsIssued={requireTrackedMaterialsIssued}
                  returnFocusRef={actionsSheetOpenerRef}
                  onClose={completeModal.onClose}
                />
              );
            }}
          </Await>
        </Suspense>
      )}
      {finishModal.openCount > 0 && (
        <Suspense key={`finish-modal-${operationId}-${finishModal.openCount}`}>
          <Await resolve={procedure}>
            {(resolvedProcedure) => {
              const { attributes } = resolvedProcedure;
              const allStepsRecorded = attributes.every(
                (a) => a.jobOperationStepRecord !== null
              );
              return (
                <QuantityModal
                  open={finishModal.isOpen}
                  type="finish"
                  allStepsRecorded={allStepsRecorded}
                  laborProductionEvent={laborProductionEvent}
                  machineProductionEvent={machineProductionEvent}
                  operation={operation}
                  setupProductionEvent={setupProductionEvent}
                  trackedEntityId={trackedEntityId}
                  returnFocusRef={actionsSheetOpenerRef}
                  onClose={finishModal.onClose}
                />
              );
            }}
          </Await>
        </Suspense>
      )}

      {batch && batchCompleteModal.openCount > 0 && (
        <BatchCompleteModal
          key={batchCompleteModal.openCount}
          open={batchCompleteModal.isOpen}
          batch={batch}
          isCompleting={isCompleting}
          fetcher={batchCompleteFetcher}
          returnFocusRef={actionsSheetOpenerRef}
          onClose={batchCompleteModal.onClose}
        />
      )}

      <SerialSelectorModal
        open={workUnit.pickerOpen}
        availableEntities={workUnit.openUnits}
        onHoldEntities={workUnit.onHoldUnits}
        unitHolds={unitHolds}
        onClose={workUnit.closePicker}
        onCancel={() => navigate(path.to.authenticatedRoot)}
        onSelect={(entity) => workUnit.pick(entity.id)}
      />

      {stepRecordsUnit && (
        <UnitStepRecordsModal
          operationId={originalOperation.id}
          unit={stepRecordsUnit}
          open={stepRecordsModal.isOpen}
          onClose={stepRecordsModal.onClose}
        />
      )}

      {selectedStep ? (
        <RecordModal
          open={attributeRecordModal.isOpen}
          activeStep={activeStep}
          unitId={stepUnitId}
          attribute={selectedStep}
          onClose={onDeselectStep}
          onScrap={isBatched ? undefined : scrapModal.onOpen}
          onQualityIssue={qualityIssueModal.onOpen}
        />
      ) : null}

      {selectedStep && (
        <DeleteStepRecordModal
          open={attributeRecordDeleteModal.isOpen}
          onClose={attributeRecordDeleteModal.onClose}
          id={
            selectedStep?.jobOperationStepRecord.find(
              (r) => r.index === activeStep
            )?.id ?? ""
          }
          title={t`Delete Step`}
          description={t`Are you sure you want to delete this step?`}
        />
      )}

      <QualityIssueModal
        operationId={operation.id}
        trackedEntityId={
          parentIsSerial || parentIsBatch ? shownUnitId : undefined
        }
        isOpen={qualityIssueModal.isOpen}
        onClose={qualityIssueModal.onClose}
      />

      <NeedMaterialModal
        operationId={operation.id}
        unitId={trackedEntityId}
        item={requestedItem}
        isOpen={needMaterialModal.isOpen}
        onClose={needMaterialModal.onClose}
      />

      {workCenter && (
        <MaintenanceDispatch
          workCenter={workCenter}
          isOpen={maintenanceModal.isOpen}
          onClose={maintenanceModal.onClose}
        />
      )}
    </>
  );
};

// A function declaration, so Lingui folds `plural()` into the `t` message
// (see .claude/rules/i18n-lingui-system.md → Plurals).
function useBehindTargetLabel(days: number) {
  const { t } = useLingui();
  return t`${plural(days, {
    one: "Behind target by # day",
    other: "Behind target by # days"
  })}`;
}

function recordSetIsStarted(
  attributes: JobOperationStep[],
  activeStep: number
) {
  return attributes.some((att) =>
    att.jobOperationStepRecord.some(
      (record) =>
        record.index === activeStep &&
        (record.value !== null ||
          record.numericValue !== null ||
          record.booleanValue !== null ||
          record.userValue !== null)
    )
  );
}
