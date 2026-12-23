// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  BottomSheet,
  BottomSheetBody,
  BottomSheetContent,
  Button,
  Count,
  cn,
  IconButton,
  ImageZoomViewer,
  Status
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { Fragment, type ReactNode, type Ref, useState } from "react";
import {
  LuBarcode,
  LuCheck,
  LuCirclePlus,
  LuEllipsisVertical,
  LuFlag,
  LuGitPullRequest,
  LuHistory,
  LuListChecks,
  LuPackageSearch,
  LuPackageX,
  LuTrash,
  LuTriangleAlert,
  LuWrench
} from "react-icons/lu";
import type { AssemblyBarItem } from "../../assembly";
import type { TimedEvent } from "../../eventTime";
import type { RenderMention } from "../MentionLinks";
import {
  completeButtonClass,
  ScreenAppBar,
  ScreenHeader,
  ScreenHeaderAction
} from "../ScreenHeader";
import { TimeBudget } from "../TimeBudget";
import {
  AssemblyActionSheetButton,
  AssemblyTab,
  AssemblyTabs
} from "./AssemblyControls";
import {
  type AssemblyContainmentAction,
  AssemblyContainment,
  AssemblyCount,
  AssemblyProgress,
  type AssemblyUnit,
  AssemblyUnitNavigator
} from "./AssemblyJob";
import {
  AssemblyKitPartRow,
  type AssemblyPart,
  AssemblyParameterRow,
  AssemblyPartRow,
  AssemblySection,
  AssemblyToolRow
} from "./AssemblyParts";
import {
  AssemblyReference,
  type AssemblySlide,
  referenceAnnotations,
  type SlideAnnotation,
  referenceImage,
  useAssemblyReference
} from "./AssemblyReference";
import {
  AssemblyBody,
  AssemblyBottomBar,
  AssemblyDetails,
  AssemblyJobPanel,
  AssemblyMain,
  AssemblyPhoneContext,
  AssemblyScreen,
  AssemblySidebar
} from "./AssemblyScreen";
import { AssemblyCurrentStep, AssemblyStepActions } from "./AssemblyStep";
import {
  type AssemblyBarStep,
  type AssemblyStepFilter,
  AssemblyStepsBar,
  AssemblyStepsBarUnitPager,
  type SubAssemblyLabel
} from "./AssemblyStepsBar";

export type AssemblyWorkType = "Setup" | "Labor" | "Machine";

/** Which chrome a timer is drawn in: the `op-md` header or the phone app bar. */
export type AssemblyTimerChrome = "header" | "appBar";

/** An action of the problem or more sheet: shown when given. */
export type AssemblyRunAction = { onSelect: () => void; disabled?: boolean };

/** A part of the step on screen, as its row reads it. */
export type AssemblyRunPart = {
  key: string;
  part: AssemblyPart;
  /** Linked to the step on screen: the card is outlined. */
  usedHere: boolean;
  issuedIsPerUnit?: boolean;
  issuedOverride?: number;
  /** The host's badges first in the row: where it comes from, short stock. */
  badges?: ReactNode;
  onIssue?: () => void;
  onScrap?: () => void;
};

/**
 * A part the step on screen uses from a kit issued at an earlier operation.
 * Shown for reference only: it has no issue state and never holds the step.
 */
export type AssemblyRunKitPart = {
  key: string;
  name?: string | null;
  readableId?: string | null;
  /** Per unit of the parent at this step. */
  quantity: number;
  kitReadableId: string;
  /** The order of the operation the kit is issued at. */
  kitOperationOrder?: number | null;
  /** The units the shown work covers. From 2 the row also shows their total. */
  units?: number;
};

/** A tool of the step on screen. `itemId` ties it to the picture's pins. */
export type AssemblyRunTool = {
  key: string;
  itemId?: string | null;
  name?: string | null;
  readableId?: string | null;
  quantity: number;
};

