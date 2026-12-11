// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import type { Database, Json } from "@carbon/database";
import { getLogger } from "@carbon/logger";
import { PrintButton } from "@carbon/printing/ui";
import {
  BottomSheet,
  BottomSheetBody,
  BottomSheetContent,
  Button,
  Count,
  hasOpenDialog,
  IconButton,
  ImageZoomViewer,
  isBareKeyForAnotherControl,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  SidebarTrigger,
  Status,
  toast,
  useDisclosure,
  useKeyboardWedge,
  useMode,
  useRouteData,
  useShortcutKeys,
  useViewport
} from "@carbon/react";
import type { AssemblyBarItem } from "@carbon/shop-floor";
import {
  assemblyBarItems,
  issuedForUnit,
  measurementInRange
} from "@carbon/shop-floor";
import {
  AssemblyActionSheetButton,
  AssemblyBody,
  AssemblyBottomBar,
  AssemblyContainment,
  AssemblyCount,
  AssemblyCurrentStep,
  AssemblyDetails,
  AssemblyHeader,
  AssemblyHeaderButton,
  AssemblyHeaderLogo,
  AssemblyJobPanel,
  AssemblyMain,
  AssemblyNotice,
  AssemblyParameterRow,
  AssemblyPartInfo,
  AssemblyPartRow,
  AssemblyPhoneContext,
  AssemblyProgress,
  AssemblyReference,
  AssemblyScreen,
  AssemblySection,
  AssemblySidebar,
  type AssemblySlide,
  AssemblyStatus,
  AssemblyStatusRow,
  AssemblyStepActions,
  AssemblyStepDone,
  AssemblyStepPrimary,
  AssemblyStepsBar,
  AssemblyStepsBarUnitPager,
  AssemblyTab,
  AssemblyTabs,
  AssemblyTimerButton,
  AssemblyTimerRows,
  AssemblyToolRow,
  AssemblyUnitNavigator,
  defaultReferenceSelection,
  referenceImage
} from "@carbon/shop-floor/ui";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import type { AssemblyStep, CameraPose, Fastener } from "@carbon/viewer";
import {
  AssemblyPlayer,
  buildSubAssemblyPlan,
  isOrientation,
  isPlanFlagged,
  isPlayableMotion
} from "@carbon/viewer";
import { ModelPreview } from "@carbon/viewer/model-preview";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  LuBarcode,
  LuCheck,
  LuCirclePlus,
  LuEllipsisVertical,
  LuFlag,
  LuGitPullRequest,
  LuListChecks,
  LuPackageSearch,
  LuPackageX,
  LuTrash,
  LuWrench
} from "react-icons/lu";
import { useFetcher, useSearchParams } from "react-router";
import { AbilityWarning } from "#/components/AbilityWarning";
import {
  OperationChat,
  useOperationNotes
} from "#/components/JobOperation/components/Chat";
import { IssueMaterialModal } from "#/components/JobOperation/components/IssueMaterialModal";
import { MaintenanceDispatch } from "#/components/JobOperation/components/MaintenanceDispatch";
import {
  compareMaterialsByLocation,
  MaterialSource,
  ShortStockBadge
} from "#/components/JobOperation/components/Materials";
import { NeedMaterialModal } from "#/components/JobOperation/components/NeedMaterialModal";
import { usePhotoCountLabel } from "#/components/JobOperation/components/PhotoSequence";
import { QualityIssueModal } from "#/components/JobOperation/components/QualityIssueModal";
import { QuantityModal } from "#/components/JobOperation/components/QuantityModal";
import { ReworkModal } from "#/components/JobOperation/components/ReworkModal";
import { useScrapParts } from "#/components/JobOperation/components/ScrapPartsModal";
import { SerialSelectorModal } from "#/components/JobOperation/components/SerialSelectorModal";
import { RecordModal } from "#/components/JobOperation/components/Step";
import { useTravelerScan } from "#/components/JobOperation/hooks/useTravelerScan";
import { useWorkUnit } from "#/components/JobOperation/hooks/useWorkUnit";
import { MaintenanceBlockWarning } from "#/components/MaintenanceBlockWarning";
import { MesAppBar } from "#/components/MesAppBar";
import { useMesBottomBar } from "#/components/MesBottomBar";
import { ReworkBadge } from "#/components/ReworkBadge";
import { UnitHoldBanner } from "#/components/UnitHoldBanner";
import { useRealtime, useUser } from "#/hooks";
import { useAutoStartTimer } from "#/hooks/useAutoStartTimer";
import { useEventTotals, useWorkTypeElapsed } from "#/hooks/useEventTotals";
import type {
  AbilityShortfall,
  MethodVersion
} from "#/services/operations.service";
import { ownsLooseMaterial } from "#/services/step-backflush";
import type {
  JobMaterial,
  JobOperationStep,
  OperationWithDetails,
  ProductionEvent as ProductionEventType
} from "#/services/types";
import { clockedInEvent, ownOpenEvent } from "#/utils/eventTime";
import { parseItemCode } from "#/utils/itemScan";
import {
  isKanbanCompleteScan,
  kanbanCompleteTarget,
  soleUnitId
} from "#/utils/kanban";
import { formatMethodVersion } from "#/utils/methodVersion";
import { ORIGIN_PARAM, readOrigin, useOrigin } from "#/utils/origin";
import { getPrivateUrl, path } from "#/utils/path";
import { holdingIssues, isUnitOnHold, type UnitHolds } from "#/utils/unitHold";
import { deriveUnits } from "#/utils/units";
import {
  operationUnits,
  shownRecordIndex,
  isSerialEntityIncompleteForOperation
} from "#/utils/workUnit";

const log = getLogger("mes", "assembly-view");

type StepRecord = {
  id: string;
  index: number;
  value?: string | null;
  numericValue?: number | null;
  booleanValue?: boolean | null;
  userValue?: string | null;
  createdBy?: string | null;
  jobOperationStepRecordFile?: { path: string }[] | null;
};

type SlideAnnotation = {
  id: string;
  x: number;
  y: number;
  label?: string | null;
  color?: string | null;
  // Smart hotspot: item id of the tool this pin points at (matches a tool's item.id).
  toolId?: string | null;
};

type Slide = {
  id: string;
  // A slide is image XOR model: exactly one of imagePath / modelUploadId is set.
  imagePath: string | null;
  modelUploadId?: string | null;
  caption?: string | null;
  sortOrder?: number | null;
  annotations?: SlideAnnotation[] | null;
};

// The assembler serves an optimised GLB per model (no client-side tessellation).
// Derive its private preview URL from the raw modelPath
// `${co}/models/${id}.ext[.zst]` → `${co}/models/${id}/optimized.glb`. Mirrors
// the helper in JobOperation.tsx — the raw upload alone no longer renders (the
// pipeline compacts it to `.zst` and the WASM tier is build-flag gated off).
function optimizedModelPreviewUrl(rawModelPath: string | null): string | null {
  if (!rawModelPath) return null;
  const slash = rawModelPath.lastIndexOf("/");
  if (slash < 0) return null;
  const dir = rawModelPath.slice(0, slash);
  let base = rawModelPath.slice(slash + 1);
  if (base.toLowerCase().endsWith(".zst")) base = base.slice(0, -4);
  const id = base.replace(/\.[^.]+$/, "");
  if (!id) return null;
  return `/file/preview/private/${dir}/${id}/optimized.glb`;
}

// Render metadata for a 3D model slide (resolved by the loader from modelUpload).
// glbPath is the assembler-converted artifact (fast to load); modelPath is the raw
// upload the viewer parses client-side when no conversion exists (yet).
type SlideModel = {
  id: string;
  name: string | null;
  modelPath: string | null;
  thumbnailPath: string | null;
  glbPath: string | null;
  // The optimiser's output, recorded by model-optimize. Preferred over deriving
  // the path, which is only ever a guess.
  optimizedModelPath?: string | null;
  processingStatus?: string | null;
};

type Step = {
  id: string;
  name?: string | null;
  description?: unknown;
  type?: string | null;
  sortOrder?: number | null;
  unitOfMeasureCode?: string | null;
  minValue?: number | null;
  maxValue?: number | null;
  listValues?: string[] | null;
  // Assembly → BOP sync provenance: the assemblyInstructionStep this step was
  // synced from. Maps the operator's current step to the animated 3D playback.
  assemblyInstructionStepId?: string | null;
  jobOperationStepRecord?: StepRecord[];
  jobOperationStepSlide?: Slide[];
};

// What a step's record holds, as the operator reads it. Null for a step that
// records no value (a Task). An Inspection's photos are its step files.
function recordedStepValue(
  step: Step,
  record: StepRecord,
  photoCountLabel: (count: number) => string
): string | null {
  const photoCount = record.jobOperationStepRecordFile?.length ?? 0;
  if (step.type === "Inspection" && photoCount > 0)
    return photoCountLabel(photoCount);
  if (record.numericValue != null)
    return `${record.numericValue}${step.unitOfMeasureCode ? ` ${step.unitOfMeasureCode}` : ""}`;
  if (record.booleanValue != null) return record.booleanValue ? "Yes" : "No";
  // File steps store a long storage path: show just the file name.
  if (record.value)
    return step.type === "File"
      ? record.value.split("/").pop() || record.value
      : record.value;
  return record.userValue ?? null;
}

// The linked instruction's animated steps + converted artifacts (loader-resolved
// when the operation carries an assemblyInstructionId and the model is converted).
type AssemblyPlayback = {
  glbPath: string;
  graphPath: string;
  steps: {
    id: string;
    title: string | null;
    instructionText: string | null;
    componentNodeIds: string[] | null;
    hiddenComponentNodeIds: string[] | null;
    /** The sub-assembly (header step) this step belongs to */
    parentStepId: string | null;
    /** On a header: the step that fits the finished sub-assembly */
    usedInStepId: string | null;
    isSubAssembly: boolean;
    motion: Json;
    camera: Json | null;
    /** The build's orientation from this step on (unit quaternion) */
    orientation: Json | null;
    fastener: Json | null;
    durationSeconds: number | null;
    warnings: Json | null;
  }[];
};

/** Opens a sub-assembly: the step bar and the player show only its steps. */
const SUB_ASSEMBLY_PARAM = "subAssembly";

// DB row → @carbon/viewer AssemblyStep.
function toViewerStep(step: AssemblyPlayback["steps"][number]): AssemblyStep {
  return {
    id: step.id,
    title: step.title,
    instructionText: step.instructionText,
    componentNodeIds: step.componentNodeIds ?? [],
    hiddenComponentNodeIds: step.hiddenComponentNodeIds ?? [],
    parentStepId: step.parentStepId ?? null,
    usedInStepId: step.usedInStepId ?? null,
    isSubAssembly: step.isSubAssembly,
    motion: isPlayableMotion(step.motion) ? step.motion : { type: "none" },
    camera: (step.camera as CameraPose | null) ?? null,
    orientation: isOrientation(step.orientation) ? step.orientation : null,
    fastener: (step.fastener as Fastener | null) ?? null,
    durationSeconds: step.durationSeconds,
    // A hand-drawn path overrides the planner's flag, as in the ERP editor.
    flagged: isPlanFlagged(step.warnings, step.motion) ? true : undefined
  };
}

type ProductionEvent = {
  id: string;
  type?: string | null;
  startTime: string;
  endTime?: string | null;
  duration?: number | null;
  employeeId?: string | null;
};

type ContainmentAction = {
  id: string;
  actionTypeName: string;
  nonConformanceId: string;
  notes: unknown;
};

type Operation = {
  id: string;
  description?: string | null;
  workCenterId?: string | null;
  operationQuantity?: number | null;
  quantityComplete?: number | null;
  laborDuration?: number | null;
  setupDuration?: number | null;
  machineDuration?: number | null;
  itemDescription?: string | null;
  itemReadableId?: string | null;
  jobReadableId?: string | null;
  operationStatus?: string | null;
  jobStatus?: string | null;
  duration?: number | null;
  jobDeadlineType?: string | null;
  reworkId?: string | null;
  jobMakeMethodId?: string | null;
};

