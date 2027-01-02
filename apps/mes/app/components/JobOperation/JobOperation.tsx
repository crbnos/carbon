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
  BarProgress,
  BottomSheet,
  BottomSheetBody,
  BottomSheetContent,
  BottomSheetHeader,
  BottomSheetTitle,
  Button,
  Card,
  CardAttribute,
  CardAttributeLabel,
  CardAttributes,
  CardAttributeValue,
  CardContent,
  CardHeader,
  CardTitle,
  Copy,
  Count,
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
  MENU_ITEM_SHORTCUTS,
  ScrollArea,
  Separator,
  SidebarTrigger,
  Table,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tbody,
  Td,
  Th,
  Thead,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Tr,
  toast,
  useDisclosure,
  useKeyboardWedge,
  useMode,
  useRouteData,
  useViewport,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { batchPlanBreakdown } from "@carbon/utils/batch-duration";
import { convertDateStringToIsoString, formatDate } from "@carbon/utils/date";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import { ModelPreview } from "@carbon/viewer/model-preview";
import { modelPreviewUrls } from "@carbon/viewer/model-upload-preview";
import { OptimizeProgress } from "@carbon/viewer/optimize-progress";
import { useOptimizedModel } from "@carbon/viewer/use-optimized-model";
import { getLocalTimeZone, parseDate, today } from "@internationalized/date";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { flushSync } from "react-dom";
import { FaCheck, FaPlus, FaTrash } from "react-icons/fa6";
import {
  LuAxis3D,
  LuBarcode,
  LuCheck,
  LuChevronDown,
  LuChevronLeft,
  LuChevronRight,
  LuCirclePlay,
  LuCirclePlus,
  LuClipboardCheck,
  LuDownload,
  LuEllipsisVertical,
  LuGitBranch,
  LuGitBranchPlus,
  LuGitPullRequest,
  LuHistory,
  LuLayers,
  LuListChecks,
  LuPackageCheck,
  LuPackageSearch,
  LuPackageX,
  LuPrinter,
  LuQrCode,
  LuSquareChartGantt,
  LuSquareUser,
  LuTags,
  LuTimer,
  LuTriangleAlert,
  LuWrench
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
import { MesAppBar } from "#/components/MesAppBar";
import { ReworkBadge } from "#/components/ReworkBadge";
import { UnitHoldBanner } from "#/components/UnitHoldBanner";
import { useDateFormatter, useUrlParams, useUser } from "#/hooks";
import { useAutoStartTimer } from "#/hooks/useAutoStartTimer";
import type { productionEventType } from "#/services/models";
import type { MethodVersion } from "#/services/operations.service";
import type {
  BatchMaterialTotal,
  BatchWorkInstructions,
  JobOperationBatch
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
import { formatMethodVersion } from "#/utils/methodVersion";
import { useOrigin } from "#/utils/origin";
import type { PrinterPlace } from "#/utils/partialIdTags";
import { path } from "#/utils/path";
import {
  autoStartAllowed,
  type StartGates,
  startBlocked,
  type WorkType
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
import {
  Controls,
  IconButtonWithTooltip,
  StartStopButton,
  Times,
  WorkTypeToggle
} from "./components/Controls";
import { IssueMaterialModal } from "./components/IssueMaterialModal";
import { MaintenanceDispatch } from "./components/MaintenanceDispatch";
import { OperationMaterials } from "./components/Materials";
import {
  NeedMaterialModal,
  type PresetItem
} from "./components/NeedMaterialModal";
import { ParametersListItem } from "./components/Parameter";
import { PartialIdTagsModal } from "./components/PartialIdTagsModal";
import { QualityIssueModal } from "./components/QualityIssueModal";
import { QuantityModal } from "./components/QuantityModal";
import { ReworkModal } from "./components/ReworkModal";
import { useScrapParts } from "./components/ScrapPartsModal";
import { SerialSelectorModal } from "./components/SerialSelectorModal";
import { StartGateBanners } from "./components/StartGateBanners";
import {
  DeleteStepRecordModal,
  RecordModal,
  StepsListItem
} from "./components/Step";
import { TableSkeleton } from "./components/TableSkeleton";
import { UnitStepRecordsModal } from "./components/UnitStepRecordsModal";
import { PartMentions, WorkInstruction } from "./components/WorkInstruction";
import { useFiles } from "./hooks/useFiles";
import { useItemScan } from "./hooks/useItemScan";
import { useOperation } from "./hooks/useOperation";
import { useTravelerScan } from "./hooks/useTravelerScan";
import { useWorkUnit } from "./hooks/useWorkUnit";

const DOCK_COLLAPSED_KEY = "mes:operation-dock-collapsed";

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
  // What the header and dock say about the batch as a whole — never one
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
  const shownSteps = (steps: JobOperationStep[]) =>
    recordIndex === null
      ? steps.map((step) => ({ ...step, jobOperationStepRecord: [] }))
      : steps;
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
  const partialIdTagsModal = useDisclosure();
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
    setEventType,
    setSelectedMaterial,
    setupProductionEvent
  } = useOperation({
    operation: originalOperation,
    events,
    pauseInterval: isModalOpen || workUnit.pickerOpen,
    procedure,
    // In batch mode the realtime subscription follows the batch's events (all
    // members) rather than this operation's own.
    batchId: batch?.id
  });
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
  // feeds the info-bar duration, the work-type toggle, the Times denominators,
  // and controlsHeight so a batch timer reads against the whole batch, not one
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

  // The action panel only exists on some tabs.
  const workTypeLabels = {
    setup: t`Setup`,
    labor: t`Labor`,
    machine: t`Machine`
  } as const;
  // Phones: the caption follows the toggle, the selected type's timer when it
  // runs, else the first running one in the toggle's order.
  const selectedType = eventType.toLowerCase() as keyof typeof workTypeLabels;
  const runningType =
    isPhone && active[selectedType]
      ? selectedType
      : (isPhone
          ? (["setup", "machine", "labor"] as const)
          : (["setup", "labor", "machine"] as const)
        ).find((type) => active[type]);
  // Notes are one job's thread, so a Notes tab left open in the job scope falls
  // back to Details on the batch.
  const tab = scope === "batch" && activeTab === "chat" ? "details" : activeTab;
  // Phones on Details show the context row and meters in the scrolling pane.
  const contextInPane = isPhone && tab === "details";
  const showControls = !["chat", "procedure"].includes(tab);
  // Read after mount (never during render) so SSR and the first client
  // render agree; storage can throw in private/locked-down browsers.
  const [dockCollapsed, setDockCollapsed] = useState(false);
  useEffect(() => {
    try {
      setDockCollapsed(localStorage.getItem(DOCK_COLLAPSED_KEY) === "true");
    } catch {
      // storage unavailable: keep the default (expanded)
    }
  }, []);
  const onDockCollapsedChange = useCallback((collapsed: boolean) => {
    setDockCollapsed(collapsed);
    try {
      localStorage.setItem(DOCK_COLLAPSED_KEY, String(collapsed));
    } catch {
      // storage unavailable: the choice lasts for this page only
    }
  }, []);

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
  // Where a partial ID tag's printer is picked, for Log Completed and the list.
  const tagPrinterPlace: PrinterPlace = {
    locationId,
    workCenterId: operation.workCenterId ?? undefined
  };

  // The process requires an ability this operator lacks and its policy is
  // 'block': no production work here. The routes refuse it too.
  const abilityBlocked = gates.ability?.policy === "Block";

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

  // Part mentions in steps and instructions offer issue, scrap and request
  // once the job's materials arrive; until then they show as plain chips.
  const withPartMentions = (children: ReactNode) => (
    <Suspense fallback={children}>
      <Await resolve={materials}>
        {(resolved) => (
          <PartMentions
            operationId={operation.id}
            materials={resolved.materials}
            onIssue={openIssueModal}
            onScrap={(material) => scrapParts.open(material.id ?? undefined)}
            onRequest={requestMaterial}
            disabled={abilityBlocked || (writesBlocked && !shownUnitId)}
          >
            {children}
          </PartMentions>
        )}
      </Await>
    </Suspense>
  );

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

  // Labelled meters: 1 row of up to 4 on a phone, then as many columns as fit.
  // Phones show them in the Details scroll pane, so only 1 bar stays pinned.
  const meters = (
    <div className="grid gap-y-2 max-md:grid-flow-col max-md:auto-cols-[minmax(0,1fr)] max-md:gap-x-2 md:grid-cols-[repeat(auto-fit,minmax(180px,1fr))] md:gap-x-6">
      {(
        [
          {
            type: "setup",
            label: t`Setup`,
            elapsed: progress.setup,
            planned: displayOperation.setupDuration
          },
          {
            type: "labor",
            label: t`Labor`,
            elapsed: progress.labor,
            planned: displayOperation.laborDuration
          },
          {
            type: "machine",
            label: t`Machine`,
            elapsed: progress.machine,
            planned: displayOperation.machineDuration
          }
        ] as const
      )
        .filter((meter) => meter.planned > 0)
        .map((meter) => {
          // A batch with no planned time anywhere carries a 1ms
          // placeholder plan (so ratios never divide by zero). That is
          // not a plan: show elapsed time alone over an empty track.
          const hasPlan = meter.planned > 1;
          const elapsed = formatDurationMilliseconds(meter.elapsed, {
            style: "short"
          });
          return (
            <BarProgress
              key={meter.type}
              label={meter.label}
              value={
                hasPlan
                  ? `${elapsed} / ${formatDurationMilliseconds(meter.planned, {
                      style: "short"
                    })}`
                  : elapsed
              }
              stackOnPhone
              // A whole percent: the bar's aria-valuenow read "0.9259".
              progress={
                hasPlan ? round((meter.elapsed / meter.planned) * 100, 0) : 0
              }
              activeClassName={
                meter.elapsed > meter.planned ? "bg-red-500" : "bg-emerald-500"
              }
            />
          );
        })}
      <BarProgress
        stackOnPhone
        label={isBatched ? t`Batch quantity` : t`Quantity`}
        value={`${quantityProgress.complete} / ${quantityProgress.target}`}
        segments={[
          {
            value: quantityProgress.complete,
            className: "bg-emerald-500"
          },
          {
            value: quantityProgress.reworked,
            className: "bg-yellow-500"
          },
          {
            value: quantityProgress.scrapped,
            className: "bg-red-500"
          }
        ]}
        max={quantityProgress.target || 1}
        progress={
          (quantityProgress.complete / (quantityProgress.target || 1)) * 100
        }
      />
    </div>
  );

  // The job ⋮ menu: in the context row from md, in the app bar on phones.
  const renderJobMenu = ({
    className,
    size,
    align
  }: {
    className?: string;
    size?: "lg";
    align: "start" | "end";
  }) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          aria-label={t`More options`}
          variant="ghost"
          size={size}
          className={className}
          icon={<LuEllipsisVertical />}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align}>
        {scope === "job" && (
          <DropdownMenuItem asChild>
            <a
              href={path.to.file.jobTraveler(operation.jobMakeMethodId)}
              target="_blank"
              rel="noreferrer"
            >
              <DropdownMenuIcon icon={<LuQrCode />} />
              <Trans>Job Traveler</Trans>
            </a>
          </DropdownMenuItem>
        )}
        {scope === "job" && (
          <DropdownMenuItem asChild>
            <Link
              to={
                // A subassembly's operation opens its own make method,
                // not the job header.
                operation.parentMaterialId
                  ? path.to.jobMakeMethodDetail(
                      operation.jobId,
                      operation.jobMakeMethodId
                    )
                  : path.to.jobDetail(operation.jobId)
              }
            >
              <DropdownMenuIcon icon={<LuCirclePlay />} />
              <Trans>Job Details</Trans>
            </Link>
          </DropdownMenuItem>
        )}
        {scope === "job" &&
          pickingLists.map((list) => (
            <DropdownMenuItem asChild key={list.id}>
              <Link to={path.to.pickingDetail(list.id)}>
                <DropdownMenuIcon icon={<LuListChecks />} />
                <Trans>Pick List</Trans> {list.pickingListId}
              </Link>
            </DropdownMenuItem>
          ))}
        {scope === "batch" && batch && (
          <DropdownMenuItem asChild>
            <a
              href={path.to.batchDetail(batch.id as string)}
              target="_blank"
              rel="noreferrer"
            >
              <DropdownMenuIcon icon={<LuLayers />} />
              <Trans>Batch Details</Trans>
            </a>
          </DropdownMenuItem>
        )}
        {scope === "batch" && batch && (
          <DropdownMenuItem asChild>
            <a
              href={path.to.file.batchList(batch.id as string)}
              target="_blank"
              rel="noreferrer"
            >
              <DropdownMenuIcon icon={<LuPrinter />} />
              <Trans>Print batch list</Trans>
            </a>
          </DropdownMenuItem>
        )}
        {item && (scope === "job" || batchFacts?.items.length === 1) && (
          <DropdownMenuItem asChild>
            <Link to={path.to.itemMaster(item?.id, item.type)}>
              <DropdownMenuIcon
                icon={<MethodItemTypeIcon type={item.type} />}
              />
              <Trans>Item Master</Trans>
            </Link>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  // The job, customer, status and due row. Phones on the Details tab render
  // it inside the scrolling pane, so it scrolls away with the content.
  const renderContextRow = (className: string) => (
    <div
      className={cn(
        "flex shrink-0 flex-wrap lg:flex-nowrap items-center justify-start px-4 lg:pl-6 py-2 min-h-[var(--header-height)] bg-card gap-x-2 gap-y-1 md:gap-x-4 w-full min-w-0",
        className
      )}
    >
      <HStack
        className={cn(
          "min-w-22 shrink-0 justify-between",
          !batch && "max-md:hidden"
        )}
      >
        {batch ? (
          // One control for "which part of the batch am I looking at":
          // the batch, this job, or (via the chevron) another member job.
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
              <span className="font-medium tabular-nums">
                {batch.readableId}
              </span>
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
                  {scope === "job" ? (
                    operation.jobReadableId
                  ) : (
                    <Trans>Jobs</Trans>
                  )}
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
                    const isOpen =
                      scope === "job" && member.id === operation.id;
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
        ) : (
          <Heading size="h4" className="max-md:hidden">
            {operation.jobReadableId}
          </Heading>
        )}

        {renderJobMenu({ className: "max-md:hidden", align: "start" })}
      </HStack>

      <HStack
        spacing={0}
        className="flex w-full lg:w-auto min-w-0 lg:flex-1 justify-start lg:justify-end items-center gap-3 overflow-x-auto lg:overflow-hidden scrollbar-hide scroll-fade-x [&>*]:shrink-0 lg:[&>*:not(.shrink-0)]:shrink max-md:flex-wrap max-md:overflow-visible max-md:gap-y-1 max-md:mask-none max-md:[&>*]:shrink"
      >
        {scope === "batch" && batchFacts
          ? batchFacts.customers.length > 0 && (
              <HStack className="min-w-0 justify-start space-x-2 max-md:order-3">
                <LuSquareUser
                  aria-hidden
                  className="text-muted-foreground shrink-0"
                />
                <span className="text-sm truncate">
                  <span className="sr-only">{t`Customer:`} </span>
                  {batchFacts.customers.length === 1
                    ? batchFacts.customers[0]
                    : t`${batchFacts.customers.length} customers`}
                </span>
              </HStack>
            )
          : job.customer?.name && (
              <HStack className="min-w-0 justify-start space-x-2 max-md:order-3">
                <LuSquareUser
                  aria-hidden
                  className="text-muted-foreground shrink-0"
                />
                <span className="text-sm truncate">
                  <span className="sr-only">{t`Customer:`} </span>
                  {job.customer.name}
                </span>
              </HStack>
            )}
        {operation.description && (
          <HStack className="min-w-0 justify-start space-x-2 max-md:order-4">
            <LuClipboardCheck
              aria-hidden
              className="text-muted-foreground shrink-0"
            />
            <span className="text-sm truncate">{operation.description}</span>
          </HStack>
        )}
        {scope === "batch" && batch ? (
          <HStack className="min-w-0 shrink-0 justify-start space-x-2 max-md:order-1">
            <LuLayers aria-hidden className="text-muted-foreground shrink-0" />
            <span className="text-sm truncate">
              {isCompleting ? t`Completing` : t`Released`}
            </span>
          </HStack>
        ) : (
          operation.operationStatus && (
            <HStack className="min-w-0 shrink-0 justify-start space-x-2 max-md:order-1">
              <span className="inline-flex" aria-hidden="true">
                <OperationStatusIcon
                  status={
                    operation.jobStatus === "Paused"
                      ? "Paused"
                      : operation.operationStatus
                  }
                />
              </span>
              <span className="text-sm truncate">
                {operation.jobStatus === "Paused"
                  ? "Paused"
                  : operation.operationStatus}
              </span>
            </HStack>
          )
        )}
        {scope !== "batch" && methodVersion && (
          <HStack className="min-w-0 shrink-0 justify-start space-x-2 max-md:order-5">
            <LuGitBranch
              aria-hidden
              className="text-muted-foreground shrink-0"
            />
            <span className="text-sm truncate">
              <span className="sr-only">{t`Method version:`} </span>
              {formatMethodVersion(methodVersion)}
            </span>
          </HStack>
        )}
        {/* Batch mode shows the batch's planned total (shared setup +
            summed work); a zero plan renders nothing rather than
            "0 milliseconds". */}
        {typeof displayOperation.duration === "number" &&
          displayOperation.duration > 1 && (
            <HStack className="min-w-0 shrink-0 justify-start space-x-2 max-md:order-5">
              <LuTimer aria-hidden className="text-muted-foreground shrink-0" />
              <span className="text-sm truncate tabular-nums">
                <span className="sr-only">{t`Planned duration:`} </span>
                {formatDurationMilliseconds(displayOperation.duration)}
              </span>
            </HStack>
          )}
        {scope === "batch" && batchFacts ? (
          <HStack className="min-w-0 shrink-0 justify-start space-x-2 max-md:order-2">
            <DeadlineIcon
              deadlineType={
                (batchFacts.deadline ??
                  "Hard Deadline") as typeof operation.jobDeadlineType
              }
              overdue={batchOverdue}
            />
            <span
              className={cn(
                "text-sm truncate",
                batchOverdue ? "text-red-500" : ""
              )}
            >
              {batchFacts.dueDate
                ? t`First due ${formatRelativeTime(
                    convertDateStringToIsoString(batchFacts.dueDate)
                  )}`
                : batchFacts.deadline}
            </span>
          </HStack>
        ) : (
          operation.jobDeadlineType && (
            <HStack className="min-w-0 shrink-0 justify-start space-x-2 max-md:order-2">
              <DeadlineIcon
                deadlineType={operation.jobDeadlineType}
                overdue={isOverdue}
              />

              <span
                className={cn(
                  "text-sm truncate",
                  isOverdue ? "text-red-500" : ""
                )}
              >
                {["ASAP", "No Deadline"].includes(operation.jobDeadlineType)
                  ? operation.jobDeadlineType
                  : operation.jobDueDate
                    ? t`Due ${formatRelativeTime(
                        convertDateStringToIsoString(operation.jobDueDate)
                      )}`
                    : "–"}
              </span>
            </HStack>
          )
        )}
      </HStack>
    </div>
  );

  return (
    <>
      <Tabs
        key={`operation-${operation.id}`}
        value={tab}
        onValueChange={setActiveTab}
        // An application shell, not a page: a grid of named areas where each
        // pane scrolls on its own, so nothing is positioned or sized by hand.
        // Below lg the dock is a bottom action bar; from lg it is a column
        // beside the workspace and status bar. The outlet frame is only
        // min-height bounded (other MES screens page-scroll), so the shell takes
        // the viewport itself, less the frame's md:my-2 inset.
        className="grid h-svh md:h-[calc(100svh-1rem)] min-h-0 w-full min-w-0 bg-card grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_auto_minmax(0,1fr)_auto_auto] [grid-template-areas:'header'_'context'_'sep'_'main'_'status'_'dock'] lg:grid-cols-[minmax(0,1fr)_auto] lg:grid-rows-[auto_auto_auto_minmax(0,1fr)_auto] lg:[grid-template-areas:'header_header'_'context_context'_'sep_sep'_'main_dock'_'status_dock']"
      >
        <div className="[grid-area:header] flex min-w-0 flex-col">
          <MesAppBar
            title={
              scope === "batch" && batch
                ? batch.readableId
                : operation.jobReadableId
            }
            subtitle={origin.label}
            back={{ to: origin.to }}
            actions={renderJobMenu({ size: "lg", align: "end" })}
          />
          {/* Phones get the h1 from MesAppBar; from md the header shows tabs,
              so the page's h1 names the job and operation for assistive tech. */}
          {!isPhone && (
            <h1 className="sr-only">
              {[
                scope === "batch" && batch
                  ? batch.readableId
                  : operation.jobReadableId,
                operation.description
              ]
                .filter(Boolean)
                .join(" · ")}
            </h1>
          )}
          <header className="flex h-[var(--header-height)] shrink-0 items-center gap-2 border-b px-2 max-md:h-auto max-md:py-0">
            <HStack className="w-full justify-between max-md:flex-wrap max-md:gap-y-1">
              <div className="flex items-center gap-0 max-md:hidden">
                <SidebarTrigger />

                <Button
                  asChild
                  variant="ghost"
                  leftIcon={<LuChevronLeft />}
                  className="pl-2"
                >
                  <Link to={origin.to}>{origin.label}</Link>
                </Button>
              </div>
              <div className="flex min-w-0 items-center gap-2 overflow-x-auto scrollbar-hide scroll-fade-x max-md:w-full">
                <TabsList
                  aria-label={t`Operation sections`}
                  className="ml-auto shrink-0 max-md:ml-0 max-md:w-full max-md:border-b-0 max-md:[&>*]:flex-1"
                >
                  <TabsTrigger value="details">
                    <Trans>Details</Trans>
                  </TabsTrigger>
                  <TabsTrigger
                    disabled={!job.modelPath && !operation.itemModelPath}
                    value="model"
                  >
                    <Trans>Model</Trans>
                  </TabsTrigger>
                  <TabsTrigger value="procedure">
                    <Trans>Instructions</Trans>
                  </TabsTrigger>
                  {/* Notes are kept per job operation — on the batch there is no
                    one thread to show, so Notes opens from a job. */}
                  <TabsTrigger value="chat" disabled={scope === "batch"}>
                    <span className="flex items-center gap-1.5">
                      <Trans>Notes</Trans>
                      {notes.messages.length > 0 && (
                        <Count count={notes.messages.length} />
                      )}
                    </span>
                  </TabsTrigger>
                </TabsList>
              </div>
            </HStack>
          </header>
        </div>

        {!contextInPane && (
          <>
            {renderContextRow("[grid-area:context]")}
            <Separator className="[grid-area:sep]" />
          </>
        )}

        {/* The scroll is on the inner div: see `WorkRecordPane`. */}
        <TabsContent
          value="details"
          className="[grid-area:main] mt-0 h-full min-h-0"
        >
          <div className="h-full w-full min-w-0 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent">
            {contextInPane && (
              <>
                {renderContextRow("border-b border-border")}
                <div className="border-b border-border px-4 py-3">{meters}</div>
              </>
            )}
            {isCompleting && (
              <div className="px-4 pt-4 lg:px-6">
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
              className="px-4 pt-4 lg:px-6"
            />
            {shownUnitHolds.length > 0 && (
              <div className="px-4 pt-4 lg:px-6">
                <UnitHoldBanner
                  serialNumber={heldUnit?.readableId}
                  issues={shownUnitHolds}
                />
              </div>
            )}
            {scope === "job" && batch && (
              <div className="px-4 pt-4 lg:px-6">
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
            {scope === "batch" && batch ? (
              <Suspense
                key={`batch-overview-${operationId}`}
                fallback={<TableSkeleton />}
              >
                <Await resolve={materials}>
                  {(resolvedMaterials) => (
                    <>
                      <BatchOverview
                        batch={batch}
                        totals={batchMaterialTotals ?? {}}
                        currentMaterials={resolvedMaterials?.materials ?? []}
                        onIssue={openIssueModal}
                        workInstructions={batchWorkInstructions}
                        onDownloadFile={downloadFile}
                      />
                      {renderIssueModal(resolvedMaterials)}
                    </>
                  )}
                </Await>
              </Suspense>
            ) : (
              <>
                <div className="flex items-start justify-between gap-4 p-4 lg:p-6">
                  <HStack className="min-w-0">
                    {thumbnailPath && (
                      <ItemThumbnail thumbnailPath={thumbnailPath} size="xl" />
                    )}
                    <div className="flex flex-col flex-grow min-w-0">
                      <HStack spacing={2}>
                        <Heading size="h3" className="line-clamp-1">
                          {operation.description}
                        </Heading>
                        {operation.reworkId && (
                          <ReworkBadge correctionName={correctionName} />
                        )}
                      </HStack>
                      <p className="text-muted-foreground line-clamp-1">
                        {operation.itemReadableId}
                      </p>
                    </div>
                  </HStack>
                  <div className="flex flex-col shrink-0 items-end">
                    {/* A stat, not a heading: name it before its value. */}
                    <Heading
                      as="p"
                      size="h2"
                      className="font-sans max-md:text-base max-md:text-muted-foreground"
                    >
                      <span className="sr-only">
                        {operation.itemUnitOfMeasure
                          ? t`Time per ${operation.itemUnitOfMeasure}:`
                          : t`Time per piece:`}{" "}
                      </span>
                      {formatDurationMilliseconds(
                        ((progress.setup ?? 0) +
                          (progress.labor ?? 0) +
                          (progress.machine ?? 0)) /
                          // Batch mode: the timer is shared, so the per-piece rate
                          // is elapsed over ALL members' completed parts — a
                          // quantity-weighted average, matching how completion
                          // slices the shared time (weight = operationQuantity).
                          Math.max(
                            batch
                              ? (batch.operations ?? []).reduce(
                                  (sum, m) => sum + (m.quantityComplete ?? 0),
                                  0
                                )
                              : operation.quantityComplete,
                            1
                          ),
                        {
                          style: "short"
                        }
                      )}
                    </Heading>
                    <p
                      aria-hidden
                      className="text-muted-foreground line-clamp-1"
                    >
                      {operation.itemUnitOfMeasure}
                    </p>
                  </div>
                </div>
                <Separator />
                <div className="flex items-start p-4 lg:p-6">
                  <div className="grid gap-4 grid-cols-2 xl:grid-cols-3 w-full min-w-0 max-md:hidden">
                    <Card>
                      <CardHeader className="flex flex-row items-center gap-2 justify-between">
                        <CardTitle>
                          <Trans>Completed</Trans>
                        </CardTitle>
                        <FaCheck className="h-3 w-3 text-emerald-500" />
                      </CardHeader>

                      <CardContent>
                        <Heading as="p" size="h1" className="font-sans">
                          <Trans>
                            {operation.quantityComplete} of{" "}
                            {operation.targetQuantity}
                          </Trans>
                        </Heading>
                      </CardContent>
                    </Card>
                    <Card>
                      <CardHeader className="flex flex-row items-center gap-2 justify-between">
                        <CardTitle>
                          <Trans>Scrapped</Trans>
                        </CardTitle>
                        <FaTrash className="h-3 w-3 text-muted-foreground" />
                      </CardHeader>
                      <CardContent>
                        <Heading as="p" size="h1" className="font-sans">
                          {operation.quantityScrapped}
                        </Heading>
                      </CardContent>
                    </Card>
                    <Card className="max-md:col-span-2">
                      <CardHeader className="flex flex-row items-center gap-2 justify-between">
                        <CardTitle>
                          <Trans>Due Date</Trans>
                        </CardTitle>
                        <DeadlineIcon
                          deadlineType={operation.jobDeadlineType}
                          overdue={isOverdue}
                        />
                      </CardHeader>
                      <CardContent>
                        <VStack className="justify-start" spacing={0}>
                          <Heading
                            as="p"
                            size="h3"
                            className={cn(
                              "w-full truncate font-sans",
                              isOverdue ? "text-red-500" : ""
                            )}
                          >
                            {["ASAP", "No Deadline"].includes(
                              operation.jobDeadlineType
                            )
                              ? operation.jobDeadlineType
                              : operation.jobDueDate
                                ? t`Due ${formatRelativeTime(
                                    convertDateStringToIsoString(
                                      operation.jobDueDate
                                    )
                                  )}`
                                : "–"}
                          </Heading>
                          <span className="text-muted-foreground text-sm">
                            {operation.jobDueDate ? (
                              <DateTime
                                value={operation.jobDueDate}
                                variant="date"
                              />
                            ) : null}
                          </span>
                          {operation.operationDueDate &&
                            operation.operationDueDate.slice(0, 10) !==
                              operation.jobDueDate?.slice(0, 10) && (
                              <span className="text-muted-foreground text-sm">
                                {t`Operation needed by ${formatDate(
                                  operation.operationDueDate
                                )}`}
                              </span>
                            )}
                          {projectedCompletionDate &&
                            (isBehindTarget ? (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Badge variant="red" className="gap-1">
                                    <LuSquareChartGantt
                                      aria-hidden
                                      className="size-3.5 shrink-0"
                                    />
                                    <span className="sr-only">
                                      {t`Projected completion:`}
                                    </span>
                                    {formatDate(projectedCompletionDate)}
                                    <span className="sr-only">
                                      {", "}
                                      {behindTargetLabel}
                                    </span>
                                  </Badge>
                                </TooltipTrigger>
                                <TooltipContent>
                                  {behindTargetLabel}
                                </TooltipContent>
                              </Tooltip>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
                                <LuSquareChartGantt
                                  aria-hidden
                                  className="size-3.5 shrink-0"
                                />
                                <span className="sr-only">
                                  {t`Projected completion:`}
                                </span>
                                {formatDate(projectedCompletionDate)}
                              </span>
                            ))}
                        </VStack>
                      </CardContent>
                    </Card>
                  </div>
                  <Card className="md:hidden">
                    <CardContent className="max-md:rounded-xl max-md:border-0 max-md:py-1">
                      <CardAttributes className="divide-y divide-border">
                        <CardAttribute>
                          <CardAttributeLabel>
                            <Trans>Completed</Trans>
                          </CardAttributeLabel>
                          <CardAttributeValue className="tabular-nums text-2xl font-semibold">
                            <Trans>
                              {operation.quantityComplete} of{" "}
                              {operation.targetQuantity}
                            </Trans>
                          </CardAttributeValue>
                        </CardAttribute>
                        <CardAttribute>
                          <CardAttributeLabel>
                            <Trans>Scrapped</Trans>
                          </CardAttributeLabel>
                          <CardAttributeValue className="tabular-nums">
                            {operation.quantityScrapped}
                          </CardAttributeValue>
                        </CardAttribute>
                        <CardAttribute>
                          <CardAttributeLabel>
                            <Trans>Due Date</Trans>
                          </CardAttributeLabel>
                          <CardAttributeValue className="flex flex-col items-end gap-1 text-right">
                            <span className="flex flex-wrap items-baseline justify-end gap-x-1 text-sm">
                              {operation.jobDueDate ? (
                                <>
                                  <span className="text-muted-foreground">
                                    <DateTime
                                      value={operation.jobDueDate}
                                      variant="date"
                                    />
                                  </span>
                                  <span
                                    aria-hidden
                                    className="text-muted-foreground"
                                  >
                                    ·
                                  </span>
                                </>
                              ) : null}
                              <span
                                className={cn(
                                  "font-medium",
                                  isOverdue && "text-red-500"
                                )}
                              >
                                {["ASAP", "No Deadline"].includes(
                                  operation.jobDeadlineType
                                )
                                  ? operation.jobDeadlineType
                                  : operation.jobDueDate
                                    ? t`Due ${formatRelativeTime(
                                        convertDateStringToIsoString(
                                          operation.jobDueDate
                                        )
                                      )}`
                                    : "–"}
                              </span>
                            </span>
                            {operation.operationDueDate &&
                              operation.operationDueDate.slice(0, 10) !==
                                operation.jobDueDate?.slice(0, 10) && (
                                <span className="text-muted-foreground text-sm">
                                  {t`Operation needed by ${formatDate(
                                    operation.operationDueDate
                                  )}`}
                                </span>
                              )}
                            {projectedCompletionDate &&
                              (isBehindTarget ? (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Badge variant="red" className="gap-1">
                                      <LuSquareChartGantt className="size-3.5 shrink-0" />
                                      {formatDate(projectedCompletionDate)}
                                    </Badge>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    {behindTargetLabel}
                                  </TooltipContent>
                                </Tooltip>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
                                  <LuSquareChartGantt className="size-3.5 shrink-0" />
                                  {formatDate(projectedCompletionDate)}
                                </span>
                              ))}
                          </CardAttributeValue>
                        </CardAttribute>
                      </CardAttributes>
                    </CardContent>
                  </Card>
                </div>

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
                              <div className="flex flex-col gap-4 p-4 lg:p-6 w-full">
                                <div className="flex flex-col gap-0.5">
                                  <Heading size="h3">
                                    {action.actionTypeName}
                                  </Heading>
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

                <Suspense key={`attributes-${operationId}`}>
                  <Await resolve={procedure}>
                    {(resolvedProcedure) => {
                      const { parameters } = resolvedProcedure;
                      const attributes = shownSteps(
                        resolvedProcedure.attributes
                      );

                      return (
                        <>
                          {attributes.length > 0 && (
                            <>
                              <Separator />
                              <div className="flex flex-col items-start justify-between w-full">
                                <div className="flex flex-col gap-4 p-4 lg:p-6 w-full">
                                  <HStack className="justify-between w-full">
                                    <Heading size="h3">
                                      <Trans>Steps</Trans>
                                    </Heading>
                                    <div className="flex items-center gap-2">
                                      {attributes.length > 0 &&
                                        (() => {
                                          const maxRecords = parentIsSerial
                                            ? trackedEntities.length
                                            : operation.operationQuantity +
                                              operation.quantityScrapped;

                                          const isRecordSetStarted =
                                            recordSetIsStarted(
                                              attributes,
                                              activeStep
                                            );

                                          const canCreateNewRecord =
                                            !parentIsSerial &&
                                            isRecordSetStarted;

                                          const canNavigateNext =
                                            isRecordSetStarted &&
                                            activeStep <
                                              operation.operationQuantity +
                                                operation.quantityScrapped -
                                                1;

                                          const showNavigation =
                                            hasMultipleRecords ||
                                            attributes.some(
                                              (att) =>
                                                att.jobOperationStepRecord
                                                  .length > 1
                                            );

                                          return (
                                            <div className="flex flex-col items-end justify-center gap-2">
                                              <div className="flex items-center gap-1">
                                                {showNavigation &&
                                                  !parentIsSerial && (
                                                    <>
                                                      <IconButton
                                                        aria-label="Previous record set"
                                                        variant="secondary"
                                                        icon={<LuChevronLeft />}
                                                        onClick={() => {
                                                          setActiveStep(
                                                            activeStep - 1
                                                          );
                                                        }}
                                                        isDisabled={
                                                          activeStep === 0
                                                        }
                                                      />
                                                      <span className="text-sm font-medium px-2 min-w-[60px] text-center">
                                                        <Trans>
                                                          Record{" "}
                                                          {activeStep + 1}
                                                        </Trans>
                                                      </span>
                                                      <IconButton
                                                        aria-label="Next record set"
                                                        variant="secondary"
                                                        icon={
                                                          <LuChevronRight />
                                                        }
                                                        onClick={() => {
                                                          setActiveStep(
                                                            activeStep + 1
                                                          );
                                                        }}
                                                        isDisabled={
                                                          !canNavigateNext
                                                        }
                                                      />
                                                    </>
                                                  )}
                                                {canCreateNewRecord &&
                                                  !showNavigation && (
                                                    <Button
                                                      aria-label="Add new record set"
                                                      variant="secondary"
                                                      leftIcon={
                                                        <LuCirclePlus />
                                                      }
                                                      onClick={() => {
                                                        const nextIndex =
                                                          activeStep + 1;
                                                        if (
                                                          nextIndex >=
                                                          maxRecords
                                                        ) {
                                                          toast.warning(
                                                            t`Maximum number of records reached`
                                                          );
                                                          return;
                                                        }
                                                        setHasMultipleRecords(
                                                          true
                                                        );
                                                        setActiveStep(
                                                          nextIndex
                                                        );
                                                      }}
                                                      isDisabled={
                                                        activeStep + 1 >=
                                                        maxRecords
                                                      }
                                                    >
                                                      <Trans>New Record</Trans>
                                                    </Button>
                                                  )}
                                                {parentIsSerial && (
                                                  <Heading
                                                    size="h2"
                                                    className="font-sans"
                                                  >
                                                    {recordIndex === null ? (
                                                      <Trans>
                                                        No unit selected
                                                      </Trans>
                                                    ) : (
                                                      <Trans>
                                                        {unitPosition + 1} of{" "}
                                                        {Math.max(
                                                          units.length,
                                                          operation.operationQuantity ??
                                                            0
                                                        )}
                                                      </Trans>
                                                    )}
                                                  </Heading>
                                                )}
                                              </div>

                                              <BarProgress
                                                className="w-40"
                                                label={t`Steps`}
                                                progress={
                                                  (attributes.filter((a) =>
                                                    a.jobOperationStepRecord.some(
                                                      (r) =>
                                                        r.index === activeStep
                                                    )
                                                  ).length /
                                                    attributes.length) *
                                                  100
                                                }
                                              />
                                              <span className="text-xs text-muted-foreground">
                                                <Trans>
                                                  {
                                                    attributes.filter((a) =>
                                                      a.jobOperationStepRecord.some(
                                                        (r) =>
                                                          r.index === activeStep
                                                      )
                                                    ).length
                                                  }{" "}
                                                  of {attributes.length}{" "}
                                                  complete
                                                </Trans>
                                              </span>
                                            </div>
                                          );
                                        })()}
                                    </div>
                                  </HStack>
                                  {withPartMentions(
                                    <div className="border rounded-lg">
                                      {attributes
                                        .sort(
                                          (a, b) =>
                                            (a.sortOrder ?? 0) -
                                            (b.sortOrder ?? 0)
                                        )
                                        .map((step, index) => (
                                          <StepsListItem
                                            key={`step-${step.id}`}
                                            stepNumber={index + 1}
                                            activeStep={activeStep}
                                            unitId={stepUnitId}
                                            step={step}
                                            onRecord={onRecordStepRecord}
                                            onDelete={onDeleteStepRecord}
                                            operationId={operationId}
                                            disabled={
                                              abilityBlocked || writesBlocked
                                            }
                                            className={
                                              index === attributes.length - 1
                                                ? "border-none"
                                                : ""
                                            }
                                          />
                                        ))}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </>
                          )}
                          {parameters.length > 0 && (
                            <>
                              <Separator />
                              <div className="flex flex-col items-start justify-between w-full">
                                <div className="flex flex-col gap-4 p-4 lg:p-6 w-full">
                                  <HStack className="justify-between w-full">
                                    <Heading size="h3">
                                      <Trans>Process Parameters</Trans>
                                    </Heading>
                                  </HStack>
                                  <div className="border rounded-lg">
                                    {parameters
                                      .sort((a, b) =>
                                        (a.key ?? "").localeCompare(b.key ?? "")
                                      )
                                      .map((p, index) => (
                                        <ParametersListItem
                                          key={`parameter-${p.id}`}
                                          parameter={p}
                                          operationId={operationId}
                                          className={
                                            index === parameters.length - 1
                                              ? "border-none"
                                              : ""
                                          }
                                        />
                                      ))}
                                  </div>
                                </div>
                              </div>
                            </>
                          )}
                        </>
                      );
                    }}
                  </Await>
                </Suspense>

                <Separator />
                <div className="flex flex-col items-start justify-between w-full">
                  <div className="flex flex-col gap-4 p-4 lg:p-6 w-full">
                    <HStack className="justify-between w-full">
                      <Heading size="h3">
                        <Trans>Materials</Trans>
                      </Heading>
                      <Button
                        aria-label={t`Issue Material`}
                        leftIcon={<LuGitBranchPlus />}
                        variant="secondary"
                        size="lg"
                        // A finished unit looked back at opens it for Unconsume.
                        isDisabled={
                          abilityBlocked || (writesBlocked && !shownUnitId)
                        }
                        onClick={() => openIssueModal(null)}
                      >
                        <Trans>Issue Material</Trans>
                      </Button>
                    </HStack>
                    <Suspense
                      key={`materials-${operationId}`}
                      fallback={<TableSkeleton />}
                    >
                      <Await resolve={materials}>
                        {(resolvedMaterials) => (
                          <>
                            <OperationMaterials
                              materials={resolvedMaterials?.materials ?? []}
                              operationId={operation.id}
                              parentIsSerial={parentIsSerial ?? false}
                              batchMaterialTotals={
                                isBatched ? batchMaterialTotals : undefined
                              }
                              onIssue={openIssueModal}
                              onScrap={(material) =>
                                scrapParts.open(material.id ?? undefined)
                              }
                              // A finished unit looked back at still opens
                              // the Issue dialog, for Unconsume only.
                              disabled={
                                abilityBlocked ||
                                (writesBlocked && !shownUnitId)
                              }
                            />
                            {renderIssueModal(resolvedMaterials)}
                          </>
                        )}
                      </Await>
                    </Suspense>
                  </div>
                </div>

                <Separator />
                <div className="flex flex-col items-start justify-between w-full">
                  <div className="flex flex-col gap-4 p-4 lg:p-6 w-full">
                    <Heading size="h3">
                      <Trans>Files</Trans>
                    </Heading>
                    <p className="text-muted-foreground text-sm -mt-2">
                      <Trans>
                        Files related to the job and the opportunity line.
                      </Trans>
                    </p>
                    <Suspense
                      key={`files-${operationId}`}
                      fallback={<TableSkeleton />}
                    >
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
                                                  (modelUpload.modelSize ?? 0) /
                                                    1024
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
                                                  shortcut={
                                                    MENU_ITEM_SHORTCUTS.download
                                                  }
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
                                      const canPreview = [
                                        "PDF",
                                        "Image"
                                      ].includes(type);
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
                                                    pathToFile={getFilePath(
                                                      file
                                                    )}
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
                                                (file.metadata?.size ?? 0) /
                                                  1024
                                              )
                                            )}
                                          </Td>
                                          <Td>
                                            <div className="flex justify-end w-full">
                                              <DropdownMenu>
                                                <DropdownMenuTrigger asChild>
                                                  <IconButton
                                                    aria-label="More"
                                                    icon={
                                                      <LuEllipsisVertical />
                                                    }
                                                    variant="secondary"
                                                  />
                                                </DropdownMenuTrigger>
                                                <DropdownMenuContent align="end">
                                                  <DropdownMenuItem
                                                    shortcut={
                                                      MENU_ITEM_SHORTCUTS.download
                                                    }
                                                    onClick={() =>
                                                      downloadFile(file)
                                                    }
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
                  </div>
                </div>

                {parentIsSerial && (
                  <>
                    <Separator />
                    <div className="flex flex-col items-start justify-between w-full">
                      <div className="flex flex-col gap-4 p-4 lg:p-6 w-full">
                        <HStack className="justify-between w-full">
                          <Heading size="h3">
                            <Trans>Serial Numbers</Trans>
                          </Heading>
                          {trackedEntities?.length > 0 && (
                            <HStack>
                              <PrintButton
                                sourceDocument="Operation"
                                sourceDocumentId={operationId!}
                                locationId={locationId}
                                context="workCenter"
                                workCenterId={
                                  operation.workCenterId ?? undefined
                                }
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
                          )}
                        </HStack>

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
                                        <Copy
                                          text={entity.readableId || entity.id}
                                        />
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
                                          onClick={() =>
                                            showStepRecords(entity)
                                          }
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
                                            pdf: path.to.file
                                              .trackedEntityLabelPdf,
                                            zpl: path.to.file
                                              .trackedEntityLabelZpl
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
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </TabsContent>
        <TabsContent
          value="model"
          className="[grid-area:main] mt-0 h-full min-h-0"
        >
          <div className="relative h-full w-full min-w-0 p-0">
            {modelPath ? (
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
            ) : (
              <div className="flex h-full w-full items-center justify-center">
                <p className="text-sm text-muted-foreground">
                  No 3D model attached
                </p>
              </div>
            )}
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
          </div>
        </TabsContent>
        <TabsContent
          value="procedure"
          className="[grid-area:main] mt-0 flex h-full min-h-0"
        >
          {scope === "batch" && batch ? (
            <div className="h-full w-full overflow-y-auto scroll-fade scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent">
              <BatchOverview
                view="instructions"
                batch={batch}
                totals={batchMaterialTotals ?? {}}
                currentMaterials={[]}
                onIssue={() => {}}
                workInstructions={batchWorkInstructions}
                onDownloadFile={downloadFile}
              />
            </div>
          ) : (
            <div className="flex h-full w-full">
              <Suspense key={`procedure-${operationId}`}>
                <Await resolve={procedure}>
                  {(resolvedProcedure) => {
                    const { parameters } = resolvedProcedure;
                    const attributes = shownSteps(resolvedProcedure.attributes);
                    if (attributes.length === 0 && parameters.length === 0)
                      return null;

                    return (
                      <ScrollArea className="hidden lg:block w-1/3 border-r shrink-0 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent">
                        <Tabs
                          defaultValue="attributes"
                          className="w-full flex-1 h-full flex flex-col"
                        >
                          <div className="w-full py-2 px-4 sticky top-0 z-10">
                            <TabsList className="w-full grid grid-cols-2">
                              <TabsTrigger value="attributes">
                                <Trans>Steps</Trans>
                              </TabsTrigger>
                              <TabsTrigger value="parameters">
                                <Trans>Parameters</Trans>
                              </TabsTrigger>
                            </TabsList>
                          </div>
                          <TabsContent
                            value="attributes"
                            className="w-full flex-1 flex flex-col overflow-y-auto data-[state=inactive]:hidden"
                          >
                            <VStack
                              className="w-full flex-1 overflow-y-auto scroll-fade scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
                              spacing={0}
                            >
                              {attributes.length > 0 &&
                                (() => {
                                  const maxRecords = parentIsSerial
                                    ? trackedEntities.length
                                    : operation.operationQuantity +
                                      operation.quantityScrapped;

                                  const isRecordSetStarted = recordSetIsStarted(
                                    attributes,
                                    activeStep
                                  );

                                  const canCreateNewRecord =
                                    !parentIsSerial && isRecordSetStarted;

                                  const canNavigateNext =
                                    isRecordSetStarted &&
                                    activeStep <
                                      operation.operationQuantity +
                                        operation.quantityScrapped -
                                        1;

                                  const showNavigation =
                                    hasMultipleRecords ||
                                    attributes.some(
                                      (att) =>
                                        att.jobOperationStepRecord.length > 1
                                    );

                                  return (
                                    <div className="flex flex-wrap items-end justify-between gap-1 w-full px-4 pb-2 border-b">
                                      <div className="flex items-center gap-1">
                                        {showNavigation && !parentIsSerial && (
                                          <>
                                            <IconButton
                                              aria-label="Previous record set"
                                              variant="secondary"
                                              icon={<LuChevronLeft />}
                                              onClick={() => {
                                                setActiveStep(activeStep - 1);
                                              }}
                                              isDisabled={activeStep === 0}
                                            />
                                            <span className="text-sm font-medium px-2 min-w-[60px] text-center">
                                              <Trans>
                                                Record {activeStep + 1}
                                              </Trans>
                                            </span>
                                            <IconButton
                                              aria-label="Next record set"
                                              variant="secondary"
                                              icon={<LuChevronRight />}
                                              onClick={() => {
                                                setActiveStep(activeStep + 1);
                                              }}
                                              isDisabled={!canNavigateNext}
                                            />
                                          </>
                                        )}
                                        {canCreateNewRecord &&
                                          !showNavigation && (
                                            <Button
                                              aria-label="Add new record set"
                                              variant="secondary"
                                              leftIcon={<LuCirclePlus />}
                                              onClick={() => {
                                                const nextIndex =
                                                  activeStep + 1;
                                                if (nextIndex >= maxRecords) {
                                                  toast.warning(
                                                    t`Maximum number of records reached`
                                                  );
                                                  return;
                                                }
                                                setHasMultipleRecords(true);
                                                setActiveStep(nextIndex);
                                              }}
                                              isDisabled={
                                                activeStep + 1 >= maxRecords
                                              }
                                            >
                                              <Trans>New Record</Trans>
                                            </Button>
                                          )}
                                        {parentIsSerial && (
                                          <Heading
                                            size="h2"
                                            className="font-sans"
                                          >
                                            {recordIndex === null ? (
                                              <Trans>No unit selected</Trans>
                                            ) : (
                                              <Trans>
                                                {unitPosition + 1} of{" "}
                                                {operation.operationQuantity}
                                              </Trans>
                                            )}
                                          </Heading>
                                        )}
                                      </div>

                                      <div className="ml-auto flex min-w-0 max-w-full flex-col justify-center items-end gap-1">
                                        <BarProgress
                                          className="w-40 max-w-full"
                                          label={t`Steps`}
                                          progress={
                                            (attributes.filter((a) =>
                                              a.jobOperationStepRecord.some(
                                                (r) => r.index === activeStep
                                              )
                                            ).length /
                                              attributes.length) *
                                            100
                                          }
                                        />
                                        <span className="text-xs text-muted-foreground">
                                          <Trans>
                                            {
                                              attributes.filter((a) =>
                                                a.jobOperationStepRecord.some(
                                                  (r) => r.index === activeStep
                                                )
                                              ).length
                                            }{" "}
                                            of {attributes.length} completed
                                          </Trans>
                                        </span>
                                      </div>
                                    </div>
                                  );
                                })()}
                              {attributes.length > 0 && (
                                <>
                                  <div className="flex flex-col items-start justify-between w-full">
                                    <div className="flex flex-col w-full">
                                      {withPartMentions(
                                        <div>
                                          {attributes
                                            .sort(
                                              (a, b) =>
                                                (a.sortOrder ?? 0) -
                                                (b.sortOrder ?? 0)
                                            )
                                            .map((step, index) => (
                                              <StepsListItem
                                                key={`step-${step.id}`}
                                                stepNumber={index + 1}
                                                activeStep={activeStep}
                                                unitId={stepUnitId}
                                                step={step}
                                                compact={true}
                                                onRecord={onRecordStepRecord}
                                                onDelete={onDeleteStepRecord}
                                                operationId={operationId}
                                                disabled={
                                                  abilityBlocked ||
                                                  writesBlocked
                                                }
                                                className={
                                                  index ===
                                                  attributes.length - 1
                                                    ? "border-none"
                                                    : ""
                                                }
                                              />
                                            ))}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </>
                              )}
                            </VStack>
                          </TabsContent>
                          <TabsContent
                            value="parameters"
                            className="w-full flex-1 flex flex-col overflow-y-auto data-[state=inactive]:hidden"
                          >
                            <VStack
                              className="w-full flex-1 overflow-y-auto scroll-fade scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
                              spacing={0}
                            >
                              {parameters.length > 0 && (
                                <>
                                  <Separator />
                                  <div className="flex flex-col items-start justify-between w-full">
                                    <div className="flex flex-col gap-4 w-full">
                                      <div>
                                        {parameters
                                          .sort((a, b) =>
                                            (a.key ?? "").localeCompare(
                                              b.key ?? ""
                                            )
                                          )
                                          .map((p, index) => (
                                            <ParametersListItem
                                              key={`parameter-${p.id}`}
                                              parameter={p}
                                              operationId={operationId}
                                              className={
                                                index === parameters.length - 1
                                                  ? "border-none"
                                                  : ""
                                              }
                                            />
                                          ))}
                                      </div>
                                    </div>
                                  </div>
                                </>
                              )}
                            </VStack>
                          </TabsContent>
                        </Tabs>
                      </ScrollArea>
                    );
                  }}
                </Await>
              </Suspense>

              <ScrollArea className="flex-1 p-4 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent">
                {withPartMentions(
                  <WorkInstruction
                    className="prose max-w-none dark:prose-invert [&_img]:max-h-[65vh] [&_img]:w-full [&_img]:object-contain"
                    content={operation.workInstruction as JSONContent | null}
                  />
                )}
              </ScrollArea>
              {/* The Issue dialog lives with the materials table, which
                  this tab does not show. */}
              <Suspense fallback={null}>
                <Await resolve={materials}>{renderIssueModal}</Await>
              </Suspense>
            </div>
          )}
        </TabsContent>
        <TabsContent
          value="chat"
          className="[grid-area:main] mt-0 h-full min-h-0"
        >
          <OperationChat operation={operation} notes={notes} />
        </TabsContent>
        {showControls && (
          <Controls
            className="[grid-area:dock]"
            collapsed={dockCollapsed}
            onCollapsedChange={onDockCollapsedChange}
          >
            {/* Phones: the work-type picker on its own row, then the big
                button with what is running beside it, then Log and More. */}
            <div className="flex w-full min-w-0 items-center gap-2 lg:flex-col lg:py-2 max-md:flex-wrap max-md:gap-y-2">
              <dl className="hidden w-full gap-3 rounded-lg border bg-card p-3 lg:grid lg:group-data-[collapsed=true]/dock:hidden">
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    <Trans>Work Center</Trans>
                  </dt>
                  <dd>
                    {workCenter && (
                      <span className="text-sm break-words font-medium">
                        {workCenter.name}
                      </span>
                    )}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    <Trans>Item</Trans>
                  </dt>
                  <dd className="text-sm break-words font-medium">
                    {scope === "batch" && batchFacts
                      ? batchFacts.items.length === 1
                        ? batchFacts.items[0]
                        : t`${batchFacts.items.length} items`
                      : operation.itemReadableId}
                  </dd>
                </div>
              </dl>

              <WorkTypeToggle
                active={active}
                operation={displayOperation}
                value={eventType}
                onChange={setEventType}
                className="min-w-0 flex-1 lg:flex-none max-md:basis-full"
              />

              {/* From md the wrapper is invisible to layout. */}
              <div className="flex flex-col items-center gap-0.5 md:contents max-md:min-w-0 max-md:flex-1 max-md:flex-row max-md:gap-3">
                <StartStopButton
                  eventType={eventType as (typeof productionEventType)[number]}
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
                  startDisabled={startBlocked(gates, eventType as WorkType)}
                  requirePauseReason={gates.requirePauseReason}
                />
                {/* What is running, for assistive tech at every width: the
                    caption below is hidden on tablets and in the collapsed
                    dock, and the button already says what it will do. */}
                {runningType && (
                  <span role="timer" className="sr-only">
                    {t`${workTypeLabels[runningType]} running: ${formatDurationMilliseconds(
                      progress[runningType],
                      { style: "short" }
                    )}`}
                  </span>
                )}
                {/* What the big button will do, or what is running — the dock
                    only; the rail and the phone bar stay icon-sized. */}
                <div
                  aria-hidden
                  className={cn(
                    "flex flex-col items-center gap-0.5 text-center md:max-lg:hidden lg:group-data-[collapsed=true]/dock:hidden",
                    // Phones: the caption beside the button, the type over the time.
                    "max-md:min-w-0 max-md:items-start max-md:gap-0 max-md:text-left max-md:whitespace-nowrap"
                  )}
                >
                  {runningType ? (
                    <>
                      <span className="flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 max-md:leading-tight">
                        <span className="size-2 animate-pulse rounded-full bg-emerald-500" />
                        <span>{workTypeLabels[runningType]}</span>
                      </span>
                      <span className="font-mono text-lg tabular-nums max-md:text-base max-md:font-semibold max-md:leading-tight">
                        {formatDurationMilliseconds(progress[runningType], {
                          style: "short"
                        })}
                      </span>
                    </>
                  ) : (
                    <span className="text-sm text-muted-foreground">
                      {t`Start ${workTypeLabels[
                        eventType.toLowerCase() as keyof typeof workTypeLabels
                      ].toLowerCase()}`}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex flex-row lg:hidden lg:group-data-[collapsed=true]/dock:flex lg:flex-col items-center gap-2 justify-center">
                {canPickUnit && (
                  <div className="flex flex-col items-center gap-0.5">
                    <IconButtonWithTooltip
                      icon={
                        <LuBarcode className="text-accent-foreground group-hover:text-accent-foreground/80" />
                      }
                      tooltip={t`Select a unit`}
                      onClick={workUnit.askForUnit}
                    />
                  </div>
                )}
                <div className="flex flex-col items-center gap-0.5">
                  <IconButtonWithTooltip
                    disabled={
                      abilityBlocked || (isSerialOperation && !heldUnitOpen)
                    }
                    icon={
                      isBatched ? (
                        <LuPackageCheck className="text-accent-foreground group-hover:text-accent-foreground/80" />
                      ) : (
                        <FaPlus className="text-accent-foreground group-hover:text-accent-foreground/80" />
                      )
                    }
                    tooltip={isBatched ? t`Complete Batch` : t`Log Completed`}
                    onClick={
                      isBatched
                        ? batchCompleteModal.onOpen
                        : completeModal.onOpen
                    }
                  />
                </div>
                <div className="flex flex-col items-center gap-0.5">
                  <IconButtonWithTooltip
                    icon={
                      <LuEllipsisVertical className="text-accent-foreground group-hover:text-accent-foreground/80" />
                    }
                    tooltip={t`More Actions`}
                    onClick={(e) => {
                      actionsSheetOpenerRef.current = e.currentTarget;
                      actionsSheet.onOpen();
                    }}
                  />
                </div>
              </div>
              <div className="hidden w-full flex-col gap-2 lg:flex lg:group-data-[collapsed=true]/dock:hidden">
                {canPickUnit && (
                  <Button
                    size="lg"
                    variant="primary"
                    className="w-full"
                    leftIcon={<LuBarcode />}
                    onClick={workUnit.askForUnit}
                  >
                    <Trans>Select a unit</Trans>
                  </Button>
                )}
                <Button
                  size="lg"
                  variant="secondary"
                  className="w-full"
                  leftIcon={isBatched ? <LuPackageCheck /> : <FaPlus />}
                  data-testid={getTestId("action", "operation.logCompleted")}
                  isDisabled={
                    abilityBlocked || (isSerialOperation && !heldUnitOpen)
                  }
                  onClick={
                    isBatched ? batchCompleteModal.onOpen : completeModal.onOpen
                  }
                >
                  {isBatched ? (
                    <Trans>Complete batch</Trans>
                  ) : (
                    <Trans>Log completed</Trans>
                  )}
                </Button>
                <Button
                  size="lg"
                  variant="ghost"
                  className="w-full"
                  leftIcon={<LuEllipsisVertical />}
                  onClick={(e) => {
                    actionsSheetOpenerRef.current = e.currentTarget;
                    actionsSheet.onOpen();
                  }}
                >
                  <Trans>More actions</Trans>
                </Button>
              </div>
            </div>
          </Controls>
        )}
        {!["chat"].includes(activeTab) && !contextInPane && (
          <Times className="[grid-area:status]">{meters}</Times>
        )}
      </Tabs>
      <BottomSheet
        open={actionsSheet.isOpen}
        onOpenChange={(open) => {
          if (!open) actionsSheet.onClose();
        }}
      >
        <BottomSheetContent className="max-w-md mx-auto">
          <BottomSheetHeader className="md:sr-only">
            <BottomSheetTitle>
              <Trans>More actions</Trans>
            </BottomSheetTitle>
          </BottomSheetHeader>
          <BottomSheetBody>
            <div className="flex flex-col gap-2 pb-2">
              {isBatched && (
                <button
                  type="button"
                  disabled={abilityBlocked}
                  className="flex items-center gap-3 rounded-lg bg-accent px-4 py-4 text-accent-foreground ring-1 ring-black/5 active:scale-[0.98] transition-transform disabled:pointer-events-none disabled:opacity-50"
                  onClick={() => {
                    actionsSheet.onClose();
                    batchCompleteModal.onOpen();
                  }}
                >
                  <LuLayers className="size-4 shrink-0 stroke-muted-foreground" />
                  <span className="text-base/6 font-medium">
                    <Trans>Complete Batch</Trans>
                  </span>
                </button>
              )}
              {/* Scrap / Rework / Finish are per-operation writes. In batch mode
                  the batch completion records production + scrap per member, so
                  these are hidden to avoid double-counting a member. */}
              {!isBatched && (
                <>
                  <button
                    type="button"
                    disabled={abilityBlocked || writesBlocked}
                    className="flex items-center gap-3 rounded-lg bg-accent px-4 py-4 text-accent-foreground ring-1 ring-black/5 active:scale-[0.98] transition-transform disabled:pointer-events-none disabled:opacity-50"
                    onClick={() => {
                      actionsSheet.onClose();
                      scrapModal.onOpen();
                    }}
                  >
                    <FaTrash className="size-4 shrink-0 fill-muted-foreground" />
                    <span className="text-base/6 font-medium">
                      <Trans>Scrap</Trans>
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={abilityBlocked || writesBlocked}
                    className="flex items-center gap-3 rounded-lg bg-accent px-4 py-4 text-accent-foreground ring-1 ring-black/5 active:scale-[0.98] transition-transform disabled:pointer-events-none disabled:opacity-50"
                    onClick={() => {
                      actionsSheet.onClose();
                      reworkModal.onOpen();
                    }}
                  >
                    <LuGitPullRequest className="size-4 shrink-0 stroke-muted-foreground" />
                    <span className="text-base/6 font-medium">
                      <Trans>Rework</Trans>
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={abilityBlocked}
                    className="flex items-center gap-3 rounded-lg bg-accent px-4 py-4 text-accent-foreground ring-1 ring-black/5 active:scale-[0.98] transition-transform disabled:pointer-events-none disabled:opacity-50"
                    onClick={() => {
                      actionsSheet.onClose();
                      finishModal.onOpen();
                    }}
                  >
                    <LuCheck className="size-4 shrink-0 stroke-muted-foreground" />
                    <span className="text-base/6 font-medium">
                      <Trans>Mark as Done</Trans>
                    </span>
                  </button>
                </>
              )}
              {isSerialOperation && heldUnit ? (
                <button
                  type="button"
                  className="flex items-center gap-3 rounded-lg bg-accent px-4 py-4 text-accent-foreground ring-1 ring-black/5 active:scale-[0.98] transition-transform"
                  onClick={() => {
                    actionsSheet.onClose();
                    showStepRecords(heldUnit);
                  }}
                >
                  <LuHistory className="size-4 shrink-0 stroke-muted-foreground" />
                  <span className="text-base/6 font-medium">
                    <Trans>Step Records</Trans>
                  </span>
                </button>
              ) : null}
              {workCenter && !gates.maintenance ? (
                <button
                  type="button"
                  className="flex items-center gap-3 rounded-lg bg-accent px-4 py-4 text-accent-foreground ring-1 ring-black/5 active:scale-[0.98] transition-transform"
                  onClick={() => {
                    actionsSheet.onClose();
                    maintenanceModal.onOpen();
                  }}
                >
                  <LuWrench className="size-4 shrink-0 stroke-muted-foreground" />
                  <span className="text-base/6 font-medium">
                    <Trans>Maintenance</Trans>
                  </span>
                </button>
              ) : null}
              <button
                type="button"
                disabled={abilityBlocked}
                className="flex items-center gap-3 rounded-lg bg-accent px-4 py-4 text-accent-foreground ring-1 ring-black/5 active:scale-[0.98] transition-transform disabled:pointer-events-none disabled:opacity-50"
                onClick={() => {
                  actionsSheet.onClose();
                  scrapParts.open();
                }}
              >
                <LuPackageX className="size-4 shrink-0 stroke-muted-foreground" />
                <span className="text-base/6 font-medium">
                  <Trans>Scrap parts</Trans>
                </span>
              </button>
              <button
                type="button"
                className="flex items-center gap-3 rounded-lg bg-accent px-4 py-4 text-accent-foreground ring-1 ring-black/5 active:scale-[0.98] transition-transform"
                onClick={() => {
                  actionsSheet.onClose();
                  qualityIssueModal.onOpen();
                }}
              >
                <LuTriangleAlert className="size-4 shrink-0 stroke-muted-foreground" />
                <span className="text-base/6 font-medium">
                  <Trans>Quality Issue</Trans>
                </span>
              </button>
              <button
                type="button"
                className="flex items-center gap-3 rounded-lg bg-accent px-4 py-4 text-accent-foreground ring-1 ring-black/5 active:scale-[0.98] transition-transform"
                onClick={() => {
                  actionsSheet.onClose();
                  requestMaterial();
                }}
              >
                <LuPackageSearch className="size-4 shrink-0 stroke-muted-foreground" />
                <span className="text-base/6 font-medium">
                  <Trans>Need material</Trans>
                </span>
              </button>
              {/* A serial part prints a label per unit, never partial ID tags. */}
              {parentIsSerial ? null : (
                <button
                  type="button"
                  className="flex items-center gap-3 rounded-lg bg-accent px-4 py-4 text-accent-foreground ring-1 ring-black/5 active:scale-[0.98] transition-transform"
                  onClick={() => {
                    actionsSheet.onClose();
                    partialIdTagsModal.onOpen();
                  }}
                >
                  <LuTags className="size-4 shrink-0 stroke-muted-foreground" />
                  <span className="text-base/6 font-medium">
                    <Trans>Partial ID Tags</Trans>
                  </span>
                </button>
              )}
            </div>
          </BottomSheetBody>
        </BottomSheetContent>
      </BottomSheet>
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
                  partialIdTags={tagPrinterPlace}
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
        returnFocusRef={actionsSheetOpenerRef}
        isOpen={needMaterialModal.isOpen}
        onClose={needMaterialModal.onClose}
      />

      <PartialIdTagsModal
        jobId={job.id!}
        place={tagPrinterPlace}
        // The operator's untagged logs here are tagged under the lot Log
        // Completed would name: the one on the screen.
        tagLater={{
          jobOperationId: operation.id,
          isBatchPart: !!parentIsBatch,
          lotId: (parentIsBatch && trackedEntityId) || null,
          abilityBlocked
        }}
        returnFocusRef={actionsSheetOpenerRef}
        open={partialIdTagsModal.isOpen}
        onClose={partialIdTagsModal.onClose}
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