/** The units of a multi-unit build: the job panel's list and the steps bar's pager. */
export type AssemblyRunUnits = {
  list: readonly AssemblyUnit[];
  /** The unit on screen, by its place in `list`. */
  current: number;
  /** No unit is held: none is marked as the one being worked. */
  noneHeld?: boolean;
  /** No unit's records are shown: the pager says so. */
  noneShown?: boolean;
  /** The last unit that can be opened (a serial build mints one at a time). */
  maxIndex: number;
  /** "S/N", "Batch" or "Units". */
  title: ReactNode;
  /** List units by their serial. */
  labelByEntity: boolean;
  /** Beside the list's pager: printing the unit's label. */
  headerAction?: ReactNode;
  /** Units completed, reworked and scrapped, against `total`. */
  completed: number;
  rework: number;
  scrap: number;
  total: number;
  hasBadResult: (index: number) => boolean;
  isRecorded: (index: number) => boolean;
  onGoTo: (index: number) => void;
};

export type AssemblyRunProps = {
  /**
   * Set by a host that knows the device (the MES): only that chrome mounts,
   * so the timers' forms exist once on the page. Undefined (the ERP's device
   * frame): both mount and the `op-*` variants show one.
   */
  phone?: boolean;
  /** The screen's height: `h-dvh` on the MES, the frame's in the ERP. */
  className?: string;

  /** The job, or the item when there is none. */
  title: ReactNode;
  /** Under the title in the `op-md` header: item, method version, operation. */
  subtitle?: ReactNode;
  /** Under the title in the phone app bar: where Back goes. */
  appBarSubtitle?: ReactNode;
  /** Beside the title in the `op-md` header. */
  badges?: ReactNode;
  /** The header's first control (the MES sidebar trigger). */
  leading?: ReactNode;
  /** The header's way back: a `ScreenHeaderBack`. */
  back?: ReactNode;
  /** The app bar's way back: a `ScreenAppBarBack`. */
  appBarBack?: ReactNode;
  /** One timer per type, in this order. */
  workTypes: readonly AssemblyWorkType[];
  /** The host's timer for a type: a `ScreenHeaderTimer`, in its form on the MES. */
  renderTimer: (
    type: AssemblyWorkType,
    chrome: AssemblyTimerChrome
  ) => ReactNode;
  /** Finishes the build: the header's green action and the phone's bottom bar. None hides both. */
  onComplete?: () => void;
  completeDisabled?: boolean;
  /** A serial build at a later operation with no unit held: Select a unit. */
  onSelectUnit?: () => void;
  /** Where the bottom bar sits (the MES lifts its toasts above it). */
  bottomBarRef?: Ref<HTMLDivElement>;
  /** Warnings over the body: start gates, a unit on hold. */
  banners?: ReactNode;

  /** The problem sheet (Report problem) and the more sheet (⋮). */
  actions: {
    scrap?: AssemblyRunAction;
    rework?: AssemblyRunAction;
    scrapParts?: AssemblyRunAction;
    qualityIssue?: AssemblyRunAction;
    needMaterial?: AssemblyRunAction;
    maintenance?: AssemblyRunAction;
    markDone?: AssemblyRunAction;
    stepRecords?: AssemblyRunAction;
    completeAllSteps?: AssemblyRunAction;
  };

  /** Every step of the operation, as the steps bar reads it. */
  steps: readonly AssemblyBarStep[];
  /** The bar's entries: `assemblyBarItems`. */
  barItems: readonly AssemblyBarItem[];
  /** The step on screen, 0-based. */
  currentStep: number;
  onGoToStep: (index: number) => void;
  /** An instruction's sub-assemblies: the open one, its label, opening and closing. */
  subAssemblies?: {
    open: { headerId: string; indices: readonly number[] } | null;
    label: (headerId: string) => SubAssemblyLabel;
    onOpen: (headerId: string, indices: readonly number[]) => void;
    onClose: () => void;
  };
  /** The serial or lot on a one-unit build, in the steps bar. */
  unitBadge?: { tracking: "Serial" | "Batch"; label: string } | null;
  /** Time against standard in the steps bar. */
  timeBudget: {
    events: TimedEvent[];
    setupDuration: number;
    laborDuration: number;
    machineDuration: number;
  };
  /** A multi-unit build's units; null for one unit. */
  units?: AssemblyRunUnits | null;
  /** Containment actions from quality issues; those with notes show in the job panel. */
  containment?: readonly AssemblyContainmentAction[];
  /** Phones: the item, over the steps bar. */
  phoneItemId?: ReactNode;

  /** The Model tab's content; no Model tab without it. */
  model?: ReactNode;
  /** The Notes tab's content. */
  notes?: ReactNode;
  notesCount?: number;

  /** The step's reference media. */
  reference: {
    slides: readonly AssemblySlide[];
    /** The finished item's picture: the fallback when a step has no slide. */
    finishedImage: string | null;
    /** The animated playback of this step, when it has one. */
    playback?: (() => ReactNode) | null;
    /** The host's 3D viewer for a model slide. */
    renderModel?: (slide: AssemblySlide, index: number) => ReactNode;
  };
  /** The step on screen and its state for this unit. */
  step: {
    name?: string | null;
    type?: string | null;
    description?: unknown;
  } | null;
  stepDone: boolean;
  stepBad: boolean;
  /** The value recorded for this unit, as the operator reads it. */
  stepValue?: string | null;
  /** The card a part mention in the description opens. */
  renderMention?: RenderMention;
  /** Below the description: a result step's results. */
  stepResults?: ReactNode;
  /** The step's primary action: `AssemblyStepPrimary` or `AssemblyStepDone`. */
  stepAction?: ReactNode;
  /** Wraps `stepAction`: Space/Enter on it is the step shortcut's own key. */
  stepActionRef?: Ref<HTMLDivElement>;
  /** Tracked parts of the step still to scan for this unit. */
  pendingScans: number;

  /** The step's parts, and the unit they are issued to (0-based). */
  parts: readonly AssemblyRunPart[];
  /** The step's parts that came with a kit issued earlier: read only. */
  kitParts?: readonly AssemblyRunKitPart[];
  unitIndex: number;
  /** Issue a part that is not on the bill. */
  issueOther?: AssemblyRunAction;
  tools: readonly AssemblyRunTool[];
  ncrs?: readonly { id: string; readableId: string; closed: boolean }[];
  parameters: readonly { key: string; name: string; value: string }[];

  /** The host's dialogs and sheets. */
  children?: ReactNode;
};

