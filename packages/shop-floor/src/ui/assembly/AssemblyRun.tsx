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

/**
 * The MES assembly screen, whole: the header with its timer pills (the app
 * bar on phones), the steps bar with time against standard, the job panel of
 * a multi-unit build, the step's reference media and instructions, its parts,
 * tools and actions, the phone's green bottom bar and the problem and more
 * sheets. The MES and the ERP preview both mount it, passing data, callbacks
 * and the slots only a host can fill.
 */
export function AssemblyRun(props: AssemblyRunProps) {
  const {
    phone,
    className,
    title,
    subtitle,
    appBarSubtitle,
    badges,
    leading,
    back,
    appBarBack,
    workTypes,
    renderTimer,
    onComplete,
    completeDisabled = false,
    onSelectUnit,
    bottomBarRef,
    banners,
    actions,
    steps,
    barItems,
    currentStep,
    onGoToStep,
    subAssemblies,
    unitBadge,
    timeBudget,
    units,
    containment = [],
    phoneItemId,
    model,
    notes,
    notesCount = 0,
    reference,
    step,
    stepDone,
    stepBad,
    stepValue,
    renderMention,
    stepResults,
    stepAction,
    stepActionRef,
    pendingScans,
    parts,
    kitParts = [],
    unitIndex,
    issueOther,
    tools,
    ncrs = [],
    parameters,
    children
  } = props;
  const { t } = useLingui();
  const [tab, setTab] = useState<"details" | "model" | "chat">("details");
  const [stepFilter, setStepFilter] = useState<AssemblyStepFilter>("all");
  const [showPins, setShowPins] = useState(true);
  const [imageOpen, setImageOpen] = useState(false);
  const [sheet, setSheet] = useState<"problem" | "more" | null>(null);
  const [selected, setSelected] = useAssemblyReference({
    step: currentStep,
    slideCount: reference.slides.length,
    playbackAvailable: !!reference.playback
  });

  const showHeader = phone !== true;
  const showAppBar = phone !== false;
  const isLastStep = steps.length === 0 || currentStep >= steps.length - 1;

  // Smart hotspots: a pin's toolId names the step's tool on hover, and each
  // tool shows the numbers of the pins that point at it.
  const annotations = referenceAnnotations(selected, reference.slides);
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

  const problemActions = [
    actions.scrap && {
      key: "scrap",
      icon: <LuTrash className="size-4 shrink-0" />,
      label: t`Scrap`,
      action: actions.scrap
    },
    actions.rework && {
      key: "rework",
      icon: <LuGitPullRequest className="size-4 shrink-0" />,
      label: t`Rework`,
      action: actions.rework
    },
    actions.scrapParts && {
      key: "scrapParts",
      icon: <LuPackageX className="size-4 shrink-0" />,
      label: t`Scrap parts`,
      action: actions.scrapParts
    },
    actions.qualityIssue && {
      key: "qualityIssue",
      icon: <LuFlag className="size-4 shrink-0" />,
      label: t`Quality Issue`,
      action: actions.qualityIssue
    },
    actions.needMaterial && {
      key: "needMaterial",
      icon: <LuPackageSearch className="size-4 shrink-0" />,
      label: t`Need material`,
      action: actions.needMaterial
    },
    actions.maintenance && {
      key: "maintenance",
      icon: <LuWrench className="size-4 shrink-0" />,
      label: t`Maintenance`,
      action: actions.maintenance
    }
  ].filter((a) => !!a);
  const moreActions = [
    actions.markDone && {
      key: "markDone",
      icon: <LuCheck className="size-4 shrink-0" />,
      label: t`Mark as Done`,
      action: actions.markDone
    },
    actions.stepRecords && {
      key: "stepRecords",
      icon: <LuHistory className="size-4 shrink-0" />,
      label: t`Step Records`,
      action: actions.stepRecords
    },
    actions.completeAllSteps && {
      key: "completeAllSteps",
      icon: <LuListChecks className="size-4 shrink-0" />,
      label: t`Complete all steps`,
      action: actions.completeAllSteps
    }
  ].filter((a) => !!a);
  const sheetActions = sheet === "problem" ? problemActions : moreActions;

  const moreButton =
    moreActions.length > 0 ? (
      <ScreenHeaderAction
        aria-label={t`More actions`}
        icon={<LuEllipsisVertical />}
        onClick={() => setSheet("more")}
      />
    ) : null;
  const timers = (chrome: AssemblyTimerChrome) =>
    workTypes.map((type) => (
      <Fragment key={type}>{renderTimer(type, chrome)}</Fragment>
    ));

  const renderStepsBar = (barClassName?: string) => (
    <AssemblyStepsBar
      className={barClassName}
      steps={steps}
      items={barItems}
      currentStep={currentStep}
      filter={stepFilter}
      onFilterChange={setStepFilter}
      openSubAssembly={subAssemblies?.open ?? null}
      subAssembly={subAssemblies?.label}
      onGoToStep={onGoToStep}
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
          <TimeBudget {...timeBudget} />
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

  // Phones: the item ID and the steps bar scroll with the Details content,
  // and sit over the tab content on Model and Notes. `op-md` keeps the bar above.
  const detailsShown = !(
    (tab === "model" && model) ||
    (tab === "chat" && notes)
  );
  const renderPhoneContext = () => (
    <AssemblyPhoneContext
      itemId={phoneItemId}
      stepsBar={steps.length > 0 ? renderStepsBar("border-b-0") : null}
    />
  );

  // The job panel shows only what nothing else does: the units of a
  // multi-unit build and containment.
  const showJobPanel =
    !!units ||
    containment.some(
      (a) => a.notes && Object.keys(a.notes as object).length > 0
    );

  return (
    <AssemblyScreen className={className}>
      {showAppBar ? (
        <ScreenAppBar
          title={title}
          subtitle={appBarSubtitle}
          back={appBarBack}
          actions={
            <>
              {moreButton}
              {timers("appBar")}
            </>
          }
        />
      ) : null}
      {showHeader ? (
        <ScreenHeader
          title={title}
          subtitle={subtitle}
          badges={badges}
          leading={leading}
          back={back}
          timers={timers("header")}
        >
          <ScreenHeaderAction
            // An icon beside ⋮: a secondary action, named for assistive tech.
            aria-label={t`Report problem`}
            title={t`Report problem`}
            icon={<LuTriangleAlert />}
            onClick={() => setSheet("problem")}
          />
          {moreButton}
          {onSelectUnit ? (
            <ScreenHeaderAction
              tone="primary"
              icon={<LuBarcode />}
              onClick={onSelectUnit}
            >
              <Trans>Select a unit</Trans>
            </ScreenHeaderAction>
          ) : null}
          {onComplete ? (
            <ScreenHeaderAction
              tone="complete"
              icon={<LuCheck />}
              disabled={completeDisabled}
              onClick={onComplete}
            >
              <Trans>Complete</Trans>
            </ScreenHeaderAction>
          ) : null}
        </ScreenHeader>
      ) : null}

      {renderStepsBar("op-max-md:hidden")}
      {!detailsShown && renderPhoneContext()}

      <div className="flex shrink-0 flex-col gap-3 px-4 pt-3 empty:hidden">
        {banners}
      </div>

      <AssemblyBody>
        {showJobPanel && (
          <AssemblyJobPanel>
            {units ? (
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
            ) : null}
            <AssemblyContainment actions={containment} />
          </AssemblyJobPanel>
        )}

        <AssemblyMain>
          <AssemblyTabs label={t`Assembly view`}>
            <AssemblyTab
              active={tab === "details"}
              onClick={() => setTab("details")}
            >
              <Trans>Instructions</Trans>
            </AssemblyTab>
            {model ? (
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
                {notesCount > 0 && <Count count={notesCount} />}
              </span>
            </AssemblyTab>
          </AssemblyTabs>

          {tab === "model" && model ? (
            <div className="min-h-0 flex-1">{model}</div>
          ) : tab === "chat" && notes ? (
            <div className="min-h-0 flex-1 overflow-hidden">{notes}</div>
          ) : (
            <AssemblyDetails>
              {renderPhoneContext()}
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
                step={step}
                number={currentStep + 1}
                done={stepDone}
                bad={stepBad}
                value={stepValue}
                renderMention={renderMention}
              >
                {stepResults}
              </AssemblyCurrentStep>
            </AssemblyDetails>
          )}
        </AssemblyMain>

        <AssemblySidebar
          footer={
            // Tracked parts of this step must be scanned before it completes;
            // Skip is the escape hatch when the operator can't finish it.
            <AssemblyStepActions
              ref={stepActionRef}
              pendingScans={pendingScans}
              isLastStep={isLastStep}
              onSkip={() => onGoToStep(currentStep + 1)}
            >
              {stepAction}
            </AssemblyStepActions>
          }
        >
          {/* This step's parts and the general ones. Each part shows once, with
              its quantity for the unit, so a requirement is never counted twice. */}
          <AssemblySection
            title={<Trans>Parts</Trans>}
            scrollable={parts.length + kitParts.length > 0}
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
            {parts.length + kitParts.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {parts.map((p) => (
                  <AssemblyPartRow
                    key={p.key}
                    part={p.part}
                    usedHere={p.usedHere}
                    unitIndex={unitIndex}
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
                {actions.scrapParts ? (
                  <Button
                    variant="secondary"
                    leftIcon={<LuPackageX />}
                    isDisabled={actions.scrapParts.disabled}
                    onClick={actions.scrapParts.onSelect}
                  >
                    <Trans>Scrap parts</Trans>
                  </Button>
                ) : null}
              </div>
            )}
          </AssemblySection>

          {tools.length > 0 && (
            <AssemblySection title={<Trans>Tools</Trans>} scrollable>
              <div className="flex flex-col gap-1.5">
                {tools.map((tool) => (
                  <AssemblyToolRow
                    key={tool.key}
                    name={tool.name}
                    readableId={tool.readableId}
                    quantity={tool.quantity}
                    // The shown picture's pins that point at this tool.
                    pins={
                      tool.itemId ? pinsByToolId.get(tool.itemId) : undefined
                    }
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
                <AssemblyParameterRow
                  key={p.key}
                  name={p.name}
                  value={p.value}
                />
              ))}
            </AssemblySection>
          ) : null}
        </AssemblySidebar>
      </AssemblyBody>

      {/* Phones: the completing action in thumb reach. */}
      {onComplete ? (
        <AssemblyBottomBar ref={bottomBarRef}>
          {onSelectUnit ? (
            <Button
              size="lg"
              leftIcon={<LuBarcode />}
              onClick={onSelectUnit}
              className="h-12 flex-1"
            >
              <Trans>Select a unit</Trans>
            </Button>
          ) : (
            <Button
              size="lg"
              leftIcon={<LuCheck />}
              isDisabled={completeDisabled}
              onClick={onComplete}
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
            onClick={() => setSheet("problem")}
            className="!size-12 !flex-none"
          />
        </AssemblyBottomBar>
      ) : null}

      <BottomSheet
        open={sheet !== null}
        onOpenChange={(open) => {
          if (!open) setSheet(null);
        }}
      >
        <BottomSheetContent className="mx-auto max-w-md">
          <BottomSheetBody>
            <div className="flex flex-col gap-2 pb-2">
              {sheetActions.map(({ key, icon, label, action }) => (
                <AssemblyActionSheetButton
                  key={key}
                  icon={icon}
                  label={label}
                  disabled={action.disabled}
                  onClick={() => {
                    setSheet(null);
                    action.onSelect();
                  }}
                />
              ))}
            </div>
          </BottomSheetBody>
        </BottomSheetContent>
      </BottomSheet>

      <ImageZoomViewer
        open={imageOpen}
        src={referenceImage(
          selected,
          reference.slides,
          reference.finishedImage
        )}
        caption={
          typeof selected === "number"
            ? (reference.slides[selected]?.caption ?? null)
            : null
        }
        annotations={[...annotations]}
        toolNameById={toolNameById}
        onClose={() => setImageOpen(false)}
      />

      {children}
    </AssemblyScreen>
  );
}