type Props = {
  abilityWarning?: AbilityShortfall | null;
  operationId: string;
  job: { itemReadableIdWithRevision?: string | null } | null;
  operation: Operation | null;
  thumbnailPath: string | null | undefined;
  /** The correction this rework operation belongs to, if any. */
  correctionName?: string | null;
  trackedEntities: {
    id: string;
    readableId?: string | null;
    status?: string | null;
    attributes?: unknown;
    /** False when this rework or correction copy does not work the unit. */
    inOperationScope?: boolean;
  }[];
  /** The units on hold for an open quality issue (`readUnitHolds`). */
  unitHolds?: UnitHolds;
  trackedEntityId: string | null;
  materials: { materials?: any[]; trackedInputs?: any[] } | null;
  procedure: { attributes: Step[]; parameters: any[] };
  tools: {
    quantity: number;
    jobOperationStepIds?: string[];
    item: {
      id: string;
      name: string;
      type: string;
      readableId?: string | null;
    } | null;
  }[];
  ncrs: any[];
  methodVersion?: MethodVersion | null;
  requiresSerialTracking: boolean;
  requiresBatchTracking: boolean;
  isFirstOperation: boolean;
  isFirstOpenOperation?: boolean;
  requireTrackedMaterialsIssued?: boolean;
  openEvent: { id: string; startTime: string } | null;
  events: ProductionEvent[];
  nonConformanceActions: ContainmentAction[];
  expiredEntityPolicy?: "Warn" | "Block" | "BlockWithOverride";
  autoStartOperationTimer?: boolean;
  productionQuantities?: { scrap: number; production: number; rework: number };
  workCenter?: {
    id: string;
    name: string;
    isBlocked: boolean | null;
    blockingDispatchId: string | null;
    blockingDispatchReadableId: string | null;
  } | null;
  kanban?: { id?: string; completedBarcodeOverride?: string | null } | null;
  jobId?: string | null;
  canOverrideComplete?: boolean;
  modelPath?: string | null;
  slideModels?: Record<string, SlideModel> | null;
  assemblyPlayback?: AssemblyPlayback | null;
};

// Real Carbon item types, in display order. Fasteners is NOT a Carbon concept.
const TYPE_ORDER = [
  "Part",
  "Material",
  "Consumable",
  "Fixture",
  "Tool",
  "Service"
];

// The view's `trackedEntities` prop is a hand-written subset of the DB row that widens
// `status`/`attributes`, so bridge to the shared helper's Row-derived shape here rather
// than duplicating the "done for this operation" rule.
function isUnitIncompleteForOperation(
  entity: { attributes?: unknown; status?: string | null },
  operationId: string
): boolean {
  return isSerialEntityIncompleteForOperation(
    entity as unknown as Parameters<
      typeof isSerialEntityIncompleteForOperation
    >[0],
    operationId
  );
}