const EMPTY_CONTAINMENT: readonly AssemblyContainmentAction[] = [];
const EMPTY_KIT_PARTS: readonly AssemblyRunKitPart[] = [];
const EMPTY_NCRS: NonNullable<AssemblyRunProps["ncrs"]> = [];

type RunTab = "details" | "model" | "chat";
type RunSheet = "problem" | "more";
type SheetAction = {
  key: string;
  icon: ReactNode;
  label: string;
  action: AssemblyRunAction;
};

function sheetAction(
  key: string,
  icon: ReactNode,
  label: string,
  action: AssemblyRunAction | undefined
): SheetAction | null {
  return action ? { key, icon, label, action } : null;
}

/** The problem and more sheets' entries: only the actions the host gave. */
function useSheetActions(actions: AssemblyRunProps["actions"]) {
  const { t } = useLingui();
  const icon = "size-4 shrink-0";
  const problem = [
    sheetAction("scrap", <LuTrash className={icon} />, t`Scrap`, actions.scrap),
    sheetAction(
      "rework",
      <LuGitPullRequest className={icon} />,
      t`Rework`,
      actions.rework
    ),
    sheetAction(
      "scrapParts",
      <LuPackageX className={icon} />,
      t`Scrap parts`,
      actions.scrapParts
    ),
    sheetAction(
      "qualityIssue",
      <LuFlag className={icon} />,
      t`Quality Issue`,
      actions.qualityIssue
    ),
    sheetAction(
      "needMaterial",
      <LuPackageSearch className={icon} />,
      t`Need material`,
      actions.needMaterial
    ),
    sheetAction(
      "maintenance",
      <LuWrench className={icon} />,
      t`Maintenance`,
      actions.maintenance
    )
  ].filter((a) => !!a);
  const more = [
    sheetAction(
      "markDone",
      <LuCheck className={icon} />,
      t`Mark as Done`,
      actions.markDone
    ),
    sheetAction(
      "stepRecords",
      <LuHistory className={icon} />,
      t`Step Records`,
      actions.stepRecords
    ),
    sheetAction(
      "completeAllSteps",
      <LuListChecks className={icon} />,
      t`Complete all steps`,
      actions.completeAllSteps
    )
  ].filter((a) => !!a);
  return { problem, more };
}

/**
 * Smart hotspots: a pin's toolId names the step's tool on hover, and each
 * tool shows the numbers of the pins that point at it.
 */
function toolPins(
  tools: readonly AssemblyRunTool[],
  annotations: readonly SlideAnnotation[]
) {
  const toolNameById = new Map<string, string>();
  for (const tool of tools) {
    if (tool.itemId && tool.name) toolNameById.set(tool.itemId, tool.name);
  }
  const pinsByToolId = new Map<string, number[]>();
  annotations.forEach((pin, i) => {
    if (!pin.toolId) return;
    pinsByToolId.set(pin.toolId, [
      ...(pinsByToolId.get(pin.toolId) ?? []),
      i + 1
    ]);
  });
  return { toolNameById, pinsByToolId };
}

/** The tab whose content shows: Model and Notes fall back to Instructions when the host gave none. */
function shownTab(tab: RunTab, run: AssemblyRunProps): RunTab {
  if (tab === "model" && run.model) return "model";
  if (tab === "chat" && run.notes) return "chat";
  return "details";
}

function RunTimers({
  run,
  chrome
}: {
  run: AssemblyRunProps;
  chrome: AssemblyTimerChrome;
}) {
  return (
    <>
      {run.workTypes.map((type) => (
        <Fragment key={type}>{run.renderTimer(type, chrome)}</Fragment>
      ))}
    </>
  );
}

function MoreButton({ onClick }: { onClick: () => void }) {
  const { t } = useLingui();
  return (
    <ScreenHeaderAction
      aria-label={t`More actions`}
      icon={<LuEllipsisVertical />}
      onClick={onClick}
    />
  );
}

/** The `op-md` header: the timers, the problem and more sheets, and the completing action. */
function RunHeader({
  run,
  hasMore,
  onOpenSheet
}: {
  run: AssemblyRunProps;
  hasMore: boolean;
  onOpenSheet: (sheet: RunSheet) => void;
}) {
  const { t } = useLingui();
  return (
    <ScreenHeader
      title={run.title}
      subtitle={run.subtitle}
      badges={run.badges}
      leading={run.leading}
      back={run.back}
      timers={<RunTimers run={run} chrome="header" />}
    >
      <ScreenHeaderAction
        // An icon beside ⋮: a secondary action, named for assistive tech.
        aria-label={t`Report problem`}
        title={t`Report problem`}
        icon={<LuTriangleAlert />}
        onClick={() => onOpenSheet("problem")}
      />
      {hasMore ? <MoreButton onClick={() => onOpenSheet("more")} /> : null}
      {run.onSelectUnit ? (
        <ScreenHeaderAction
          tone="primary"
          icon={<LuBarcode />}
          onClick={run.onSelectUnit}
        >
          <Trans>Select a unit</Trans>
        </ScreenHeaderAction>
      ) : null}
      {run.onComplete ? (
        <ScreenHeaderAction
          tone="complete"
          icon={<LuCheck />}
          disabled={run.completeDisabled ?? false}
          onClick={run.onComplete}
        >
          <Trans>Complete</Trans>
        </ScreenHeaderAction>
      ) : null}
    </ScreenHeader>
  );
}