export function AssemblyView({
  abilityWarning,
  operationId,
  job,
  operation,
  thumbnailPath,
  correctionName,
  trackedEntities,
  unitHolds,
  trackedEntityId,
  materials,
  procedure,
  tools,
  ncrs,
  methodVersion = null,
  requiresSerialTracking,
  requiresBatchTracking,
  isFirstOperation,
  isFirstOpenOperation = false,
  requireTrackedMaterialsIssued = false,
  openEvent,
  events,
  nonConformanceActions,
  expiredEntityPolicy = "Block",
  autoStartOperationTimer = false,
  workCenter,
  kanban,
  jobId,
  canOverrideComplete = false,
  modelPath,
  slideModels,
  assemblyPlayback,
  productionQuantities = { scrap: 0, production: 0, rework: 0 }
}: Props) {
  const bottomBarRef = useMesBottomBar();
  const user = useUser();
  const { carbon } = useCarbon();
  const mode = useMode();
  const [searchParams, setSearchParams] = useSearchParams();
  const { t } = useLingui();
  const photoCountLabel = usePhotoCountLabel();
  const origin = useOrigin();
  const { isPhone } = useViewport();
  // Which main panel is shown: the assembly details, the 3D model, or chat.
  const [tab, setTab] = useState<"details" | "model" | "chat">("details");
  const notes = useOperationNotes(operation?.id);
  useAutoStartTimer(operationId, events.length === 0);

  const issueModal = useDisclosure();
  const qualityModal = useDisclosure();
  const needMaterialModal = useDisclosure();
  const scrapParts = useScrapParts(operationId);
  const completeModal = useDisclosure();
  const scrapModal = useDisclosure();
  const reworkModal = useDisclosure();
  const finishModal = useDisclosure();
  const maintenanceModal = useDisclosure();
  const actionsSheet = useDisclosure();
  const completeAllModal = useDisclosure();
  const completeAllFetcher = useFetcher<{ success?: boolean }>();
  // Silent auto-completion of a single unit once its final step is recorded
  // (multi-quantity assembly builds one at a time — see the effect below).
  const completeUnitFetcher = useFetcher<{
    id?: string;
    completed?: boolean;
  }>();
  // Lazily creates NCR containment inspection steps for this operation (see effect below).
  const inspectionStepsFetcher = useFetcher();
  const imageViewer = useDisclosure();
  // Which reference image fills the main panel: a step photo (index) or the
  // finished-product image ("finished").
  const [selected, setSelected] = useState<number | "finished" | "playback">(
    "finished"
  );
  // Operator toggle for the reference-image annotation pins (always-on vs tap-to-hide).
  const [showPins, setShowPins] = useState(true);
  // Steps-bar filter: which steps the segmented bar shows for the current unit.
  const [stepFilter, setStepFilter] = useState<
    "all" | "completed" | "incomplete"
  >("all");
  // For non-tracked material inline issue
  const [selectedMaterial, setSelectedMaterial] = useState<any | null>(null);

  // Live sync — refresh loader data when this operation's events, step records,
  // job, or tracked entities change (incl. edits from the operation view).
  useRealtime("productionEvent", `jobOperationId=eq.${operationId}`);
  useRealtime("jobOperationStepRecord", `operationId=eq.${operationId}`);
  useRealtime("trackedActivity", `jobOperationId=eq.${operationId}`);
  useRealtime("jobOperation", `id=eq.${operationId}`);

  // Kanban barcode scan → complete the operation (matches the operation view).
  // The wedge takes a scan's Enter in the capture phase, so the Enter/Space
  // shortcut below never sees it. A serial scan completes the unit the
  // operator holds (`useWorkUnit`), never one the server picks: at a later
  // operation that pick need not be the unit in hand.
  const completeFetcher = useFetcher();
  useKeyboardWedge({
    test: (input) => !!kanban && isKanbanCompleteScan(input, kanban),
    callback: () => {
      const target = kanbanCompleteTarget({
        requiresSerialTracking,
        isFirstOperation,
        selectedEntityId: workUnit.unit?.id ?? null,
        selectedIsIncomplete: workUnit.unitIsOpen,
        soleUnitId: soleUnitId(trackedEntities, operation?.operationQuantity)
      });
      if (target.action === "select") return askForUnit();
      const endPath = path.to.endOperation(operationId);
      return completeFetcher.load(
        target.trackedEntityId
          ? `${endPath}?trackedEntityId=${target.trackedEntityId}`
          : endPath
      );
    },
    inTextFields: true,
    active: !!kanban?.id
  });

  // Which work types this operation actually uses (only show/select these).
  const workTypes = (
    [
      (operation?.setupDuration ?? 0) > 0 ? "Setup" : null,
      (operation?.laborDuration ?? 0) > 0 ? "Labor" : null,
      (operation?.machineDuration ?? 0) > 0 ? "Machine" : null
    ] as const
  ).filter(Boolean) as ("Setup" | "Labor" | "Machine")[];
  // Each available work type gets its own header clock button. If the operation
  // has no configured durations, still surface a single Labor clock so time can
  // always be recorded.
  const headerWorkTypes: ("Setup" | "Labor" | "Machine")[] =
    workTypes.length > 0 ? workTypes : ["Labor"];
  // Open (running) event for a work type, derived from events. A freshly-started
  // Labor event may not be in `events` yet (the realtime channel keeps the
  // `openEvent` prop fresher), so fall back to it for Labor.
  const openEventForWorkType = (type: "Setup" | "Labor" | "Machine") =>
    ownOpenEvent(events, type, user.id) ??
    (type === "Labor" ? openEvent : null);

  const isTracked = requiresSerialTracking || requiresBatchTracking;
  // Only serial parents rotate a distinct tracked entity per unit, so only they
  // navigate the unit axis by ?trackedEntityId. A batch parent shares ONE lot across
  // every unit — like an untracked parent it pages by ?unit index and rolls forward
  // on quantityComplete; the lot still binds to every unit (materials + completion).
  const navigatesByEntity = requiresSerialTracking;

  // Source location for material issuing — same source the Operation view uses. FIX-7:
  // the issue modal needs it (and the work center) to resolve a stock source, which most
  // affects Inventory/Non-Inventory components.
  const layoutData = useRouteData<{ location: string }>(
    path.to.authenticatedRoot
  );
  const locationId = layoutData?.location;

  // Lazy creation of Inspection steps for non-conformance (containment) actions —
  // mirrors the operation view (JobOperation): any outstanding NCR with a containment
  // against this item/process is materialized as a recordable Inspection step so the
  // operator signs off on the containment inline. Idempotent — actions that already have
  // a step are skipped; the fetcher POST revalidates the loader, so a second pass no-ops.
  useEffect(() => {
    function createInspectionStepsForNonConformanceActions() {
      // Skip while a prior POST is still in flight: procedure/nonConformanceActions
      // references churn on every realtime revalidation, so without this guard a
      // submit whose insert hasn't yet landed in procedure.attributes would be
      // re-issued against a stale existingActionIds set — duplicating steps. Matches
      // the laborFetcher/completeUnitFetcher idle guards elsewhere in this file.
      if (
        !carbon ||
        !operationId ||
        nonConformanceActions.length === 0 ||
        inspectionStepsFetcher.state !== "idle"
      )
        return;

      try {
        const attributes = procedure.attributes ?? [];
        const existingActionIds = new Set(
          attributes
            .filter(
              (step) =>
                step.type === "Inspection" &&
                (step as { nonConformanceActionId?: string | null })
                  .nonConformanceActionId != null
            )
            .map(
              (step) =>
                (step as { nonConformanceActionId?: string | null })
                  .nonConformanceActionId
            )
        );

        const newSteps: Database["public"]["Tables"]["jobOperationStep"]["Insert"][] =
          [];
        let maxSortOrder = Math.max(
          ...attributes.map((s) => s.sortOrder ?? 0),
          0
        );

        for (const action of nonConformanceActions) {
          const actionId = action.id;
          if (!actionId || existingActionIds.has(actionId)) continue;

          newSteps.push({
            companyId: user.company.id,
            createdBy: user.id,
            operationId,
            name: `${action.actionTypeName} - ${action.nonConformanceId}`,
            type: "Inspection" as const,
            sortOrder: ++maxSortOrder,
            nonConformanceActionId: actionId
          });
        }

        if (newSteps.length > 0) {
          inspectionStepsFetcher.submit(JSON.stringify(newSteps), {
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
    // oxlint-disable-next-line react/exhaustive-deps -- mirrors the operation view
  }, [
    carbon,
    operationId,
    nonConformanceActions,
    procedure,
    user.company.id,
    user.id
  ]);

  // Surface a failed containment-step creation instead of failing silently — otherwise
  // the operator could complete the operation without the required inspection step ever
  // being recorded. The route (steps.inspection.tsx) returns { success, message }; only
  // react on the transition to idle (via the ref) so we toast once, not on every render.
  const prevInspectionStepsStateRef = useRef(inspectionStepsFetcher.state);
  useEffect(() => {
    const settled =
      prevInspectionStepsStateRef.current !== "idle" &&
      inspectionStepsFetcher.state === "idle";
    prevInspectionStepsStateRef.current = inspectionStepsFetcher.state;
    if (!settled) return;
    const result = inspectionStepsFetcher.data as
      | { success?: boolean; message?: string }
      | undefined;
    if (result && result.success === false) {
      log.error(
        "Failed to create inspection steps for non-conformance actions",
        { reason: result.message }
      );
      toast.error(result.message ?? "Failed to create containment steps");
    }
  }, [inspectionStepsFetcher.state, inspectionStepsFetcher.data]);

  // Build steps, sorted by sortOrder. NCR containment actions are materialized as
  // Inspection steps (see the effect above) and appear inline like any other step —
  // parity with the operation view. The disposition notes for each are also surfaced
  // in the Containment accordion in the left panel.
  const steps = (procedure.attributes ?? []).toSorted(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
  );
  const parameters = procedure.parameters ?? [];

  // Current step, computed early so materials/tools can be filtered to it. Mirrors the
  // clamp reused below for slides and step records.
  const currentStep = Math.max(
    0,
    Math.min(
      Number.parseInt(searchParams.get("step") ?? "0", 10) || 0,
      Math.max(0, steps.length - 1)
    )
  );
  const step = steps[currentStep] ?? null;

  // Part ↔ step (many-to-many): a part is shown ONLY on the step(s) it's assigned to. Parts
  // with NO step link are unassigned ("General") and show on the FIRST step only — loose
  // untracked parts are backflushed when the unit's first step is recorded, so that's
  // where the operator sees and handles them; repeating them on every step just buries
  // the step-specific parts. A General part on another operation shows on that
  // operation's first step instead. Quantity and issuing live on the jobMaterial (the
  // part), so a part on several assigned steps never multiplies the requirement.
  const stepNumberById = new Map(steps.map((s, i) => [s.id, i + 1] as const));
  const allMaterials: any[] = materials?.materials ?? [];
  const isGeneralMaterial = (m: any) =>
    (m.jobOperationStepIds ?? []).length === 0 &&
    ownsLooseMaterial(
      { jobOperationId: m.jobOperationId ?? null },
      operationId
    );
  const isOnCurrentStep = (m: any) =>
    step?.id != null && (m.jobOperationStepIds ?? []).includes(step.id);
  // Visible here = parts assigned to the current step, plus (first step only) the
  // unassigned General parts. Parts assigned only to other steps are hidden. Assigned
  // parts sort first, General after.
  const visibleMaterials: any[] = allMaterials
    .filter(
      (m) => isOnCurrentStep(m) || (currentStep === 0 && isGeneralMaterial(m))
    )
    .sort((a, b) => {
      const r = (isOnCurrentStep(a) ? 0 : 1) - (isOnCurrentStep(b) ? 0 : 1);
      if (r !== 0) return r;
      const at = TYPE_ORDER.indexOf(a.itemType ?? "");
      const bt = TYPE_ORDER.indexOf(b.itemType ?? "");
      // Within a type, in the order the picker walks the shelves.
      return (
        (at < 0 ? 99 : at) - (bt < 0 ? 99 : bt) ||
        compareMaterialsByLocation(a, b)
      );
    });

  // Phase 2 (tool ↔ step, many-to-many): show only the tools involved in the current step —
  // a tool scoped to steps (jobOperationStepIds) appears on those steps; operation-level tools
  // (no links) appear on every step. Backward compatible: with no assignments, every tool is
  // operation-level and shows everywhere. Mirrors the per-step material filter above.
  const stepTools = tools.filter((t) => {
    const ids: string[] = t.jobOperationStepIds ?? [];
    // No links = operation-level (every step); otherwise only the linked steps.
    return ids.length === 0 || (step?.id != null && ids.includes(step.id));
  });

  // FIX-1: quantity-centric unit axis — pages "Unit X of N" for EVERY tracking type.
  // operationQuantity is the unit count; unit i carries trackedEntities[i] ?? null, so
  // Serial binds a serial per unit, Batch binds the lot to unit 0, and Inventory binds
  // none — all still page 1..N with per-unit step records. A job can pre-generate more
  // serials than the quantity, so the count caps the entity list.
  // See apps/mes/app/utils/units.ts + .ai/specs/2026-07-14-mes-execution-views.md
  // §2 ("unit axis").
  const unitCount = Math.max(
    1,
    Math.round(operation?.operationQuantity ?? trackedEntities.length)
  );
  // Only serial/batch parents bind entities to the unit axis; inventory/non-inventory
  // page purely by index, so stray inventory entities must not surface as units or "S/N".
  const axisEntities = isTracked ? trackedEntities : [];
  // A rework or correction copy works only the units sent into it: page through
  // those, but key step records by each unit's place in the full axis, as the
  // operation view and the ERP do. With no scope the two are the same.
  const navigableEntities = operationUnits(
    axisEntities,
    unitCount,
    navigatesByEntity ? { operationId, holds: unitHolds } : undefined
  );
  const axisIndexOf = (position: number) => {
    const entity = navigableEntities[position];
    return entity ? axisEntities.indexOf(entity) : position;
  };
  const units = deriveUnits(
    Math.max(unitCount, navigableEntities.length),
    navigableEntities
  );
  // The tracked entities within the navigable set (for the serial picker; empty when
  // the parent is untracked).
  const unitEntities = units.flatMap((unit) =>
    unit.entity ? [unit.entity] : []
  );

  // Units already built. Drives the quantity progress indicator and, for untracked
  // parents, the default landing unit (the next one still to build).
  const quantityComplete = Math.max(
    0,
    Math.round(operation?.quantityComplete ?? 0)
  );

  // The serial unit the operator works on, decided as on the operation view
  // (`useWorkUnit`). At a later operation the unit on screen is for viewing
  // until the operator picks or scans one: no write names it.
  // A unit on hold for an open quality issue is not open here: no work names
  // it and the screen moves past it, as the server does (`resolveWorkUnit`).
  const workUnit = useWorkUnit({
    serial: navigatesByEntity,
    isFirstOperation,
    units: unitEntities,
    isOpen: (entity) => isUnitIncompleteForOperation(entity, operationId),
    isOnHold: (entity) => isUnitOnHold(unitHolds, entity.id)
  });
  // The open issues that hold the unit on screen.
  const shownUnitHolds = navigatesByEntity
    ? holdingIssues(unitHolds, workUnit.reviewUnitId)
    : [];

  // Resolve the current unit. A serial part shows the unit `useWorkUnit` holds
  // (picked, or looked back at), so what the screen shows is what its writes
  // name. With none held: the URL's unit, else the ?unit index — untracked
  // parents have no entity to key off.
  const unitParam = Number.parseInt(searchParams.get("unit") ?? "", 10);
  const hasUnitParam =
    Number.isInteger(unitParam) && unitParam >= 0 && unitParam < units.length;
  const currentUnitIndex = (() => {
    if (navigatesByEntity && workUnit.unit) {
      const i = units.findIndex((u) => u.entity?.id === workUnit.unit?.id);
      if (i >= 0) return i;
    }
    if (navigatesByEntity && trackedEntityId) {
      const i = units.findIndex((u) => u.entity?.id === trackedEntityId);
      if (i >= 0) return i;
    }
    if (hasUnitParam) return unitParam;
    // No explicit unit: land on the next unit still to build (quantityComplete)
    // rather than an already-finished unit 0 — for EVERY tracking type. A serial
    // parent normally resolves by entity above (the loader seeds trackedEntityId
    // to this same unit); this is the fallback when no entity is resolvable.
    return Math.min(quantityComplete, Math.max(0, units.length - 1));
  })();
  const currentUnit = units[currentUnitIndex] ?? units[0];
  // Serial binds the per-unit entity; batch shares one lot across all units, so the
  // sole tracked entity binds to every unit (unit i > 0 has no entity of its own).
  const currentEntity = requiresBatchTracking
    ? (axisEntities[0] ?? undefined)
    : (currentUnit?.entity ?? undefined);

  const noUnitHeld = workUnit.noUnitHeld;
  const writesBlocked = workUnit.writesBlocked;
  const workEntity = navigatesByEntity
    ? workUnit.workUnitId
      ? workUnit.unit
      : undefined
    : currentEntity;
  // The unit on screen, open or looked back at: a quality issue and an
  // unconsume name it (the server accepts a unit done here for those).
  const reviewEntity = navigatesByEntity ? workUnit.unit : currentEntity;
  // The Issue dialog opens on a finished unit too, for Unconsume only.
  const issueDialogBlocked = writesBlocked && !reviewEntity;
  const canPickUnit = workUnit.canPick;
  const askForUnit = () => {
    toast.info(t`Select a unit first`);
    workUnit.askForUnit();
  };

  // Step records key off the unit index for ALL tracking types, identical to the
  // Operation view (FIX-1 / FIX-5) — this is what isolates unit i's records.
  const activeIndex = axisIndexOf(currentUnitIndex);
  const shownIndex = shownRecordIndex(workUnit, activeIndex);

  const isStepDone = (step: Step) =>
    (step.jobOperationStepRecord ?? []).some((r) => r.index === shownIndex);
  // A recorded step whose value FAILS its acceptance criteria for a given unit:
  // a Measurement out of [min, max], or a pass/fail step (Inspection) recorded as
  // not passing. Mirrors the out-of-spec red styling in the operation view's Step
  // component. Drives the red bar/badge and the red unit indicators below.
  const isStepBadResultAtIndex = (step: Step, index: number) => {
    const record = (step.jobOperationStepRecord ?? []).find(
      (r) => r.index === index
    );
    if (!record) return false;
    if (step.type === "Measurement") {
      const value = record.numericValue;
      if (value == null) return false;
      return !measurementInRange(value, step);
    }
    if (step.type === "Inspection") return record.booleanValue === false;
    return false;
  };
  const isStepBadResult = (step: Step) =>
    shownIndex !== null && isStepBadResultAtIndex(step, shownIndex);
  // Does any step have an out-of-spec record for this unit? Flags the unit red in
  // the sidebar navigator so a bad build is visible without opening each unit.
  const unitHasBadResult = (position: number) =>
    steps.some((s) => isStepBadResultAtIndex(s, axisIndexOf(position)));
  // Every step recorded for this unit — flags a fully-built unit green in the
  // navigator (mirrors `allStepsRecorded`, but for an arbitrary unit index).
  const unitIsRecorded = (position: number) =>
    steps.length > 0 &&
    steps.every((s) =>
      (s.jobOperationStepRecord ?? []).some(
        (r) => r.index === axisIndexOf(position)
      )
    );
  const doneCount = steps.filter(isStepDone).length;
  // All steps recorded for the current unit — drives the "Steps are missing"
  // warning in the complete/finish flow (soft warning, mirrors operation view).
  const allStepsRecorded = steps.length > 0 && doneCount === steps.length;

  // Per-material issue state for the current step + unit, computed once so the
  // Parts cards and the completion gate agree. `issuedIsPerUnit`/`issuedOverride`
  // mirror the props the rows receive (serial parents report per-unit consumption
  // for tracked parts; untracked parts are backflushed on the server when the
  // step that owns them is recorded).
  const firstStep = steps[0];
  const visibleMaterialsWithState = visibleMaterials.map((m) => {
    const stepNumbers = ((m.jobOperationStepIds ?? []) as string[])
      .map((id) => stepNumberById.get(id))
      .filter((n): n is number => n != null)
      .sort((a, b) => a - b);
    const isTrackedMat = m.requiresSerialTracking || m.requiresBatchTracking;
    const isLoose = !isTrackedMat && stepNumbers.length === 0;
    // The loader returns a per-unit quantityIssued for tracked materials under BOTH
    // serial parents (attributed by the unit's own entity) and batch parents
    // (attributed by the "Unit" stamp), so render it raw — no per-unit heuristic.
    const issuedIsPerUnit =
      (requiresSerialTracking || requiresBatchTracking) && isTrackedMat;
    // Untracked parts are auto-issued server-side when their owning step is
    // recorded for a unit — loose parts on the operation's FIRST step, and
    // step-assigned parts on any of their assigned step(s). Mirror that so the
    // row flips to issued the instant the owning step is done. Extra parts
    // (perUnit 0, issued ad-hoc from the floor) are excluded so their raw
    // quantityIssued drives the X/0 display instead.
    //
    // A link may carry a per-step quantity (the BOM line split across steps:
    // 5 screws here, 5 on another step). The row on THIS step then shows and
    // flips by the current step's share, matching the per-step backflush.
    // UNTRACKED only: tracked (serial/batch) parts are issued by scanning and
    // their quantityIssued is attributed per line, not per step — pairing a
    // per-step requirement with line-level issued would overstate completion
    // on later steps, so tracked cards keep the whole-line numbers.
    const linkShare =
      !isTrackedMat && step?.id != null
        ? ((m.jobOperationStepQuantities ?? {})[step.id] ?? null)
        : null;
    const perUnit = linkShare ?? m.quantity ?? 0;
    const ownedStepDoneForUnit = isLoose
      ? !!firstStep && isStepDone(firstStep)
      : linkShare !== null && step != null
        ? isStepDone(step)
        : steps.some(
            (s) => (m.jobOperationStepIds ?? []).includes(s.id) && isStepDone(s)
          );
    // No unit on screen: the loader's default unit's issues are not shown.
    const issuedOverride =
      shownIndex === null
        ? 0
        : !isTrackedMat && perUnit > 0
          ? ownedStepDoneForUnit
            ? perUnit
            : 0
          : undefined;
    // Shadow the line quantity with the step share so the card's required/issued
    // numbers describe this step's portion of the split, not the whole line.
    const effectiveMaterial =
      linkShare !== null ? { ...m, quantity: perUnit } : m;
    const state = issuedForUnit(effectiveMaterial, {
      unitIndex: activeIndex,
      issuedIsPerUnit,
      issuedOverride
    });
    return {
      m: effectiveMaterial,
      stepNumbers,
      isTrackedMat,
      issuedIsPerUnit,
      issuedOverride,
      state
    };
  });

  // Tracked parts assigned to the current step that still need scanning for THIS
  // unit. They soft-gate the step: the operator can still Skip, but the primary
  // Mark done / Record action is disabled until they're issued. Non-tracked/loose
  // parts never gate — they're backflushed when the step is recorded. Unplanned
  // extras (required 0) never gate either — there's no requirement to satisfy.
  const pendingScanMaterials = visibleMaterialsWithState.filter(
    (v) => v.isTrackedMat && v.state.required > 0 && !v.state.fullyIssued
  );
  const hasPendingScans = pendingScanMaterials.length > 0;

  // The current step's primary action (Mark done / open RecordModal), lifted via
  // ref so the keyboard-shortcut effect can trigger it from the parent. Null when
  // the step is done, gated, or submitting — the key is inert exactly when the
  // button is.
  const primaryStepActionRef = useRef<(() => void) | null>(null);
  // Wraps the primary action button: Space/Enter on it is the shortcut's own
  // key (so a clicker press still arms the RecordModal swallow below).
  const primaryStepActionContainerRef = useRef<HTMLDivElement>(null);

  // Open production events per work type (to pass to the complete flow so it
  // can close them on completion).
  const openByType = (type: string) =>
    (events.find((e) => e.type === type && !e.endTime) ?? undefined) as
      | ProductionEventType
      | undefined;

  const isLastStep = steps.length === 0 || currentStep >= steps.length - 1;

  // Reference slides for this step (first-class media, ordered) + "Completed item"
  // = the finished product (the assembly item's thumbnail). See
  // .ai/specs/2026-07-14-mes-execution-views.md §4.
  const stepSlides = (step?.jobOperationStepSlide ?? [])
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  // Per-slide media: an image slide renders as a picture (with pins); a 3D model
  // slide renders in ModelPreview — preferring the assembler-converted GLB (glbPath,
  // else the optimised GLB derived from the raw path) and keeping the raw upload
  // only as a last-resort fallback.
  const slideMedia = stepSlides.map((slide) => {
    if (slide.modelUploadId) {
      const model = slideModels?.[slide.modelUploadId] ?? null;
      // ModelPreview loads the assembler-converted GLB fast tier when present and
      // falls back to parsing the raw upload client-side (WASM tier). Only a REAL
      // recorded artifact may be passed as glbUrl: a non-null value makes
      // ModelPreview treat a server model as available and skip the raw tier
      // entirely (`useRawTier` requires `!hasServerModel`), so guessing the
      // optimiser's `optimized.glb` path left an unconverted model showing
      // "Couldn't load the 3D model." instead of rendering from the raw upload.
      const glbUrl = model?.glbPath
        ? getPrivateUrl(model.glbPath)
        : model?.optimizedModelPath
          ? getPrivateUrl(model.optimizedModelPath)
          : null;
      const rawUrl = model?.modelPath ? getPrivateUrl(model.modelPath) : null;
      return {
        kind: "model" as const,
        url: glbUrl ?? rawUrl,
        glbUrl,
        rawUrl,
        thumbnail: model?.thumbnailPath
          ? getPrivateUrl(model.thumbnailPath)
          : null
      };
    }
    return {
      kind: "image" as const,
      url: slide.imagePath ? getPrivateUrl(slide.imagePath) : null,
      thumbnail: slide.imagePath ? getPrivateUrl(slide.imagePath) : null
    };
  });
  const assemblyImage = thumbnailPath ? getPrivateUrl(thumbnailPath) : null;
  const referenceSlides: AssemblySlide[] = stepSlides.map((slide, i) => ({
    id: slide.id,
    kind: slideMedia[i]!.kind,
    url: slideMedia[i]!.url,
    thumbnail: slideMedia[i]!.thumbnail,
    caption: slide.caption,
    annotations: slide.annotations
  }));
  const mainImage = referenceImage(selected, referenceSlides, assemblyImage);

  // Step-aware 3D playback: when this BOP step was synced from an assembly
  // instruction (assemblyInstructionStepId marker) and the instruction's model
  // has converted artifacts, drive the animated player to exactly this step —
  // parts installed so far, the incoming part's motion, the planner's camera.
  const viewerSteps = useMemo(
    () => (assemblyPlayback?.steps ?? []).map(toViewerStep),
    [assemblyPlayback]
  );
  const playbackIndex = useMemo(() => {
    if (!assemblyPlayback || !step?.assemblyInstructionStepId) return null;
    const index = assemblyPlayback.steps.findIndex(
      (playbackStep) => playbackStep.id === step.assemblyInstructionStepId
    );
    return index >= 0 ? index : null;
  }, [assemblyPlayback, step]);
  const playbackAvailable = playbackIndex !== null && viewerSteps.length > 0;

  // Sub-assemblies come from the instruction: a job step belongs to one when
  // its instruction step (the provenance marker) does. The bar shows each
  // sub-assembly as one entry; ?subAssembly= opens it, so the bar and the
  // player show only its steps. Hand-authored job steps stay top level.
  const subPlan = useMemo(
    () => buildSubAssemblyPlan(viewerSteps),
    [viewerSteps]
  );
  const headerOfJobStep = (jobStep: Step | undefined) => {
    const marker = jobStep?.assemblyInstructionStepId;
    const info = marker ? subPlan.get(marker) : undefined;
    return info && !info.isHeader ? info.headerId : null;
  };
  const subAssemblyTitle = (headerId: string) =>
    viewerSteps.find((viewerStep) => viewerStep.id === headerId)?.title ||
    t`Sub-Assembly`;
  const subAssemblyNumber = (headerId: string) =>
    subPlan.get(headerId)?.number ?? "";
  const requestedSubAssembly = searchParams.get(SUB_ASSEMBLY_PARAM);
  const openSubAssemblyId =
    requestedSubAssembly && subPlan.get(requestedSubAssembly)?.isHeader
      ? requestedSubAssembly
      : null;
  const scopeStepIds = useMemo(
    () =>
      openSubAssemblyId
        ? viewerSteps
            .filter(
              (viewerStep) => viewerStep.parentStepId === openSubAssemblyId
            )
            .map((viewerStep) => viewerStep.id)
        : null,
    [openSubAssemblyId, viewerSteps]
  );
  const playbackInfo =
    playbackIndex !== null
      ? subPlan.get(viewerSteps[playbackIndex]?.id ?? "")
      : undefined;
  const isolationLabel =
    playbackInfo && !playbackInfo.isHeader && playbackInfo.headerId
      ? t`Sub-Assembly ${subAssemblyNumber(playbackInfo.headerId)} · ${subAssemblyTitle(
          playbackInfo.headerId
        )} — shown on its own`
      : null;
  const carriedIn = playbackInfo?.carriesIn ?? [];
  const carryInLabel =
    carriedIn.length > 0
      ? carriedIn
          .map(
            (headerId) =>
              t`Uses ${subAssemblyNumber(headerId)} · ${subAssemblyTitle(headerId)}`
          )
          .join(", ")
      : null;

  // The bar's entries: a job step, or a sub-assembly holding its job steps.
  const barItems = assemblyBarItems(steps, headerOfJobStep);
  const openIndices =
    (openSubAssemblyId &&
      barItems.find(
        (item): item is Extract<AssemblyBarItem, { kind: "subAssembly" }> =>
          item.kind === "subAssembly" && item.headerId === openSubAssemblyId
      )?.indices) ||
    [];
  // Annotation pins for the shown slide (empty for the finished-item view).
  const selectedCaption =
    typeof selected === "number"
      ? (stepSlides[selected]?.caption ?? null)
      : null;
  const selectedAnnotations =
    typeof selected === "number"
      ? (stepSlides[selected]?.annotations ?? [])
      : [];

  // Smart hotspots: link a pin's toolId to the step's tools. `toolNameById` names a pin's
  // tool on hover; `pinSeqByToolId` lets the Tools sidebar badge each tool with the pin
  // sequence number(s) that point at it — i.e. the fastener/assembly order.
  const toolNameById = new Map<string, string>();
  for (const t of stepTools) {
    if (t.item?.id) toolNameById.set(t.item.id, t.item.name);
  }
  const pinSeqByToolId = new Map<string, number[]>();
  selectedAnnotations.forEach((pin, i) => {
    if (!pin.toolId) return;
    const seq = pinSeqByToolId.get(pin.toolId) ?? [];
    seq.push(i + 1);
    pinSeqByToolId.set(pin.toolId, seq);
  });

  // On step change, default the main panel to the animated step playback when this
  // step maps to an instruction step; otherwise the step's first slide, and only
  // fall back to the finished-assembly image when the step has neither.
  useEffect(() => {
    setSelected(
      defaultReferenceSelection({
        slideCount: stepSlides.length,
        playbackAvailable
      })
    );
  }, [currentStep, stepSlides.length, playbackAvailable]);

  function goToStep(n: number) {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("step", String(n));
        // Leaving an opened sub-assembly's steps closes it.
        const open = next.get(SUB_ASSEMBLY_PARAM);
        if (open && headerOfJobStep(steps[n]) !== open) {
          next.delete(SUB_ASSEMBLY_PARAM);
        }
        return next;
      },
      { replace: true, preventScrollReset: true }
    );
  }

  function openSubAssembly(headerId: string, indices: readonly number[]) {
    const target =
      indices.find((index) => !isStepDone(steps[index])) ?? indices[0] ?? 0;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set(SUB_ASSEMBLY_PARAM, headerId);
        next.set("step", String(target));
        return next;
      },
      { replace: true, preventScrollReset: true }
    );
  }

  function closeSubAssembly() {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(SUB_ASSEMBLY_PARAM);
        return next;
      },
      { replace: true, preventScrollReset: true }
    );
  }

  // ── Auto-advance + labor automation ──────────────────────────────────────
  // Reduce keystrokes on the shop floor: the moment the step the operator is
  // looking at flips to "done" (a record just landed — Mark done, Record, a
  // measurement, a file upload — all revalidate `isStepDone`), advance to the
  // next step and kick off the labor clock. Gated on the step index being
  // unchanged so navigating BACK to an already-done step never bounces forward.
  const laborFetcher = useFetcher();
  // Only the operator's own Labor ends when every step is recorded.
  const openLaborEvent = ownOpenEvent(events, "Labor", user.id);
  const currentStepDone = step ? isStepDone(step) : false;
  const currentStepRecord = step?.jobOperationStepRecord?.find(
    (r) => r.index === shownIndex
  );
  const currentStepValue =
    step && currentStepRecord
      ? recordedStepValue(step, currentStepRecord, photoCountLabel)
      : null;
  // The timer Start refuses a work center blocked for maintenance: no
  // automatic start, and Start is disabled. Pausing still works.
  const maintenanceBlock = workCenter?.isBlocked
    ? { dispatchReadableId: workCenter.blockingDispatchReadableId }
    : null;
  const stepDoneRef = useRef({ step: currentStep, done: currentStepDone });
  useEffect(() => {
    const prev = stepDoneRef.current;
    stepDoneRef.current = { step: currentStep, done: currentStepDone };
    const justCompleted =
      prev.step === currentStep && !prev.done && currentStepDone;
    if (!justCompleted) return;

    // Start the labor clock on the first completion when nothing is running yet.
    // Skip it on the completion that finishes the whole operation — the stop
    // effect below handles that and a zero-length event helps no one.
    if (
      operation &&
      !openLaborEvent &&
      !allStepsRecorded &&
      !maintenanceBlock &&
      laborFetcher.state === "idle"
    ) {
      const fd = new FormData();
      fd.set("jobOperationId", operation.id);
      fd.set("type", "Labor");
      fd.set("action", "Start");
      // Recording the first step means hands-on build has begun: end any open
      // Setup clock and switch to Labor (auto-transition).
      fd.set("exclusive", "true");
      if (operation.workCenterId)
        fd.set("workCenterId", operation.workCenterId);
      const entityId = isTracked ? workEntity?.id : undefined;
      if (entityId) fd.set("trackedEntityId", entityId);
      fd.set("unitIndex", String(activeIndex));
      laborFetcher.submit(fd, {
        method: "post",
        action: path.to.productionEvent
      });
    }

    if (!isLastStep) goToStep(currentStep + 1);
    // oxlint-disable-next-line react/exhaustive-deps -- transition-detect on the current step only
  }, [currentStep, currentStepDone, isLastStep, allStepsRecorded]);

  // ── Keyboard shortcuts (Bluetooth clicker / pedal friendly) ────────────────
  // Space/Enter fire the current step's primary action (Mark done, or open the
  // RecordModal for input steps); ←/→ navigate steps (→ ≡ Skip). Bound via
  // useShortcutKeys (react-hotkeys-hook), which already skips editable targets
  // (inputs, textareas, contenteditable/ProseMirror) and modifier combos.
  // preventDefault in the action stops a focused button's native click (Space
  // clicks on keyup only if keydown wasn't prevented; Enter's click is the
  // keydown's default action) — otherwise one press could both record and
  // re-trigger the focused button. It cannot stop a control that handles the
  // key in its own keydown handler (a role="button" element, a tab), so those
  // keep the key.
  const ARMED_SWALLOW_MS = 750;
  const shortcutArmedAtRef = useRef<number | null>(null);

  useShortcutKeys({
    shortcut: ["enter", "space"],
    action: (event) => {
      event.preventDefault();
      shortcutArmedAtRef.current = Date.now();
      primaryStepActionRef.current?.();
    },
    guard: (event) =>
      // Any open dialog (RecordModal, issue/scan modals, zoom) keeps native
      // key semantics — the armed-clicker swallow below is the one exception.
      !hasOpenDialog() &&
      // A control that handles the key in its own keydown (a role="button"
      // part, a tab) keeps it. A native button or link does not: the clicker
      // records even with Skip focused, and preventDefault stops its click.
      !(
        isBareKeyForAnotherControl(
          event,
          primaryStepActionContainerRef.current
        ) &&
        event.target instanceof Element &&
        !event.target.closest("button, a[href]")
      ) &&
      // No primary action (step done, gated, or submitting) → leave the
      // action keys native, so a keyboard user who focused Skip can still
      // activate it with Space/Enter.
      primaryStepActionRef.current !== null
  });

  useShortcutKeys({
    shortcut: ["arrowright", "arrowleft"],
    action: (event) => {
      // Always claimed (even at the ends) so an arrow press never falls
      // through to page scroll.
      event.preventDefault();
      if (event.key === "ArrowRight" && !isLastStep) goToStep(currentStep + 1);
      else if (event.key === "ArrowLeft" && currentStep > 0)
        goToStep(currentStep - 1);
    },
    guard: () => !hasOpenDialog()
  });

  // The one piece the library can't do: for a short window after the shortcut
  // opens a modal, the action keys stay swallowed — the RecordModal autofocuses
  // (and selects) its input, so a clicker DOUBLE-press would otherwise natively
  // submit the form's DEFAULT value (a 0 measurement). That interception must
  // run in the CAPTURE phase, before the autofocused input (and the modal's own
  // Enter hotkey) ever sees the key — react-hotkeys-hook only listens in the
  // bubble phase. After the window a deliberate Enter submits normally (the
  // selected default is a valid thing to accept), and any other key or a
  // pointer tap ends the window early.
  useEffect(() => {
    function swallowArmedClicker(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const isAction = event.key === " " || event.key === "Enter";
      const armedAt = shortcutArmedAtRef.current;
      if (
        hasOpenDialog() &&
        isAction &&
        armedAt !== null &&
        Date.now() - armedAt < ARMED_SWALLOW_MS
      ) {
        event.preventDefault();
        event.stopPropagation();
      } else {
        shortcutArmedAtRef.current = null;
      }
    }
    function handlePointerDown() {
      shortcutArmedAtRef.current = null;
    }
    document.addEventListener("keydown", swallowArmedClicker, true);
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      document.removeEventListener("keydown", swallowArmedClicker, true);
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, []);

  // Stop the labor clock automatically once every step is recorded for this unit.
  const allDoneRef = useRef(allStepsRecorded);
  useEffect(() => {
    const wasAllDone = allDoneRef.current;
    allDoneRef.current = allStepsRecorded;
    if (
      !wasAllDone &&
      allStepsRecorded &&
      operation &&
      openLaborEvent &&
      laborFetcher.state === "idle"
    ) {
      const fd = new FormData();
      fd.set("jobOperationId", operation.id);
      fd.set("type", "Labor");
      fd.set("action", "End");
      fd.set("id", openLaborEvent.id);
      laborFetcher.submit(fd, {
        method: "post",
        action: path.to.productionEvent
      });
    }
    // oxlint-disable-next-line react/exhaustive-deps -- transition-detect on all-complete
  }, [allStepsRecorded]);

  // ── Auto-complete one unit + roll to the next ────────────────────────────
  // Assembly builds one unit at a time. For a multi-quantity operation, the
  // moment every step is recorded for the current unit we silently log a single
  // completed quantity (POST /x/complete, quantity 1) and return to step 1 of
  // the next unit — until the whole quantity is built, where the final
  // completion finishes the operation server-side (willBeFinished → redirect).
  // Single-quantity operations keep the manual "Complete" flow untouched.
  const isMultiQuantity = unitCount > 1;
  const unitsRemaining = unitCount - quantityComplete;
  const autoCompleteSubmittedRef = useRef(false);
  useEffect(() => {
    if (!isMultiQuantity || unitsRemaining <= 0 || writesBlocked) return;
    // Only auto-complete the unit currently being built. Guards against
    // re-completing an already-finished unit whose step records still read
    // "done" if the operator navigates back to it. Serial parents may be worked
    // in any order (scan/select on later ops), so "already built" is per-entity
    // (its completion marker); batch/untracked build strictly in order by index.
    const currentAlreadyBuilt =
      navigatesByEntity && currentEntity
        ? !isUnitIncompleteForOperation(currentEntity, operationId)
        : currentUnitIndex < quantityComplete;
    if (currentAlreadyBuilt) return;
    if (!allStepsRecorded) {
      // On a not-yet-finished unit — arm for its eventual completion.
      autoCompleteSubmittedRef.current = false;
      return;
    }
    if (autoCompleteSubmittedRef.current) return;
    if (!operation || completeUnitFetcher.state !== "idle") return;
    autoCompleteSubmittedRef.current = true;

    const fd = new FormData();
    fd.set("jobOperationId", operation.id);
    fd.set("quantity", "1");
    // The route skips the completion if another one recorded this unit. The
    // stored quantity, not the rounded one shown: a fraction must still match.
    if (!isTracked)
      fd.set(
        "expectedQuantityComplete",
        String(operation.quantityComplete ?? 0)
      );
    if (requiresSerialTracking) fd.set("trackingType", "Serial");
    else if (requiresBatchTracking) fd.set("trackingType", "Batch");
    if (isTracked && workEntity?.id) fd.set("trackedEntityId", workEntity.id);
    // Link the open production events so the completion is attributed to them.
    const setup = openByType("Setup");
    const labor = openByType("Labor");
    const machine = openByType("Machine");
    if (setup?.id) fd.set("setupProductionEventId", setup.id);
    if (labor?.id) fd.set("laborProductionEventId", labor.id);
    if (machine?.id) fd.set("machineProductionEventId", machine.id);
    // A finishing completion redirects back to the origin page.
    const from = readOrigin(searchParams);
    if (from) fd.set(ORIGIN_PARAM, from);
    completeUnitFetcher.submit(fd, {
      method: "post",
      action: path.to.complete
    });

    // Batch + untracked parents track the unit-being-built by quantityComplete (they
    // page by index), so drop any explicit ?unit and let currentUnitIndex fall back to
    // quantityComplete — which the completion rolls forward. Serial completions redirect
    // to a fresh entity instead, so leave their params be.
    if (!navigatesByEntity && hasUnitParam) {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("unit");
          return next;
        },
        { replace: true, preventScrollReset: true }
      );
    }
    // oxlint-disable-next-line react/exhaustive-deps -- transition-detect on all-complete
  }, [allStepsRecorded, isMultiQuantity, unitsRemaining]);

  // Re-arm auto-complete when a completion POST fails. complete.tsx returns
  // data({}, flash-error) on any failure (insufficient stock, serial-mint
  // failure, …) — an empty object — while success returns the production row(s)
  // or a redirect. Without this, autoCompleteSubmittedRef stays latched: every
  // step reads green, the unit never advances, and the error flash is the only
  // (transient) signal. Re-arming lets the operator retry (re-record a step, or
  // the manual Complete flow) without wedging the unit. This does NOT loop: the
  // auto-complete effect only re-fires when its deps actually change, and a
  // failed completion leaves quantityComplete (hence unitsRemaining) unchanged.
  const prevCompleteUnitStateRef = useRef(completeUnitFetcher.state);
  useEffect(() => {
    const settled =
      prevCompleteUnitStateRef.current !== "idle" &&
      completeUnitFetcher.state === "idle";
    prevCompleteUnitStateRef.current = completeUnitFetcher.state;
    if (!settled) return;
    const result = completeUnitFetcher.data;
    const failed =
      !!result &&
      !Array.isArray(result) &&
      typeof result === "object" &&
      Object.keys(result).length === 0;
    if (failed) {
      autoCompleteSubmittedRef.current = false;
    }
    // A serial unit that completes moves on through `useWorkUnit`: the next
    // unit on the first operation, the one left, or the picker.
  }, [completeUnitFetcher.state, completeUnitFetcher.data]);

  // Return to step 1 on a new unit. Whenever the active unit changes — the
  // auto-complete rolls quantityComplete forward (untracked), a serial/batch
  // completion redirects to a fresh entity, or the operator pages units by hand —
  // jump to that unit's first step still to record (step 1 for a fresh unit). This
  // is what returns the operator to the top after finishing a unit's last step.
  const lastUnitRef = useRef(currentUnitIndex);
  useEffect(() => {
    if (lastUnitRef.current === currentUnitIndex) return;
    lastUnitRef.current = currentUnitIndex;
    const firstIncomplete = steps.findIndex((s) => !isStepDone(s));
    goToStep(firstIncomplete >= 0 ? firstIncomplete : 0);
    // oxlint-disable-next-line react/exhaustive-deps -- transition-detect on the unit index
  }, [currentUnitIndex]);

  // On first open (no explicit ?step in the URL), land on the first step that
  // isn't done for this unit rather than always step 1 — the operator resumes
  // where they left off. Resolves once, as soon as steps are available; an
  // explicit ?step (a shared/bookmarked link) is always respected.
  const initialStepResolvedRef = useRef(false);
  useEffect(() => {
    if (initialStepResolvedRef.current) return;
    if (searchParams.get("step") != null) {
      initialStepResolvedRef.current = true;
      return;
    }
    if (steps.length === 0) return; // wait for steps to load
    initialStepResolvedRef.current = true;
    const firstIncomplete = steps.findIndex((s) => !isStepDone(s));
    if (firstIncomplete > 0) goToStep(firstIncomplete);
    // oxlint-disable-next-line react/exhaustive-deps -- one-shot once steps load
  }, [steps.length]);

  // Serial parents mint one serial at a time — the next unit's tracked entity is only
  // created when the current unit completes — so units beyond the created serials have
  // no entity yet and can't be worked on (scanning tracked parts and completing the unit
  // both require it). Cap navigation to the last unit that has a serial. Batch/untracked
  // parents page purely by index, so every unit stays reachable.
  const maxNavigableUnitIndex = navigatesByEntity
    ? units.reduce((max, u) => (u.entity ? Math.max(max, u.index) : max), 0)
    : unitCount - 1;

  // Navigate to a unit by its axis position (the prev/next pager). Serial units key
  // off their entity so the loader refetches that entity's materials; batch + untracked
  // units key off ?unit (batch shares one lot, untracked has no entity to scan —
  // FIX-3/FIX-4). The unit-change effect above then moves the step cursor to that unit's
  // first incomplete step. The clamp to maxNavigableUnitIndex blocks paging onto a unit
  // whose serial hasn't been minted yet.
  function goToUnit(n: number) {
    const clamped = Math.max(0, Math.min(n, maxNavigableUnitIndex));
    // With no unit held, picking the unit on screen is still a pick.
    if (clamped === currentUnitIndex && !noUnitHeld) return;
    const entity = units[clamped]?.entity;
    // A serial unit paged to is the operator's pick (`useWorkUnit` sets the URL).
    if (navigatesByEntity && entity?.id) return workUnit.pick(entity.id);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (navigatesByEntity && entity?.id) {
          next.set("trackedEntityId", entity.id);
          next.delete("unit");
        } else {
          next.set("unit", String(clamped));
          next.delete("trackedEntityId");
        }
        return next;
      },
      { replace: true, preventScrollReset: true }
    );
  }

  const companyLogo =
    mode === "dark" ? user.company.logoDarkIcon : user.company.logoLightIcon;

  // ── STEPS BAR (segmented, click to jump; green = done) ──
  const barSteps = steps.map((s) => ({
    id: s.id,
    name: s.name,
    done: isStepDone(s),
    bad: isStepBadResult(s)
  }));
  const renderStepsBar = (className?: string) => (
    <AssemblyStepsBar
      className={className}
      steps={barSteps}
      items={barItems}
      currentStep={currentStep}
      filter={stepFilter}
      onFilterChange={setStepFilter}
      openSubAssembly={
        openSubAssemblyId
          ? { headerId: openSubAssemblyId, indices: openIndices }
          : null
      }
      subAssembly={(headerId) => ({
        number: String(subAssemblyNumber(headerId)),
        title: subAssemblyTitle(headerId)
      })}
      onGoToStep={goToStep}
      onOpenSubAssembly={openSubAssembly}
      onCloseSubAssembly={closeSubAssembly}
      // Narrow screens hide the job panel's unit list: the bar pages units.
      trailing={
        isMultiQuantity ? (
          <AssemblyStepsBarUnitPager
            index={currentUnitIndex}
            noneSelected={shownIndex === null}
            count={units.length}
            maxIndex={maxNavigableUnitIndex}
            onGoToUnit={goToUnit}
          />
        ) : null
      }
    />
  );

  // Phones: the item ID and the steps bar scroll with the Details content,
  // and sit over the tab content on Model and Chat. md+ keeps the bar above.
  const detailsShown = !(
    (tab === "model" && modelPath) ||
    (tab === "chat" && operation)
  );
  const phoneItemId = operation?.jobReadableId
    ? job?.itemReadableIdWithRevision
    : null;
  const renderPhoneContext = () => (
    <AssemblyPhoneContext
      itemId={phoneItemId}
      stepsBar={steps.length > 0 ? renderStepsBar("border-b-0") : null}
    />
  );

  // The process requires an ability this operator lacks and its policy is
  // Block: no production work here. The routes refuse it too.
  const abilityBlocked = abilityWarning?.policy === "Block";

  // A traveler scan issues the unit into this operation, opens the unit it
  // already sits in, or goes to its traveler.
  useTravelerScan({
    operationId,
    parentTrackedEntityId:
      workEntity?.id ??
      (navigatesByEntity ? undefined : trackedEntities[0]?.id),
    jobOperationStepId: step?.id,
    unitNumber: activeIndex + 1,
    active: !issueModal.isOpen && !abilityBlocked,
    onUnitOpened: workUnit.pick,
    onUnitRequired: askForUnit
  });

  // An item sticker names a part, not a unit to fit: the operator stays here
  // and the Issue dialog opens on the part. Each unit takes its own scan.
  useKeyboardWedge({
    test: (input) => !!parseItemCode(input),
    callback: (input) => {
      if (writesBlocked) return askForUnit();
      const itemId = parseItemCode(input);
      const material = allMaterials.find((m) => m.itemId === itemId);
      if (!material) {
        toast.error(t`This job does not use that part`);
        return;
      }
      setSelectedMaterial(material);
      issueModal.onOpen();
    },
    inTextFields: true,
    active: !abilityBlocked
  });

  // The header's actions; the md+ header and the phone app bar share them.
  const headerActions = (
    <>
      {canPickUnit ? (
        <AssemblyHeaderButton
          variant="primary"
          onClick={workUnit.askForUnit}
          className="op-max-md:hidden"
        >
          <LuBarcode className="size-4" />
          <Trans>Select a unit</Trans>
        </AssemblyHeaderButton>
      ) : null}
      {/* Phones: Complete sits in the bottom action bar instead. */}
      {operation ? (
        <AssemblyHeaderButton
          disabled={abilityBlocked || writesBlocked}
          onClick={completeModal.onOpen}
          className="op-max-md:hidden"
        >
          <LuCheck className="size-4" />
          <Trans>Complete</Trans>
        </AssemblyHeaderButton>
      ) : null}
      {operation ? (
        <AssemblyHeaderButton
          variant="icon"
          aria-label={t`More actions`}
          onClick={actionsSheet.onOpen}
        >
          <LuEllipsisVertical className="size-4" />
        </AssemblyHeaderButton>
      ) : null}

      {operation
        ? headerWorkTypes.map((wt) => (
            <TimerControl
              key={wt}
              operation={operation}
              events={events}
              openEvent={openEventForWorkType(wt)}
              workType={wt}
              trackedEntityId={isTracked ? workEntity?.id : undefined}
              unitIndex={activeIndex}
              startDisabled={abilityBlocked || !!maintenanceBlock}
            />
          ))
        : null}
    </>
  );

  return (
    <AssemblyScreen className="h-dvh">
      {/* ── HEADER ── */}
      <MesAppBar
        title={
          operation?.jobReadableId ?? job?.itemReadableIdWithRevision ?? "—"
        }
        subtitle={origin.label}
        back={{ to: origin.to }}
        actions={headerActions}
      />
      {/* Phones use the app bar above; one header mounts so its timers do too. */}
      {!isPhone && (
        <AssemblyHeader
          className="op-max-md:hidden"
          leading={
            <>
              {/* Full-height segment matching the Flag issue / Complete / timer buttons. */}
              <SidebarTrigger className="h-full w-auto shrink-0 rounded-none border-r border-border px-2 hover:bg-accent md:px-4" />
              {companyLogo ? (
                <AssemblyHeaderLogo
                  src={companyLogo}
                  alt={`${user.company.name} logo`}
                />
              ) : null}
            </>
          }
          title={job?.itemReadableIdWithRevision ?? "—"}
          description={operation?.description}
          badge={
            operation?.reworkId ? (
              <ReworkBadge correctionName={correctionName} />
            ) : null
          }
          actions={
            <>
              <AssemblyHeaderButton
                onClick={qualityModal.onOpen}
                className="hidden op-lg:flex"
              >
                <LuFlag className="size-4" />
                <Trans>Flag issue</Trans>
              </AssemblyHeaderButton>
              {operation ? (
                <AssemblyHeaderButton
                  disabled={abilityBlocked}
                  onClick={() => scrapParts.open()}
                  className="hidden op-lg:flex"
                >
                  <LuPackageX className="size-4" />
                  <Trans>Scrap parts</Trans>
                </AssemblyHeaderButton>
              ) : null}
              {headerActions}
            </>
          }
        />
      )}

      {renderStepsBar("op-max-md:hidden")}
      {!detailsShown && renderPhoneContext()}

      {abilityWarning && (
        <AssemblyNotice>
          <AbilityWarning warning={abilityWarning} />
        </AssemblyNotice>
      )}
      {maintenanceBlock && (
        <AssemblyNotice>
          <MaintenanceBlockWarning block={maintenanceBlock} />
        </AssemblyNotice>
      )}
      {shownUnitHolds.length > 0 && (
        <AssemblyNotice>
          <UnitHoldBanner
            serialNumber={workUnit.unit?.readableId}
            issues={shownUnitHolds}
          />
        </AssemblyNotice>
      )}

      <AssemblyBody>
        <AssemblyJobPanel>
          {/* A multi-unit build shows its units in their own section below. */}
          <AssemblyPartInfo
            itemId={job?.itemReadableIdWithRevision ?? "—"}
            description={operation?.itemDescription}
            unit={
              !isMultiQuantity && workEntity
                ? {
                    id: workEntity.id,
                    readableId: workEntity.readableId,
                    tracking: requiresBatchTracking ? "Batch" : "Serial"
                  }
                : null
            }
          />

          <AssemblyProgress>
            {/* The live tick lives inside TimeRows so the per-second re-render is
                scoped to the timer display — it must NOT re-render the whole view,
                which would disrupt an open RecordModal's in-progress number entry. */}
            <TimeRows
              events={events}
              setupDuration={operation?.setupDuration ?? 0}
              laborDuration={operation?.laborDuration ?? 0}
              machineDuration={operation?.machineDuration ?? 0}
            />
            {/* Units completed, reworked and scrapped, as on the operation view.
                Only shown when building more than one. */}
            {isMultiQuantity && (
              <AssemblyCount
                label={<Trans>Quantity</Trans>}
                done={Math.min(quantityComplete, unitCount)}
                total={unitCount}
                segments={[
                  {
                    value: Math.min(quantityComplete, unitCount),
                    className: "bg-emerald-500"
                  },
                  {
                    value: productionQuantities.rework,
                    className: "bg-yellow-500"
                  },
                  {
                    value: productionQuantities.scrap,
                    className: "bg-red-500"
                  }
                ]}
              />
            )}
            {steps.length > 0 && (
              <AssemblyCount
                label={<Trans>Steps</Trans>}
                done={doneCount}
                total={steps.length}
              />
            )}
          </AssemblyProgress>

          {isMultiQuantity && (
            <AssemblyUnitNavigator
              units={units}
              // No unit held: none is marked as the one being worked.
              currentUnitIndex={noUnitHeld ? -1 : currentUnitIndex}
              maxNavigableIndex={maxNavigableUnitIndex}
              title={
                isTracked ? (
                  requiresBatchTracking ? (
                    <Trans>Batch</Trans>
                  ) : (
                    <Trans>S/N</Trans>
                  )
                ) : (
                  <Trans>Units</Trans>
                )
              }
              labelByEntity={requiresSerialTracking}
              // Print the current unit's serial/lot label. Only tracked units have
              // an entity to print; untracked builds have nothing to label.
              headerAction={
                isTracked && workEntity?.id ? (
                  <PrintButton
                    isIcon
                    variant="ghost"
                    size="lg"
                    sourceDocument="Entity"
                    sourceDocumentId={workEntity.id}
                    locationId={locationId}
                    context="workCenter"
                    workCenterId={operation?.workCenterId ?? undefined}
                    fileRoutes={{
                      pdf: path.to.file.trackedEntityLabelPdf,
                      zpl: path.to.file.trackedEntityLabelZpl
                    }}
                  />
                ) : null
              }
              unitHasBadResult={unitHasBadResult}
              unitIsRecorded={unitIsRecorded}
              onSelectUnit={goToUnit}
            />
          )}

          <AssemblyContainment actions={nonConformanceActions} />

          {operation && (
            <AssemblyStatus>
              {operation.jobReadableId && (
                <AssemblyStatusRow
                  label={<Trans>Job</Trans>}
                  value={operation.jobReadableId}
                  mono
                />
              )}
              {operation.description && (
                <AssemblyStatusRow
                  label={<Trans>Operation</Trans>}
                  value={operation.description}
                />
              )}
              <AssemblyStatusRow
                label={<Trans>Status</Trans>}
                value={
                  operation.jobStatus === "Paused"
                    ? "Paused"
                    : (operation.operationStatus ?? "—")
                }
              />
              {methodVersion && (
                <AssemblyStatusRow
                  label={<Trans>Method</Trans>}
                  value={formatMethodVersion(methodVersion)}
                />
              )}
              <AssemblyStatusRow
                label={<Trans>Duration</Trans>}
                value={formatDurationMilliseconds(operation.duration ?? 0, {
                  style: "short"
                })}
              />
              <AssemblyStatusRow
                label={<Trans>Deadline</Trans>}
                value={operation.jobDeadlineType ?? "—"}
              />
            </AssemblyStatus>
          )}
        </AssemblyJobPanel>

        {/* ── MAIN: tabbed — details (image + step) · model · chat ── */}
        <AssemblyMain>
          <AssemblyTabs label={t`Assembly view`}>
            <AssemblyTab
              active={tab === "details"}
              onClick={() => setTab("details")}
            >
              <Trans>Details</Trans>
            </AssemblyTab>
            {modelPath ? (
              <AssemblyTab
                active={tab === "model"}
                onClick={() => setTab("model")}
              >
                <Trans>Model</Trans>
              </AssemblyTab>
            ) : null}
            <AssemblyTab active={tab === "chat"} onClick={() => setTab("chat")}>
              <span className="flex items-center gap-1.5">
                <Trans>Notes</Trans>
                {notes.messages.length > 0 && (
                  <Count count={notes.messages.length} />
                )}
              </span>
            </AssemblyTab>
          </AssemblyTabs>

          {tab === "model" && modelPath ? (
            <div className="min-h-0 flex-1">
              <ModelPreview
                key={`model-${modelPath}`}
                glbUrl={optimizedModelPreviewUrl(modelPath)}
                rawUrl={`/file/preview/private/${modelPath}`}
                mode={mode}
                className="rounded-none"
              />
            </div>
          ) : tab === "chat" && operation ? (
            <div className="min-h-0 flex-1 overflow-hidden">
              <OperationChat
                operation={operation as unknown as OperationWithDetails}
                notes={notes}
              />
            </div>
          ) : (
            <AssemblyDetails>
              {renderPhoneContext()}
              <AssemblyReference
                selected={selected}
                onSelect={setSelected}
                slides={referenceSlides}
                finishedImage={assemblyImage}
                // Animated instruction playback pinned to the operator's current
                // step. The player owns orbit/zoom; replay via the step's motion.
                playback={
                  playbackAvailable && assemblyPlayback
                    ? () => (
                        <AssemblyPlayer
                          glbUrl={getPrivateUrl(assemblyPlayback.glbPath)}
                          graphUrl={getPrivateUrl(assemblyPlayback.graphPath)}
                          steps={viewerSteps}
                          scopeStepIds={scopeStepIds}
                          isolationLabel={isolationLabel}
                          carryInLabel={carryInLabel}
                          activeStepIndex={playbackIndex ?? 0}
                          playStepNonce={currentStep}
                          autoPlay
                          loop
                          readOnly
                          // The step's name and description show below the player.
                          hideCaption
                          mode={mode}
                          className="h-full"
                        />
                      )
                    : null
                }
                renderModel={(slide, index) => {
                  const media = slideMedia[index];
                  return (
                    <ModelPreview
                      key={`slide-model-${slide.url}`}
                      glbUrl={media?.kind === "model" ? media.glbUrl : null}
                      rawUrl={media?.kind === "model" ? media.rawUrl : null}
                      mode={mode}
                      className="h-full w-full rounded-lg"
                    />
                  );
                }}
                toolNameById={toolNameById}
                showPins={showPins}
                onShowPinsChange={setShowPins}
                onOpenImage={imageViewer.onOpen}
              />
              <AssemblyCurrentStep
                step={step ?? null}
                number={currentStep + 1}
                done={step ? isStepDone(step) : false}
                bad={step ? isStepBadResult(step) : false}
                value={currentStepValue}
              />
            </AssemblyDetails>
          )}
        </AssemblyMain>

        {/* ── SIDEBAR: materials, tools, NCRs, parameters ── */}
        <AssemblySidebar
          footer={
            // Tracked parts of this step must be scanned before it completes;
            // Skip is the escape hatch when the operator can't finish it.
            <AssemblyStepActions
              ref={primaryStepActionContainerRef}
              pendingScans={
                step && !isStepDone(step) ? pendingScanMaterials.length : 0
              }
              isLastStep={isLastStep}
              onSkip={() => goToStep(currentStep + 1)}
            >
              {step ? (
                <StepCompleteAction
                  step={step}
                  activeIndex={activeIndex}
                  unitId={navigatesByEntity ? workEntity?.id : undefined}
                  done={isStepDone(step)}
                  disabled={hasPendingScans || abilityBlocked || writesBlocked}
                  actionRef={primaryStepActionRef}
                  onScrap={scrapModal.onOpen}
                  onQualityIssue={qualityModal.onOpen}
                />
              ) : null}
            </AssemblyStepActions>
          }
        >
          {/* This step's parts and the general ones. Each part shows once, with
              its quantity for the unit, so a requirement is never counted twice. */}
          <AssemblySection
            title={<Trans>Parts</Trans>}
            scrollable={visibleMaterialsWithState.length > 0}
            action={
              <IconButton
                aria-label={t`Issue another material`}
                variant="ghost"
                size="lg"
                icon={<LuCirclePlus />}
                isDisabled={abilityBlocked || issueDialogBlocked}
                onClick={() => {
                  // Clear any per-row selection so the modal opens in
                  // "pick any item" mode → issue a part not on the BOM.
                  setSelectedMaterial(null);
                  issueModal.onOpen();
                }}
              />
            }
          >
            {visibleMaterialsWithState.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {visibleMaterialsWithState.map(
                  ({ m, stepNumbers, issuedIsPerUnit, issuedOverride }, i) => (
                    <AssemblyPartRow
                      key={m.id ?? i}
                      part={m}
                      usedHere={stepNumbers.includes(currentStep + 1)}
                      unitIndex={activeIndex}
                      issuedIsPerUnit={issuedIsPerUnit}
                      issuedOverride={issuedOverride}
                      badges={
                        <>
                          <MaterialSource material={m} size="compact" />
                          <ShortStockBadge
                            material={m}
                            className="min-h-5 px-2 text-xs"
                          />
                        </>
                      }
                      onIssue={
                        abilityBlocked || issueDialogBlocked
                          ? undefined
                          : () => {
                              setSelectedMaterial(m);
                              issueModal.onOpen();
                            }
                      }
                      onScrap={
                        abilityBlocked || m.methodType !== "Pull from Inventory"
                          ? undefined
                          : () => scrapParts.open(m.id)
                      }
                    />
                  )
                )}
              </div>
            ) : (
              <div className="flex flex-col items-start gap-2">
                <p className="text-xs text-muted-foreground">
                  <Trans>No materials assigned</Trans>
                </p>
                <Button
                  variant="secondary"
                  leftIcon={<LuPackageX />}
                  isDisabled={abilityBlocked}
                  onClick={() => scrapParts.open()}
                >
                  <Trans>Scrap parts</Trans>
                </Button>
              </div>
            )}
          </AssemblySection>

          {stepTools.length > 0 && (
            <AssemblySection title={<Trans>Tools</Trans>} scrollable>
              <div className="flex flex-col gap-1.5">
                {stepTools.map((tool, i) => (
                  <AssemblyToolRow
                    key={tool.item?.id ?? i}
                    name={tool.item?.name}
                    readableId={tool.item?.readableId}
                    quantity={tool.quantity}
                    // The shown picture's pins that point at this tool.
                    pins={
                      tool.item?.id
                        ? pinSeqByToolId.get(tool.item.id)
                        : undefined
                    }
                  />
                ))}
              </div>
            </AssemblySection>
          )}

          {ncrs.length > 0 && (
            <AssemblySection title={<Trans>Open NCRs</Trans>}>
              {ncrs.map((ncr, i) => {
                const nc = ncr.nonConformance;
                const isClosed = nc?.status === "Closed";
                const readableId = nc?.nonConformanceId ?? ncr.nonConformanceId;
                return (
                  <div key={readableId ?? i} className="py-1">
                    <Status color={isClosed ? "green" : "red"}>
                      {readableId}
                    </Status>
                  </div>
                );
              })}
            </AssemblySection>
          )}

          {parameters.length > 0 ? (
            <AssemblySection title={<Trans>Parameters</Trans>}>
              {parameters.map((p, i) => (
                <AssemblyParameterRow
                  key={p.id ?? p.key ?? i}
                  name={p.key}
                  value={p.value}
                />
              ))}
            </AssemblySection>
          ) : null}
        </AssemblySidebar>
      </AssemblyBody>

      {/* Phones: the completing action in thumb reach. */}
      {operation ? (
        <AssemblyBottomBar ref={bottomBarRef}>
          {canPickUnit ? (
            <Button
              size="lg"
              leftIcon={<LuBarcode />}
              onClick={workUnit.askForUnit}
              className="h-12 flex-1"
            >
              <Trans>Select a unit</Trans>
            </Button>
          ) : (
            <Button
              size="lg"
              leftIcon={<LuCheck />}
              isDisabled={abilityBlocked || writesBlocked}
              onClick={completeModal.onOpen}
              className="h-12 flex-1"
            >
              <Trans>Complete</Trans>
            </Button>
          )}
        </AssemblyBottomBar>
      ) : null}

      <IssueMaterialModal
        open={issueModal.isOpen}
        operationId={operationId}
        // Assembly builds one unit at a time: each scan issues one unit's
        // worth (issuePerUnit), so the pick order can never be attributed
        // to the unit on screen — never pre-select tracked entities; the
        // operator scans what goes into THIS unit.
        allowPrefill={false}
        issuePerUnit
        expiredEntityPolicy={expiredEntityPolicy}
        locationId={locationId}
        workCenterId={operation?.workCenterId ?? undefined}
        material={selectedMaterial ?? undefined}
        // Untracked parents have no unit-axis entity, but tracked child
        // consumes still need a genealogy parent — fall back to the make
        // method's seed entity, same as the operation view.
        parentId={
          reviewEntity?.id ??
          (navigatesByEntity ? undefined : trackedEntities[0]?.id) ??
          ""
        }
        issueBlocked={writesBlocked}
        parentOnHold={shownUnitHolds.length > 0}
        parentIdIsSerialized={requiresSerialTracking}
        // Stamp the current step + 1-based unit onto the consume so issued
        // quantities can be attributed per-unit even for a batch parent (where
        // all units share one lot). See the loader's batch attribution.
        jobOperationStepId={step?.id}
        unitNumber={activeIndex + 1}
        trackedInputs={materials?.trackedInputs ?? []}
        onClose={issueModal.onClose}
      />

      <QualityIssueModal
        operationId={operationId}
        trackedEntityId={isTracked ? reviewEntity?.id : undefined}
        isOpen={qualityModal.isOpen}
        onClose={qualityModal.onClose}
      />

      {scrapParts.modal}
      <NeedMaterialModal
        operationId={operationId}
        isOpen={needMaterialModal.isOpen}
        onClose={needMaterialModal.onClose}
      />

      {operation && !writesBlocked && completeModal.openCount > 0 && (
        <QuantityModal
          key={`complete-${completeModal.openCount}`}
          open={completeModal.isOpen}
          type="complete"
          operation={operation as unknown as OperationWithDetails}
          materials={(materials?.materials ?? []) as JobMaterial[]}
          parentIsSerial={requiresSerialTracking}
          parentIsBatch={requiresBatchTracking}
          trackedEntityId={workEntity?.id ?? ""}
          trackedEntityReadableId={workEntity?.readableId ?? undefined}
          setupProductionEvent={openByType("Setup")}
          laborProductionEvent={openByType("Labor")}
          machineProductionEvent={openByType("Machine")}
          allStepsRecorded={allStepsRecorded}
          isFirstOpenOperation={isFirstOpenOperation}
          requireTrackedMaterialsIssued={requireTrackedMaterialsIssued}
          onClose={completeModal.onClose}
        />
      )}

      {operation && scrapModal.openCount > 0 && (
        <QuantityModal
          key={`scrap-${scrapModal.openCount}`}
          open={scrapModal.isOpen}
          type="scrap"
          operation={operation as unknown as OperationWithDetails}
          parentIsSerial={requiresSerialTracking}
          parentIsBatch={requiresBatchTracking}
          trackedEntityId={workEntity?.id ?? ""}
          trackedEntityReadableId={workEntity?.readableId ?? undefined}
          setupProductionEvent={openByType("Setup")}
          laborProductionEvent={openByType("Labor")}
          machineProductionEvent={openByType("Machine")}
          onClose={scrapModal.onClose}
        />
      )}

      {operation && finishModal.openCount > 0 && (
        <QuantityModal
          key={`finish-${finishModal.openCount}`}
          open={finishModal.isOpen}
          type="finish"
          operation={operation as unknown as OperationWithDetails}
          parentIsSerial={requiresSerialTracking}
          parentIsBatch={requiresBatchTracking}
          trackedEntityId={workEntity?.id ?? ""}
          setupProductionEvent={openByType("Setup")}
          laborProductionEvent={openByType("Labor")}
          machineProductionEvent={openByType("Machine")}
          allStepsRecorded={allStepsRecorded}
          onClose={finishModal.onClose}
        />
      )}

      {operation && jobId && reworkModal.openCount > 0 && (
        <ReworkModal
          key={`rework-${reworkModal.openCount}`}
          operation={operation as unknown as OperationWithDetails}
          jobId={jobId}
          isOpen={reworkModal.isOpen}
          onClose={reworkModal.onClose}
          unitHolds={unitHolds}
          trackedEntities={trackedEntities as never}
          parentIsSerial={requiresSerialTracking}
          parentIsBatch={requiresBatchTracking}
        />
      )}

      {workCenter && (
        <MaintenanceDispatch
          workCenter={workCenter}
          isOpen={maintenanceModal.isOpen}
          onClose={maintenanceModal.onClose}
        />
      )}

      <SerialSelectorModal
        open={workUnit.pickerOpen}
        availableEntities={workUnit.openUnits as never}
        onHoldEntities={workUnit.onHoldUnits as never}
        unitHolds={unitHolds}
        onClose={workUnit.closePicker}
        onCancel={workUnit.closePicker}
        onSelect={(entity) => workUnit.pick(entity.id)}
      />

      <BottomSheet
        open={actionsSheet.isOpen}
        onOpenChange={(open) => {
          if (!open) actionsSheet.onClose();
        }}
      >
        <BottomSheetContent className="mx-auto max-w-md">
          <BottomSheetBody>
            <div className="flex flex-col gap-2 pb-2">
              <AssemblyActionSheetButton
                icon={<LuTrash className="size-4 shrink-0" />}
                label="Scrap"
                disabled={abilityBlocked || writesBlocked}
                onClick={() => {
                  actionsSheet.onClose();
                  scrapModal.onOpen();
                }}
              />
              <AssemblyActionSheetButton
                icon={<LuGitPullRequest className="size-4 shrink-0" />}
                label="Rework"
                disabled={abilityBlocked || writesBlocked}
                onClick={() => {
                  actionsSheet.onClose();
                  reworkModal.onOpen();
                }}
              />
              <AssemblyActionSheetButton
                icon={<LuCheck className="size-4 shrink-0" />}
                label="Mark as Done"
                disabled={abilityBlocked}
                onClick={() => {
                  actionsSheet.onClose();
                  finishModal.onOpen();
                }}
              />
              {workCenter && !workCenter.isBlocked ? (
                <AssemblyActionSheetButton
                  icon={<LuWrench className="size-4 shrink-0" />}
                  label="Maintenance"
                  onClick={() => {
                    actionsSheet.onClose();
                    maintenanceModal.onOpen();
                  }}
                />
              ) : null}
              <AssemblyActionSheetButton
                icon={<LuFlag className="size-4 shrink-0" />}
                label="Quality Issue"
                onClick={() => {
                  actionsSheet.onClose();
                  qualityModal.onOpen();
                }}
              />
              <AssemblyActionSheetButton
                icon={<LuPackageX className="size-4 shrink-0" />}
                label={t`Scrap parts`}
                disabled={abilityBlocked}
                onClick={() => {
                  actionsSheet.onClose();
                  scrapParts.open();
                }}
              />
              <AssemblyActionSheetButton
                icon={<LuPackageSearch className="size-4 shrink-0" />}
                label={t`Need material`}
                onClick={() => {
                  actionsSheet.onClose();
                  needMaterialModal.onOpen();
                }}
              />
              {/* Manager-only override: record every remaining step for this unit at once.
                  Shown only with Jobs at Full (the pinned operator's, on a console), and only when
                  there are unrecorded steps left. */}
              {canOverrideComplete &&
                steps.length > 0 &&
                doneCount < steps.length && (
                  <AssemblyActionSheetButton
                    icon={<LuListChecks className="size-4 shrink-0" />}
                    label="Complete all steps"
                    disabled={abilityBlocked || writesBlocked}
                    onClick={() => {
                      actionsSheet.onClose();
                      completeAllModal.onOpen();
                    }}
                  />
                )}
            </div>
          </BottomSheetBody>
        </BottomSheetContent>
      </BottomSheet>

      <Modal
        open={completeAllModal.isOpen}
        onOpenChange={(open) => {
          if (!open) completeAllModal.onClose();
        }}
      >
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>
            <ModalTitle>Complete all steps?</ModalTitle>
          </ModalHeader>
          <ModalBody>
            <p className="text-sm text-muted-foreground">
              This records the{" "}
              <span className="font-semibold text-foreground">
                {steps.length - doneCount}
              </span>{" "}
              remaining step(s) as complete for{" "}
              <span className="font-semibold text-foreground">
                Unit {currentUnitIndex + 1}
              </span>{" "}
              without capturing their values. This is a manager override; each
              step can still be undone individually.
            </p>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={completeAllModal.onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              isLoading={completeAllFetcher.state !== "idle"}
              onClick={() => {
                const fd = new FormData();
                fd.append("operationId", operationId);
                fd.append("index", String(activeIndex));
                if (navigatesByEntity && workEntity?.id)
                  fd.append("trackedEntityId", workEntity.id);
                completeAllFetcher.submit(fd, {
                  method: "post",
                  action: path.to.completeAllSteps
                });
                completeAllModal.onClose();
              }}
            >
              Complete all
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <ImageZoomViewer
        open={imageViewer.isOpen}
        src={mainImage}
        caption={selectedCaption}
        annotations={selectedAnnotations}
        toolNameById={toolNameById}
        onClose={imageViewer.onClose}
      />

      {/* Only auto-start when the operation actually has a timer to track (a configured
          Setup/Labor/Machine duration). With no work types there's nothing to time, so we
          don't start a stray Labor event. Mounted whatever the blocks, so a block that
          clears later never starts a timer. */}
      {operation && workTypes.length > 0 && (
        <AutoTimer
          operationId={operationId}
          enabled={
            autoStartOperationTimer && !abilityBlocked && !maintenanceBlock
          }
          workType={headerWorkTypes[0]}
          workCenterId={operation.workCenterId ?? undefined}
          openEvent={
            clockedInEvent(events, headerWorkTypes[0], user.id) ??
            openEventForWorkType(headerWorkTypes[0])
          }
          trackedEntityId={isTracked ? workEntity?.id : undefined}
          unitIndex={activeIndex}
        />
      )}
    </AssemblyScreen>
  );
}