function RunStepsBar({
  run,
  className,
  filter,
  onFilterChange
}: {
  run: AssemblyRunProps;
  className?: string;
  filter: AssemblyStepFilter;
  onFilterChange: (filter: AssemblyStepFilter) => void;
}) {
  const { t } = useLingui();
  const { units, unitBadge, subAssemblies } = run;
  return (
    <AssemblyStepsBar
      className={className}
      steps={run.steps}
      items={run.barItems}
      currentStep={run.currentStep}
      filter={filter}
      onFilterChange={onFilterChange}
      openSubAssembly={subAssemblies?.open ?? null}
      subAssembly={subAssemblies?.label}
      onGoToStep={run.onGoToStep}
      onOpenSubAssembly={subAssemblies?.onOpen}
      onCloseSubAssembly={subAssemblies?.onClose}
      // What a job panel would repeat, reduced to what nothing else shows:
      // the unit's serial and the time against standard.
      status={
        <>
          {!units && unitBadge ? (
            <span className="flex shrink-0 items-center gap-1.5 text-xs op-max-md:hidden">
              <Badge variant="secondary" className="font-mono text-[0.625rem]">
                {unitBadge.tracking === "Batch" ? t`Batch` : t`S/N`}
              </Badge>
              <span className="font-medium">{unitBadge.label}</span>
            </span>
          ) : null}
          <TimeBudget {...run.timeBudget} />
        </>
      }
      // Narrow screens hide the job panel's unit list: the bar pages units.
      trailing={
        units ? (
          <AssemblyStepsBarUnitPager
            index={units.current}
            noneSelected={!!units.noneShown}
            count={units.list.length}
            maxIndex={units.maxIndex}
            onGoToUnit={units.onGoTo}
          />
        ) : null
      }
    />
  );
}

/**
 * Phones: the item ID and the steps bar scroll with the Details content, and
 * sit over the tab content on Model and Notes. `op-md` keeps the bar above.
 */
function RunPhoneContext({
  run,
  filter,
  onFilterChange
}: {
  run: AssemblyRunProps;
  filter: AssemblyStepFilter;
  onFilterChange: (filter: AssemblyStepFilter) => void;
}) {
  return (
    <AssemblyPhoneContext
      itemId={run.phoneItemId}
      stepsBar={
        run.steps.length > 0 ? (
          <RunStepsBar
            run={run}
            className="border-b-0"
            filter={filter}
            onFilterChange={onFilterChange}
          />
        ) : null
      }
    />
  );
}

function RunUnits({ units }: { units: AssemblyRunUnits }) {
  return (
    <>
      <AssemblyProgress>
        <AssemblyCount
          label={<Trans>Quantity</Trans>}
          done={Math.min(units.completed, units.total)}
          total={units.total}
          segments={[
            {
              value: Math.min(units.completed, units.total),
              className: "bg-emerald-500"
            },
            { value: units.rework, className: "bg-yellow-500" },
            { value: units.scrap, className: "bg-red-500" }
          ]}
        />
      </AssemblyProgress>
      <AssemblyUnitNavigator
        units={units.list}
        currentUnitIndex={units.noneHeld ? -1 : units.current}
        maxNavigableIndex={units.maxIndex}
        title={units.title}
        labelByEntity={units.labelByEntity}
        headerAction={units.headerAction}
        unitHasBadResult={units.hasBadResult}
        unitIsRecorded={units.isRecorded}
        onSelectUnit={units.onGoTo}
      />
    </>
  );
}

/**
 * The job panel shows only what nothing else does: the units of a multi-unit
 * build and containment.
 */
function RunJobPanel({ run }: { run: AssemblyRunProps }) {
  const { units, containment = EMPTY_CONTAINMENT } = run;
  const show =
    !!units ||
    containment.some(
      (a) => a.notes && Object.keys(a.notes as object).length > 0
    );
  if (!show) return null;
  return (
    <AssemblyJobPanel>
      {units ? <RunUnits units={units} /> : null}
      <AssemblyContainment actions={containment} />
    </AssemblyJobPanel>
  );
}

function RunTabs({
  run,
  tab,
  onTabChange
}: {
  run: AssemblyRunProps;
  tab: RunTab;
  onTabChange: (tab: RunTab) => void;
}) {
  const { t } = useLingui();
  return (
    <AssemblyTabs label={t`Assembly view`}>
      <AssemblyTab
        active={tab === "details"}
        onClick={() => onTabChange("details")}
      >
        <Trans>Instructions</Trans>
      </AssemblyTab>
      {run.model ? (
        <AssemblyTab
          active={tab === "model"}
          onClick={() => onTabChange("model")}
        >
          <Trans>Model</Trans>
        </AssemblyTab>
      ) : null}
      <AssemblyTab active={tab === "chat"} onClick={() => onTabChange("chat")}>
        <span className="flex items-center gap-1.5">
          <Trans>Notes</Trans>
          {(run.notesCount ?? 0) > 0 && <Count count={run.notesCount ?? 0} />}
        </span>
      </AssemblyTab>
    </AssemblyTabs>
  );
}

/** The step's parts and the general ones, then those that came with a kit. */
function RunParts({ run }: { run: AssemblyRunProps }) {
  const { t } = useLingui();
  const { parts, kitParts = EMPTY_KIT_PARTS, issueOther } = run;
  const scrapParts = run.actions.scrapParts;
  const hasParts = parts.length + kitParts.length > 0;
  return (
    <AssemblySection
      title={<Trans>Parts</Trans>}
      scrollable={hasParts}
      action={
        issueOther ? (
          <IconButton
            aria-label={t`Issue another material`}
            variant="ghost"
            size="lg"
            icon={<LuCirclePlus />}
            isDisabled={issueOther.disabled}
            onClick={issueOther.onSelect}
          />
        ) : null
      }
    >
      {hasParts ? (
        <div className="flex flex-col gap-1.5">
          {parts.map((p) => (
            <AssemblyPartRow
              key={p.key}
              part={p.part}
              usedHere={p.usedHere}
              unitIndex={run.unitIndex}
              issuedIsPerUnit={p.issuedIsPerUnit}
              issuedOverride={p.issuedOverride}
              badges={p.badges}
              onIssue={p.onIssue}
              onScrap={p.onScrap}
            />
          ))}
          {kitParts.length > 0 && (
            // Issued with their kit at an earlier operation: shown so the
            // operator reaches for them, never issued or counted here.
            <>
              <h4 className="pt-1.5 text-[0.625rem] font-semibold uppercase tracking-wider text-muted-foreground">
                <Trans>From kit</Trans>
              </h4>
              {kitParts.map((k) => (
                <AssemblyKitPartRow
                  key={k.key}
                  name={k.name}
                  readableId={k.readableId}
                  quantity={k.quantity}
                  kitReadableId={k.kitReadableId}
                  kitOperationOrder={k.kitOperationOrder}
                />
              ))}
            </>
          )}
        </div>
      ) : (
        <div className="flex flex-col items-start gap-2">
          <p className="text-xs text-muted-foreground">
            <Trans>No materials assigned</Trans>
          </p>
          {scrapParts ? (
            <Button
              variant="secondary"
              leftIcon={<LuPackageX />}
              isDisabled={scrapParts.disabled}
              onClick={scrapParts.onSelect}
            >
              <Trans>Scrap parts</Trans>
            </Button>
          ) : null}
        </div>
      )}
    </AssemblySection>
  );
}