// Passive operation timer (opt-in). Auto-starts the operator's production event when the
// assembly view opens (so it isn't forgotten). It never auto-ends ("clocks out") a timer —
// stopping is always a manual action via the header pause button. Drives off the loader's
// `openEvent`, which the assembly realtime channel keeps fresh after each Start.
function AutoTimer({
  operationId,
  enabled,
  workType,
  workCenterId,
  openEvent,
  trackedEntityId,
  unitIndex
}: {
  operationId: string;
  enabled: boolean;
  workType: "Setup" | "Labor" | "Machine";
  workCenterId?: string;
  openEvent: { id: string; startTime: string } | null;
  trackedEntityId?: string;
  unitIndex?: number;
}) {
  const fetcher = useFetcher();
  const startedRef = useRef(false);

  const busy = fetcher.state !== "idle";
  const running = !!openEvent;

  // Decided once, when the view opens: a later change of `enabled` never starts it.
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    if (!enabled || running || busy) return;
    const fd = new FormData();
    fd.set("jobOperationId", operationId);
    fd.set("type", workType);
    fd.set("action", "Start");
    fd.set("exclusive", "true");
    if (workCenterId) fd.set("workCenterId", workCenterId);
    if (trackedEntityId) fd.set("trackedEntityId", trackedEntityId);
    if (typeof unitIndex === "number") fd.set("unitIndex", String(unitIndex));
    fetcher.submit(fd, { method: "post", action: path.to.productionEvent });
    // oxlint-disable-next-line react/exhaustive-deps -- one-shot on open
  }, []);

  return null;
}