/** The side column: the step's parts, tools, open NCRs and parameters over its actions. */
function RunSidebar({
  run,
  pinsByToolId
}: {
  run: AssemblyRunProps;
  /** The shown picture's pins that point at each tool. */
  pinsByToolId: ReadonlyMap<string, number[]>;
}) {
  const { steps, currentStep, tools, ncrs = EMPTY_NCRS, parameters } = run;
  const isLastStep = steps.length === 0 || currentStep >= steps.length - 1;
  return (
    <AssemblySidebar
      footer={
        // Tracked parts of this step must be scanned before it completes;
        // Skip is the escape hatch when the operator can't finish it.
        <AssemblyStepActions
          ref={run.stepActionRef}
          pendingScans={run.pendingScans}
          isLastStep={isLastStep}
          onSkip={() => run.onGoToStep(currentStep + 1)}
        >
          {run.stepAction}
        </AssemblyStepActions>
      }
    >
      {/* This step's parts and the general ones. Each part shows once, with
          its quantity for the unit, so a requirement is never counted twice. */}
      <RunParts run={run} />

      {tools.length > 0 && (
        <AssemblySection title={<Trans>Tools</Trans>} scrollable>
          <div className="flex flex-col gap-1.5">
            {tools.map((tool) => (
              <AssemblyToolRow
                key={tool.key}
                name={tool.name}
                readableId={tool.readableId}
                quantity={tool.quantity}
                pins={tool.itemId ? pinsByToolId.get(tool.itemId) : undefined}
              />
            ))}
          </div>
        </AssemblySection>
      )}

      {ncrs.length > 0 && (
        <AssemblySection title={<Trans>Open NCRs</Trans>}>
          {ncrs.map((ncr) => (
            <div key={ncr.id} className="py-1">
              <Status color={ncr.closed ? "green" : "red"}>
                {ncr.readableId}
              </Status>
            </div>
          ))}
        </AssemblySection>
      )}

      {parameters.length > 0 ? (
        <AssemblySection title={<Trans>Parameters</Trans>}>
          {parameters.map((p) => (
            <AssemblyParameterRow key={p.key} name={p.name} value={p.value} />
          ))}
        </AssemblySection>
      ) : null}
    </AssemblySidebar>
  );
}

/** Phones: the completing action in thumb reach. */
function RunBottomBar({
  run,
  onReportProblem
}: {
  run: AssemblyRunProps;
  onReportProblem: () => void;
}) {
  const { t } = useLingui();
  if (!run.onComplete) return null;
  return (
    <AssemblyBottomBar ref={run.bottomBarRef}>
      {run.onSelectUnit ? (
        <Button
          size="lg"
          leftIcon={<LuBarcode />}
          onClick={run.onSelectUnit}
          className="h-12 flex-1"
        >
          <Trans>Select a unit</Trans>
        </Button>
      ) : (
        <Button
          size="lg"
          leftIcon={<LuCheck />}
          isDisabled={run.completeDisabled ?? false}
          onClick={run.onComplete}
          className={cn("h-12 flex-1", completeButtonClass)}
        >
          <Trans>Complete</Trans>
        </Button>
      )}
      <IconButton
        size="lg"
        variant="secondary"
        aria-label={t`Report problem`}
        icon={<LuTriangleAlert />}
        onClick={onReportProblem}
        className="!size-12 !flex-none"
      />
    </AssemblyBottomBar>
  );
}

function RunActionSheet({
  open,
  actions,
  onClose
}: {
  open: boolean;
  actions: readonly SheetAction[];
  onClose: () => void;
}) {
  return (
    <BottomSheet
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <BottomSheetContent className="mx-auto max-w-md">
        <BottomSheetBody>
          <div className="flex flex-col gap-2 pb-2">
            {actions.map(({ key, icon, label, action }) => (
              <AssemblyActionSheetButton
                key={key}
                icon={icon}
                label={label}
                disabled={action.disabled}
                onClick={() => {
                  onClose();
                  action.onSelect();
                }}
              />
            ))}
          </div>
        </BottomSheetBody>
      </BottomSheetContent>
    </BottomSheet>
  );
}

/**
 * The MES assembly screen, whole: the header with its timer pills (the app
 * bar on phones), the steps bar with time against standard, the job panel of
 * a multi-unit build, the step's reference media and instructions, its parts,
 * tools and actions, the phone's green bottom bar and the problem and more
 * sheets. The MES and the ERP preview both mount it, passing data, callbacks
 * and the slots only a host can fill.
 */