function TimerControl({
  operation,
  events,
  openEvent,
  workType,
  trackedEntityId,
  unitIndex,
  startDisabled = false
}: {
  operation: Operation;
  events: ProductionEvent[];
  openEvent: { id: string; startTime: string } | null;
  workType: "Setup" | "Labor" | "Machine";
  trackedEntityId?: string;
  unitIndex?: number;
  // Starting is refused (ability policy Block); a running timer can still be
  // paused.
  startDisabled?: boolean;
}) {
  const { t } = useLingui();
  const fetcher = useFetcher();
  const user = useUser();
  const workTypeLabels = {
    Setup: t`Setup`,
    Labor: t`Labor`,
    Machine: t`Machine`
  } as const;
  const elapsedId = useId();

  // Optimistic state: the moment Start/End is submitted, flip immediately
  // instead of waiting for the (slow) post-production-event round-trip. This
  // stops the clock the instant you press pause — no lingering "spinning"
  // while the timer keeps climbing.
  const pendingAction = fetcher.formData?.get("action");
  const active =
    pendingAction === "Start"
      ? true
      : pendingAction === "End"
        ? false
        : !!openEvent;

  // A disabled button drops focus to the page: when the press settles, put
  // focus back on the button the user pressed.
  const timerButtonRef = useRef<HTMLButtonElement>(null);
  const refocusTimer = useRef(false);
  const isTimerBusy = fetcher.state !== "idle";
  useEffect(() => {
    if (isTimerBusy || !refocusTimer.current) return;
    refocusTimer.current = false;
    if (!document.activeElement || document.activeElement === document.body) {
      timerButtonRef.current?.focus();
    }
  }, [isTimerBusy]);

  // Freeze the clock while a stop is in flight; otherwise tick live. The button shows this operator's own time.
  const elapsed = useWorkTypeElapsed({
    events,
    workType,
    openEvent,
    employeeId: user.id,
    frozen: pendingAction === "End"
  });

  return (
    // The entire time display is the start/stop trigger — a big, obvious tap
    // target on the shop floor beats a small icon button.
    <fetcher.Form
      method="post"
      action={path.to.productionEvent}
      className="h-full shrink-0"
    >
      <input type="hidden" name="jobOperationId" value={operation.id} />
      <input type="hidden" name="type" value={workType} />
      {/* Single-phase clocking: starting this type ends any other open type. */}
      <input type="hidden" name="exclusive" value="true" />
      <input type="hidden" name="action" value={openEvent ? "End" : "Start"} />
      {operation.workCenterId ? (
        <input
          type="hidden"
          name="workCenterId"
          value={operation.workCenterId}
        />
      ) : null}
      {openEvent ? (
        <input type="hidden" name="id" value={openEvent.id} />
      ) : null}
      {trackedEntityId ? (
        <input type="hidden" name="trackedEntityId" value={trackedEntityId} />
      ) : null}
      {typeof unitIndex === "number" ? (
        <input type="hidden" name="unitIndex" value={unitIndex} />
      ) : null}
      <AssemblyTimerButton
        buttonRef={timerButtonRef}
        workTypeLabel={workTypeLabels[workType]}
        active={active}
        elapsedMs={elapsed}
        elapsedId={elapsedId}
        // Disabled while the press is in flight, so a second press can't post
        // again; the effect above gives focus back once it settles.
        disabled={isTimerBusy || (startDisabled && !openEvent)}
        onClick={() => {
          refocusTimer.current =
            document.activeElement === timerButtonRef.current;
        }}
      />
    </fetcher.Form>
  );
}