export function AssemblyRun(props: AssemblyRunProps) {
  const { phone, reference, currentStep } = props;
  const [tab, setTab] = useState<RunTab>("details");
  const [stepFilter, setStepFilter] = useState<AssemblyStepFilter>("all");
  const [showPins, setShowPins] = useState(true);
  const [imageOpen, setImageOpen] = useState(false);
  const [sheet, setSheet] = useState<RunSheet | null>(null);
  const [selected, setSelected] = useAssemblyReference({
    step: currentStep,
    slideCount: reference.slides.length,
    playbackAvailable: !!reference.playback
  });
  const sheetActions = useSheetActions(props.actions);
  const hasMore = sheetActions.more.length > 0;

  const annotations = referenceAnnotations(selected, reference.slides);
  const { toolNameById, pinsByToolId } = toolPins(props.tools, annotations);
  const selectedSlide =
    typeof selected === "number" ? reference.slides[selected] : undefined;

  const shown = shownTab(tab, props);
  const phoneContext = (
    <RunPhoneContext
      run={props}
      filter={stepFilter}
      onFilterChange={setStepFilter}
    />
  );

  return (
    <AssemblyScreen className={props.className}>
      {phone !== false ? (
        <ScreenAppBar
          title={props.title}
          subtitle={props.appBarSubtitle}
          back={props.appBarBack}
          actions={
            <>
              {hasMore ? <MoreButton onClick={() => setSheet("more")} /> : null}
              <RunTimers run={props} chrome="appBar" />
            </>
          }
        />
      ) : null}
      {phone !== true ? (
        <RunHeader run={props} hasMore={hasMore} onOpenSheet={setSheet} />
      ) : null}

      <RunStepsBar
        run={props}
        className="op-max-md:hidden"
        filter={stepFilter}
        onFilterChange={setStepFilter}
      />
      {shown !== "details" && phoneContext}

      <div className="flex shrink-0 flex-col gap-3 px-4 pt-3 empty:hidden">
        {props.banners}
      </div>

      <AssemblyBody>
        <RunJobPanel run={props} />

        <AssemblyMain>
          <RunTabs run={props} tab={tab} onTabChange={setTab} />

          {shown === "model" ? (
            <div className="min-h-0 flex-1">{props.model}</div>
          ) : shown === "chat" ? (
            <div className="min-h-0 flex-1 overflow-hidden">{props.notes}</div>
          ) : (
            <AssemblyDetails>
              {phoneContext}
              <AssemblyReference
                selected={selected}
                onSelect={setSelected}
                slides={reference.slides}
                finishedImage={reference.finishedImage}
                playback={reference.playback}
                renderModel={reference.renderModel}
                toolNameById={toolNameById}
                showPins={showPins}
                onShowPinsChange={setShowPins}
                onOpenImage={() => setImageOpen(true)}
              />
              <AssemblyCurrentStep
                step={props.step}
                number={currentStep + 1}
                done={props.stepDone}
                bad={props.stepBad}
                value={props.stepValue}
                renderMention={props.renderMention}
              >
                {props.stepResults}
              </AssemblyCurrentStep>
            </AssemblyDetails>
          )}
        </AssemblyMain>

        <RunSidebar run={props} pinsByToolId={pinsByToolId} />
      </AssemblyBody>

      <RunBottomBar run={props} onReportProblem={() => setSheet("problem")} />

      <RunActionSheet
        open={sheet !== null}
        actions={sheet === "problem" ? sheetActions.problem : sheetActions.more}
        onClose={() => setSheet(null)}
      />

      <ImageZoomViewer
        open={imageOpen}
        src={referenceImage(
          selected,
          reference.slides,
          reference.finishedImage
        )}
        caption={selectedSlide?.caption ?? null}
        annotations={[...annotations]}
        toolNameById={toolNameById}
        onClose={() => setImageOpen(false)}
      />

      {props.children}
    </AssemblyScreen>
  );
}