// ── Per-step completion action ──────────────────────────────────────────────

function StepCompleteAction({
  step,
  activeIndex,
  unitId,
  done,
  disabled = false,
  actionRef,
  onScrap,
  onQualityIssue
}: {
  step: Step;
  activeIndex: number;
  /** The serial unit the record is for; the server keys the record by it. */
  unitId?: string;
  done: boolean;
  // Offered by the correction prompt past a correction's attempt limit.
  onScrap?: () => void;
  onQualityIssue?: () => void;
  // Soft gate: the step's tracked parts aren't fully issued for this unit, so
  // block completion (Mark done / Record) until they're scanned. Skip bypasses.
  disabled?: boolean;
  // Written every render with the primary action so the parent's Space/Enter
  // shortcut fires the same thing the button would.
  actionRef?: { current: (() => void) | null };
}) {
  const fetcher = useFetcher();
  const user = useUser();
  const busy = fetcher.state !== "idle";
  const recordModal = useDisclosure();
  const photoCountLabel = usePhotoCountLabel();

  const record = (step.jobOperationStepRecord ?? []).find(
    (r) => r.index === activeIndex
  );
  // A record can only be undone by whoever created it (the delete RPC filters
  // by createdBy) — mirror the operation view and disable undo otherwise.
  const canUndo = !!record && record.createdBy === user.id;

  const type = step.type ?? "Task";

  // Undo: delete the record so step can be re-done
  function handleUndo() {
    if (!record) return;
    fetcher.submit(null, {
      method: "post",
      action: path.to.recordDelete(record.id)
    });
  }

  // Quick-complete a Task step (no captured value — matches the operation view).
  function markTaskDone() {
    const fd = new FormData();
    fd.append("jobOperationStepId", step.id);
    fd.append("index", String(activeIndex));
    if (unitId) fd.append("trackedEntityId", unitId);
    fd.append("booleanValue", "true");
    fetcher.submit(fd, { method: "post", action: path.to.record });
  }

  // No dep array: re-assign every render so the shortcut always sees the
  // freshest closure; cleared on unmount so a stale action can't fire.
  useEffect(() => {
    if (!actionRef) return;
    if (done || disabled || busy) {
      actionRef.current = null;
    } else if (type === "Task") {
      actionRef.current = markTaskDone;
    } else {
      actionRef.current = recordModal.onOpen;
    }
    return () => {
      actionRef.current = null;
    };
  });

  // The value itself shows beside the step's Done badge, so the box stays
  // one line, the height of Skip.
  if (done && record) {
    return (
      <AssemblyStepDone
        recordedValue={!!recordedStepValue(step, record, photoCountLabel)}
        canUndo={canUndo}
        busy={busy}
        onUndo={handleUndo}
      />
    );
  }

  // Task → quick "Mark done" submit. Every other type (Value, Measurement,
  // Checkbox, List, Person, Timestamp, File, Inspection) opens the shared
  // RecordModal — same component the operation view uses (incl. file upload).
  if (type === "Task") {
    return (
      <AssemblyStepPrimary
        task
        busy={busy}
        disabled={disabled}
        onClick={markTaskDone}
      />
    );
  }

  return (
    <>
      <AssemblyStepPrimary
        task={false}
        disabled={disabled}
        onClick={recordModal.onOpen}
      />
      <RecordModal
        open={recordModal.isOpen}
        attribute={step as unknown as JobOperationStep}
        activeStep={activeIndex}
        unitId={unitId}
        onClose={recordModal.onClose}
        onScrap={onScrap}
        onQualityIssue={onQualityIssue}
      />
    </>
  );
}

// ── Cumulative production event timer ───────────────────────────────────────

// The Setup/Labor/Machine timer rows. Isolated into its own component so the
// per-second `useEventTotals` tick re-renders ONLY these rows — not the
// entire AssemblyView. A whole-view re-render every second was resetting an open
// RecordModal's react-aria number input back to its default while the operator
// was mid-edit (the "measurement keeps going to 0" bug).
function TimeRows({
  events,
  setupDuration,
  laborDuration,
  machineDuration
}: {
  events: ProductionEvent[];
  setupDuration: number;
  laborDuration: number;
  machineDuration: number;
}) {
  const progress = useEventTotals(events);
  // A work type is "running" when it has an open (un-ended) event. Control lives
  // in the header clock buttons now; these rows are a live read-out.
  const isRunning = (type: "Setup" | "Labor" | "Machine") =>
    events.some((e) => e.type === type && !e.endTime);
  return (
    <AssemblyTimerRows
      planned={{
        Setup: setupDuration,
        Labor: laborDuration,
        Machine: machineDuration
      }}
      elapsed={{
        Setup: progress.setup,
        Labor: progress.labor,
        Machine: progress.machine
      }}
      running={isRunning}
    />
  );
}
