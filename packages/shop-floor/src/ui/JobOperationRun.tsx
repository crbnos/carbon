// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { round } from "@carbon/database/precision";
import type { JSONContent } from "@carbon/react";
import {
  BarProgress,
  BottomSheet,
  BottomSheetBody,
  BottomSheetContent,
  BottomSheetHeader,
  BottomSheetTitle,
  Button,
  cn,
  HStack,
  IconButton,
  Separator,
  TabsContent,
  TooltipProvider
} from "@carbon/react";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import { Trans, useLingui } from "@lingui/react/macro";
import type { MutableRefObject, ReactElement, ReactNode, Ref } from "react";
import { cloneElement, isValidElement, useState } from "react";
import { FaPlus } from "react-icons/fa6";
import {
  LuBarcode,
  LuCheck,
  LuChevronLeft,
  LuChevronRight,
  LuCirclePlus,
  LuClipboardCheck,
  LuEllipsisVertical,
  LuExternalLink,
  LuGitBranch,
  LuGitPullRequest,
  LuHistory,
  LuLayers,
  LuPackageCheck,
  LuPackageSearch,
  LuPackageX,
  LuSquareUser,
  LuTimer,
  LuTrash,
  LuTriangleAlert,
  LuWrench
} from "react-icons/lu";
import {
  operationTimerTypes,
  type WorkDurations,
  type WorkType
} from "../operation";
import type { InstructionParameter, InstructionStep } from "../types";
import { type InstructionsConfig, InstructionsProvider } from "./context";
import {
  countDone,
  JobOperationDetails,
  ParameterList,
  UnitOf
} from "./JobOperationDetails";
import type { RenderMention } from "./MentionLinks";
import {
  OperationContext,
  OperationFact,
  OperatorScreen,
  OperatorScreenTabs
} from "./OperatorScreen";
import { ProcedureLayout, type RenderRecordedValue } from "./ProcedureLayout";
import {
  completeButtonClass,
  ScreenAppBar,
  ScreenAppBarBack,
  ScreenBottomBar,
  ScreenHeader,
  ScreenHeaderAction,
  ScreenHeaderBack
} from "./ScreenHeader";
import { SheetAction } from "./SheetAction";

/**
 * Data that may still be loading. The host renders `render(value)` once it
 * has it, and `fallback` until then: the MES wraps a deferred loader value
 * in `Suspense` and `Await`, the ERP preview calls `render` at once.
 */
export type Deferred<T> = (
  render: (value: T) => ReactNode,
  fallback: ReactNode
) => ReactNode;

/** Which chrome a timer draws for: the header from `op-md`, or the phone app bar. */
export type JobOperationChrome = "header" | "appBar";

type LinkElement = ReactElement<{
  className?: string;
  children?: ReactNode;
  onClick?: () => void;
}>;

/**
 * The record set the steps show. Serial work names the unit; other work
 * pages through record sets, one per piece.
 */
export type JobOperationRecordSet = {
  /** Serial work: the unit on screen, or null with none picked. Absent for other work. */
  unit?: { position: number; count: number } | null;
  /** The shown record set, from 0. */
  index: number;
  /** Paging between record sets: present once there is more than one. */
  paging?: { canNext: boolean; onPrevious: () => void; onNext: () => void };
  /** Starts the next record set, once this one is started. */
  newRecord?: { disabled: boolean; onClick: () => void };
};

export type JobOperationProcedure<TStep extends InstructionStep> = {
  /** In display order. */
  steps: TStep[];
  parameters: InstructionParameter[];
  /** How the step rows record: the shown set's records and the host's handlers. */
  instructions: InstructionsConfig<TStep>;
  recordSet: JobOperationRecordSet;
};

/** When the job is due: the context row's fact and the Details card. */
export type JobOperationDue = {
  /** "ASAP", "No Deadline", "Due in 3 days", or "–". */
  label: string;
  overdue: boolean;
  /** The deadline's icon. */
  icon: ReactNode;
  /** The due date, as the host formats it. */
  date?: ReactNode;
  /** The operation's own need-by date, when it is not the job's. */
  neededBy?: string | null;
  /** The scheduler's projected completion; `behind` says by how much it is late. */
  projected?: { date: string; behind?: string | null } | null;
};

export type JobOperationFacts = {
  customer?: string | null;
  /** The operation: the header names it from `op-md`, phones read it here. */
  description?: string | null;
  status?: { icon: ReactNode; label: string } | null;
  methodVersion?: string | null;
  /** Planned time in milliseconds; 1 or less is no plan. */
  plannedDurationMs?: number | null;
  due?: Omit<JobOperationDue, "date" | "neededBy" | "projected"> | null;
};

export type JobOperationSummary = {
  thumbnail?: ReactNode;
  title: string | null;
  /** Beside the title, e.g. a rework badge. */
  badges?: ReactNode;
  itemId: string | null;
  /** Elapsed time over the pieces completed. */
  timePerPieceMs: number;
  unitOfMeasure?: string | null;
  completed: number;
  target: number;
  scrapped: number;
  due: JobOperationDue;
};

/** A page of the job, listed under More actions. */
export type JobOperationLink = {
  key: string;
  icon: ReactNode;
  label: ReactNode;
  /** Opens in a new tab. */
  href?: string;
  /** The host's link element for a page in the app (the MES passes a router `Link`). */
  link?: LinkElement;
};

/** The action sheet's actions: Report problem, then More actions. */
export type JobOperationSheetActions = {
  /** Production work is refused (an ability Block). */
  blocked?: boolean;
  /** No open unit to write to: Scrap and Rework wait for one. */
  writesBlocked?: boolean;
  /** Per-operation writes: none on a batch, which records scrap at completion. */
  onScrap?: () => void;
  onRework?: () => void;
  onScrapParts: () => void;
  onQualityIssue: () => void;
  onNeedMaterial: () => void;
  /** Only with a work center that is not already down. */
  onMaintenance?: () => void;
  /** Mark as Done, or Complete Batch on a batch. */
  onFinish: () => void;
  /** Serial work with a held unit: its records from every operation. */
  onStepRecords?: () => void;
  links?: JobOperationLink[];
};

export type JobOperationRunProps<TStep extends InstructionStep> = {
  /** The open tab: `procedure`, `model`, `details` or `chat`. */
  tab: string;
  onTabChange: (tab: string) => void;
  /**
   * The host's viewport, when it knows it: only that chrome mounts (the
   * header, or the app bar and bottom bar), so a slot's ids and test ids
   * exist once. Left out, both mount and the `op-*` classes pick one: the
   * ERP device frame.
   */
  phone?: boolean;
  /** The screen's height: the MES fills the viewport, the ERP its frame. */
  className?: string;

  /** The job or the batch. */
  title: string;
  /** From `op-md`: item, method version, operation. */
  subtitle?: ReactNode;
  /** On phones, under the title. Defaults to `back.label`. */
  phoneSubtitle?: ReactNode;
  badges?: ReactNode;
  /** The host's first header control (the MES sidebar trigger). */
  leading?: ReactNode;
  back?: { label: ReactNode; link?: LinkElement; onClick?: () => void };

  /** Planned time per work type, in milliseconds: each one planned gets a timer and a meter. */
  planned: WorkDurations;
  elapsed: WorkDurations;
  active: { setup: boolean; labor: boolean; machine: boolean };
  /** The host's timer for `type`: a `ScreenHeaderTimer` in its form. */
  renderTimer: (type: WorkType, chrome: JobOperationChrome) => ReactNode;
  quantity: {
    complete: number;
    target: number;
    reworked: number;
    scrapped: number;
  };

  /** The operation runs in a batch: the timer and completion are the batch's. */
  batch?: boolean;
  onLogCompleted: () => void;
  logCompletedDisabled?: boolean;
  logCompletedTestId?: string;
  /** Serial work that can name a unit: Select a unit leads the actions. */
  onSelectUnit?: () => void;
  actions: JobOperationSheetActions;
  /** The action sheet's open state, when the host needs it (the MES pauses its clock). */
  sheetOpen?: boolean;
  onSheetOpenChange?: (open: boolean) => void;
  /** Set to the control that opened the sheet, so a modal it opens returns focus there. */
  sheetOpenerRef?: MutableRefObject<HTMLElement | null>;

  /** Before the tabs in the context row: the batch's scope switch. */
  scope?: ReactNode;
  facts: JobOperationFacts;

  workInstruction: JSONContent | null;
  procedure: Deferred<JobOperationProcedure<TStep>>;
  renderMention?: RenderMention;
  renderRecordedValue?: RenderRecordedValue<TStep>;
  /** A batch's work instructions, in place of this operation's. */
  batchInstructions?: ReactNode;

  /** At the top of Details: the host's start gates, holds and notices. */
  banners?: ReactNode;
  /** A batch's overview, in place of this job's details. */
  batchOverview?: ReactNode;
  summary: JobOperationSummary;
  /** Under the summary: non-conformance actions. */
  notices?: ReactNode;
  materials?: {
    content: ReactNode;
    onIssue?: () => void;
    issueDisabled?: boolean;
  };
  files?: ReactNode;
  /** Serial work: the units and their actions. */
  serials?: { actions?: ReactNode; content: ReactNode } | null;

  /** The Model tab; the tab is off without one. */
  model?: ReactNode;
  notes?: { content: ReactNode; count: number; disabled?: boolean };

  /** The bottom bar's element: the MES lifts its toasts above it. */
  barRef?: Ref<HTMLDivElement>;
};

/** What the chrome reads: everything but the parts typed by the host's step. */
type RunChrome = Omit<
  JobOperationRunProps<InstructionStep>,
  "procedure" | "renderRecordedValue"
>;

type SheetView = "problem" | "more";
type SheetOpener = (event: { currentTarget: HTMLElement }) => void;

/**
 * The action sheet: one sheet, two lists (what went wrong, and everything
 * else). The host may hold its open state.
 */
function useActionSheet({
  sheetOpen,
  onSheetOpenChange,
  sheetOpenerRef
}: Pick<RunChrome, "sheetOpen" | "onSheetOpenChange" | "sheetOpenerRef">) {
  const [ownSheetOpen, setOwnSheetOpen] = useState(false);
  const [view, setView] = useState<SheetView>("more");
  const setOpen = (open: boolean) => {
    setOwnSheetOpen(open);
    onSheetOpenChange?.(open);
  };
  const opener =
    (next: SheetView): SheetOpener =>
    (event) => {
      if (sheetOpenerRef) sheetOpenerRef.current = event.currentTarget;
      setView(next);
      setOpen(true);
    };
  return {
    isOpen: sheetOpen ?? ownSheetOpen,
    view,
    setOpen,
    openProblem: opener("problem"),
    openMore: opener("more")
  };
}

function renderTimers(run: RunChrome, chrome: JobOperationChrome) {
  return operationTimerTypes(run.planned).map((type) =>
    run.renderTimer(type, chrome)
  );
}

function LogCompletedLabel({ batch }: { batch?: boolean }) {
  return batch ? <Trans>Complete batch</Trans> : <Trans>Log completed</Trans>;
}

function logCompletedIcon(batch?: boolean) {
  return batch ? <LuPackageCheck /> : <FaPlus />;
}

/** The phone app bar: the way back and the timers. */
function RunAppBar({ run }: { run: RunChrome }) {
  const { back } = run;
  return (
    <ScreenAppBar
      title={run.title}
      subtitle={run.phoneSubtitle ?? back?.label}
      back={
        back ? (
          <ScreenAppBarBack onClick={back.onClick}>
            {back.link}
          </ScreenAppBarBack>
        ) : undefined
      }
      actions={renderTimers(run, "appBar")}
    />
  );
}

/** The `op-md` header: the timers, the sheet's two openers and the completing action. */
function RunHeader({
  run,
  onReportProblem,
  onMoreActions
}: {
  run: RunChrome;
  onReportProblem: SheetOpener;
  onMoreActions: SheetOpener;
}) {
  const { t } = useLingui();
  const { back, logCompletedTestId: testId } = run;
  return (
    <ScreenHeader
      title={run.title}
      subtitle={run.subtitle}
      badges={run.badges}
      leading={run.leading}
      back={
        back ? (
          <ScreenHeaderBack label={back.label} onClick={back.onClick}>
            {back.link}
          </ScreenHeaderBack>
        ) : null
      }
      timers={renderTimers(run, "header")}
    >
      <ScreenHeaderAction
        // An icon beside ⋮: a secondary action, named for assistive tech.
        aria-label={t`Report problem`}
        title={t`Report problem`}
        icon={<LuTriangleAlert />}
        onClick={onReportProblem}
      />
      <ScreenHeaderAction
        aria-label={t`More actions`}
        title={t`More actions`}
        icon={<LuEllipsisVertical />}
        onClick={onMoreActions}
      />
      {run.onSelectUnit && (
        <ScreenHeaderAction
          tone="primary"
          icon={<LuBarcode />}
          onClick={run.onSelectUnit}
        >
          <Trans>Select a unit</Trans>
        </ScreenHeaderAction>
      )}
      <ScreenHeaderAction
        tone="complete"
        icon={logCompletedIcon(run.batch)}
        data-testid={testId}
        disabled={run.logCompletedDisabled ?? false}
        onClick={run.onLogCompleted}
      >
        <LogCompletedLabel batch={run.batch} />
      </ScreenHeaderAction>
    </ScreenHeader>
  );
}

/**
 * What is running, for assistive tech: the header timers name their type and
 * time, but not as one live status.
 */
function RunningTimerStatus({
  active,
  elapsed
}: Pick<RunChrome, "active" | "elapsed">) {
  const { t } = useLingui();
  const workTypeLabels = {
    setup: t`Setup`,
    labor: t`Labor`,
    machine: t`Machine`
  } as const;
  // The first running timer.
  const runningType = (["setup", "labor", "machine"] as const).find(
    (type) => active[type]
  );
  if (!runningType) return null;
  return (
    <span role="timer" className="sr-only">
      {t`${workTypeLabels[runningType]} running: ${formatDurationMilliseconds(
        elapsed[runningType],
        { style: "short" }
      )}`}
    </span>
  );
}

/** The sections: in the context row from op-md, under the app bar on phones. */
function RunTabsList({ run }: { run: RunChrome }) {
  return (
    <OperatorScreenTabs
      className="ml-0"
      modelDisabled={!run.model}
      notesDisabled={run.notes?.disabled}
      notesCount={run.notes?.count}
    />
  );
}

/**
 * The job, customer, status and due row. Phones on the Details tab render it
 * inside the scrolling pane, so it scrolls away with the content.
 */
function RunContextRow({
  run,
  className
}: {
  run: RunChrome;
  className: string;
}) {
  const { scope } = run;
  return (
    <OperationContext
      className={className}
      leading={
        <HStack
          className={cn(
            "shrink-0 justify-start gap-4",
            !scope && "op-max-md:hidden"
          )}
        >
          {scope}
          {run.phone !== true && (
            <div className="op-max-md:hidden">
              <RunTabsList run={run} />
            </div>
          )}
        </HStack>
      }
    >
      {/* The job's facts are for Details; the work tabs keep to the work. */}
      {run.tab === "details" && <ContextFacts facts={run.facts} />}
    </OperationContext>
  );
}

/**
 * The context row in the grid's context area. Phones on Details show it in
 * the scrolling pane instead; elsewhere a phone keeps it only for the batch's
 * scope switch.
 */
function RunGridContext({ run }: { run: RunChrome }) {
  const isDetails = run.tab === "details";
  if (run.phone && isDetails) return null;
  const hidden = !(!!run.scope && !isDetails) && "op-max-md:hidden";
  return (
    <>
      <RunContextRow run={run} className={cn("[grid-area:context]", hidden)} />
      <Separator className={cn("[grid-area:sep]", hidden)} />
    </>
  );
}

/** The Instructions tab: the batch's instructions, else the operation's procedure once it arrives. */
function RunProcedure<TStep extends InstructionStep>({
  workInstruction,
  procedure,
  renderMention,
  renderRecordedValue,
  batchInstructions
}: Pick<
  JobOperationRunProps<TStep>,
  | "workInstruction"
  | "procedure"
  | "renderMention"
  | "renderRecordedValue"
  | "batchInstructions"
>) {
  if (batchInstructions) {
    return (
      <div className="h-full w-full overflow-y-auto scroll-fade scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent">
        {batchInstructions}
      </div>
    );
  }
  return procedure(
    (resolved) => (
      <InstructionsProvider {...resolved.instructions}>
        <ProcedureLayout
          instruction={workInstruction}
          steps={resolved.steps}
          records={resolved.instructions.records}
          renderMention={renderMention}
          renderRecordedValue={renderRecordedValue}
          header={
            <ProcedureHeader
              recordSet={resolved.recordSet}
              done={countDone(resolved)}
              total={resolved.steps.length}
            />
          }
          parameters={
            resolved.parameters.length > 0 && (
              <section className="flex flex-col gap-3">
                <h2 className="text-base font-semibold">
                  <Trans>Parameters</Trans>
                </h2>
                <ParameterList parameters={resolved.parameters} />
              </section>
            )
          }
        />
      </InstructionsProvider>
    ),
    <ProcedureLayout
      instruction={workInstruction}
      steps={[]}
      records={NO_RECORDS}
      header={null}
      parameters={null}
      renderMention={renderMention}
    />
  );
}

/** Phones: the completing action in thumb reach. */
function RunBottomBar({
  run,
  onReportProblem,
  onMoreActions
}: {
  run: RunChrome;
  onReportProblem: SheetOpener;
  onMoreActions: SheetOpener;
}) {
  const { t } = useLingui();
  return (
    <ScreenBottomBar barRef={run.barRef} className="[grid-area:dock]">
      {run.onSelectUnit ? (
        <Button size="lg" leftIcon={<LuBarcode />} onClick={run.onSelectUnit}>
          <Trans>Select a unit</Trans>
        </Button>
      ) : (
        <Button
          size="lg"
          leftIcon={logCompletedIcon(run.batch)}
          isDisabled={run.logCompletedDisabled ?? false}
          onClick={run.onLogCompleted}
          className={completeButtonClass}
        >
          <LogCompletedLabel batch={run.batch} />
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
      <IconButton
        size="lg"
        variant="secondary"
        aria-label={t`More actions`}
        icon={<LuEllipsisVertical />}
        onClick={onMoreActions}
        className="!size-12 !flex-none"
      />
    </ScreenBottomBar>
  );
}

/** Wraps a sheet action's handler: the sheet closes as the action's modal opens. */
type RunFromSheet = (open: () => void) => () => void;

/** The Report problem list. */
function ProblemActions({
  actions,
  run
}: {
  actions: JobOperationSheetActions;
  run: RunFromSheet;
}) {
  const writesDisabled = actions.blocked || actions.writesBlocked;
  return (
    <div className="flex flex-col gap-2 pb-2">
      {actions.onScrap && (
        <SheetAction
          icon={<LuTrash />}
          disabled={writesDisabled}
          onClick={run(actions.onScrap)}
        >
          <Trans>Scrap</Trans>
        </SheetAction>
      )}
      {actions.onRework && (
        <SheetAction
          icon={<LuGitPullRequest />}
          disabled={writesDisabled}
          onClick={run(actions.onRework)}
        >
          <Trans>Rework</Trans>
        </SheetAction>
      )}
      <SheetAction
        icon={<LuPackageX />}
        disabled={actions.blocked}
        onClick={run(actions.onScrapParts)}
      >
        <Trans>Scrap parts</Trans>
      </SheetAction>
      <SheetAction
        icon={<LuTriangleAlert />}
        onClick={run(actions.onQualityIssue)}
      >
        <Trans>Quality Issue</Trans>
      </SheetAction>
      <SheetAction
        icon={<LuPackageSearch />}
        onClick={run(actions.onNeedMaterial)}
      >
        <Trans>Need material</Trans>
      </SheetAction>
      {actions.onMaintenance && (
        <SheetAction icon={<LuWrench />} onClick={run(actions.onMaintenance)}>
          <Trans>Maintenance</Trans>
        </SheetAction>
      )}
    </div>
  );
}

/** The More actions list: finishing, the unit's records, then the job's pages. */
function MoreActions({
  actions,
  batch,
  run,
  onNavigate
}: {
  actions: JobOperationSheetActions;
  batch: boolean;
  run: RunFromSheet;
  onNavigate: () => void;
}) {
  const { t } = useLingui();
  const { links } = actions;
  return (
    <>
      <div className="flex flex-col gap-2 pb-2">
        <SheetAction
          icon={batch ? <LuLayers /> : <LuCheck />}
          disabled={actions.blocked}
          onClick={run(actions.onFinish)}
        >
          {batch ? <Trans>Complete Batch</Trans> : <Trans>Mark as Done</Trans>}
        </SheetAction>
        {actions.onStepRecords && (
          <SheetAction
            icon={<LuHistory />}
            onClick={run(actions.onStepRecords)}
          >
            <Trans>Step Records</Trans>
          </SheetAction>
        )}
      </div>
      {links && links.length > 0 && (
        <nav aria-label={t`Links`} className="border-t pt-3 pb-2">
          <h3 className="px-1 pb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            <Trans>Links</Trans>
          </h3>
          {links.map((link) => (
            <SheetLink key={link.key} link={link} onNavigate={onNavigate} />
          ))}
        </nav>
      )}
    </>
  );
}

/** The Report problem / More actions sheet. */
function RunActionSheet({
  actions,
  batch,
  isOpen,
  view,
  setOpen
}: {
  actions: JobOperationSheetActions;
  batch: boolean;
  isOpen: boolean;
  view: SheetView;
  setOpen: (open: boolean) => void;
}) {
  const close = () => setOpen(false);
  const runFromSheet: RunFromSheet = (open) => () => {
    close();
    open();
  };
  return (
    <BottomSheet
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <BottomSheetContent className="max-w-md mx-auto">
        <BottomSheetHeader className="op-md:sr-only">
          <BottomSheetTitle>
            {view === "problem" ? (
              <Trans>Report a problem</Trans>
            ) : (
              <Trans>More actions</Trans>
            )}
          </BottomSheetTitle>
        </BottomSheetHeader>
        <BottomSheetBody>
          {view === "problem" ? (
            <ProblemActions actions={actions} run={runFromSheet} />
          ) : (
            <MoreActions
              actions={actions}
              batch={batch}
              run={runFromSheet}
              onNavigate={close}
            />
          )}
        </BottomSheetBody>
      </BottomSheetContent>
    </BottomSheet>
  );
}

/**
 * A job operation's whole screen: the header (the phone app bar below
 * `op-md`) with its timers and actions, the context row, the Instructions,
 * Model, Details and Notes tabs, the time and quantity meters, the phone
 * bottom bar, and the Report problem / More actions sheet. The MES and the
 * ERP preview both mount it, with their own data, handlers and slots.
 */
export function JobOperationRun<TStep extends InstructionStep>(
  props: JobOperationRunProps<TStep>
) {
  const { tab, phone, notes } = props;
  // Which chrome mounts: the host's viewport when it knows it, else both
  // (the `op-*` classes pick one).
  const showPhone = phone !== false;
  const showDesktop = phone !== true;
  const sheet = useActionSheet(props);
  const meters = <Meters {...props} />;

  return (
    <>
      <OperatorScreen
        value={tab}
        onValueChange={props.onTabChange}
        // The actions and timers are in the header; phones add a bottom bar
        // (the dock area).
        className={props.className}
      >
        <div className="[grid-area:header] flex min-w-0 flex-col">
          {showPhone && <RunAppBar run={props} />}
          {showDesktop && (
            <RunHeader
              run={props}
              onReportProblem={sheet.openProblem}
              onMoreActions={sheet.openMore}
            />
          )}
          <RunningTimerStatus active={props.active} elapsed={props.elapsed} />
          {/* Phones: the tabs on a row of their own, under the app bar. */}
          {showPhone && (
            <div className="border-b px-2 op-md:hidden">
              <RunTabsList run={props} />
            </div>
          )}
        </div>

        <RunGridContext run={props} />

        {/* The scroll is on the inner div. */}
        <TabsContent
          value="details"
          className="[grid-area:main] mt-0 h-full min-h-0"
        >
          <div className="h-full w-full min-w-0 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent">
            {showPhone && (
              <div className="op-md:hidden">
                <RunContextRow run={props} className="border-b border-border" />
                <div className="border-b border-border px-4 py-3">{meters}</div>
              </div>
            )}
            <JobOperationDetails {...props} />
          </div>
        </TabsContent>
        <TabsContent
          value="model"
          className="[grid-area:main] mt-0 h-full min-h-0"
        >
          <div className="relative h-full w-full min-w-0 p-0">
            {props.model}
          </div>
        </TabsContent>
        <TabsContent
          value="procedure"
          className="[grid-area:main] mt-0 flex h-full min-h-0"
        >
          <RunProcedure
            workInstruction={props.workInstruction}
            procedure={props.procedure}
            renderMention={props.renderMention}
            renderRecordedValue={props.renderRecordedValue}
            batchInstructions={props.batchInstructions}
          />
        </TabsContent>
        <TabsContent
          value="chat"
          className="[grid-area:main] mt-0 h-full min-h-0"
        >
          {notes ? (
            notes.content
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
              <Trans>No notes on this operation yet.</Trans>
            </div>
          )}
        </TabsContent>
        {showPhone && (
          <RunBottomBar
            run={props}
            onReportProblem={sheet.openProblem}
            onMoreActions={sheet.openMore}
          />
        )}
        {tab === "details" && showDesktop && (
          <TooltipProvider>
            <div className="[grid-area:status] min-w-0 border-t bg-background/95 px-4 py-2.5 backdrop-blur supports-[backdrop-filter]:bg-background/60 op-max-md:hidden op-lg:px-6">
              {meters}
            </div>
          </TooltipProvider>
        )}
      </OperatorScreen>
      <RunActionSheet
        actions={props.actions}
        batch={props.batch ?? false}
        isOpen={sheet.isOpen}
        view={sheet.view}
        setOpen={sheet.setOpen}
      />
    </>
  );
}

const NO_RECORDS: ReadonlyMap<string, unknown> = new Map();

/** Over the Instructions checklist: the unit or record set, and progress. */
function ProcedureHeader({
  recordSet,
  done,
  total
}: {
  recordSet: JobOperationRecordSet;
  done: number;
  total: number;
}) {
  const { t } = useLingui();
  const { unit, index, paging, newRecord } = recordSet;
  const recordNumber = index + 1;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h2 className="text-base font-semibold">
        {unit === undefined ? (
          <Trans>Steps</Trans>
        ) : unit === null ? (
          <Trans>No unit selected</Trans>
        ) : (
          <UnitOf position={unit.position} count={unit.count} />
        )}
      </h2>
      {paging && (
        <div className="flex items-center gap-1">
          <IconButton
            aria-label={t`Previous record set`}
            variant="ghost"
            icon={<LuChevronLeft />}
            onClick={paging.onPrevious}
            isDisabled={index === 0}
          />
          <span className="min-w-[60px] text-center text-sm font-medium">
            <Trans>Record {recordNumber}</Trans>
          </span>
          <IconButton
            aria-label={t`Next record set`}
            variant="ghost"
            icon={<LuChevronRight />}
            onClick={paging.onNext}
            isDisabled={!paging.canNext}
          />
        </div>
      )}
      {newRecord && !paging && (
        <Button
          aria-label={t`Add new record set`}
          variant="outline"
          leftIcon={<LuCirclePlus />}
          onClick={newRecord.onClick}
          isDisabled={newRecord.disabled}
        >
          <Trans>New Record</Trans>
        </Button>
      )}
      <div className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
        <span
          aria-hidden
          className="h-1.5 w-24 overflow-hidden rounded-full bg-muted"
        >
          <span
            className="block h-full rounded-full bg-emerald-500 transition-[width]"
            style={{ width: `${total > 0 ? (done / total) * 100 : 0}%` }}
          />
        </span>
        <span className="whitespace-nowrap tabular-nums">
          <Trans>
            {done} of {total} done
          </Trans>
        </span>
      </div>
    </div>
  );
}

/** The job's facts in the context row, on the Details tab. */
function ContextFacts({ facts }: { facts: JobOperationFacts }) {
  const { t } = useLingui();
  const { customer, description, status, methodVersion, due } = facts;
  const plannedDurationMs = facts.plannedDurationMs ?? 0;
  return (
    <>
      {customer && (
        <OperationFact
          icon={<LuSquareUser className="text-muted-foreground" />}
          label={t`Customer:`}
          className="op-max-md:order-3"
        >
          {customer}
        </OperationFact>
      )}
      {description && (
        // The header names the operation from op-md; phones show it here.
        <OperationFact
          icon={<LuClipboardCheck className="text-muted-foreground" />}
          className="op-max-md:order-4 op-md:hidden"
        >
          {description}
        </OperationFact>
      )}
      {status && (
        <OperationFact
          icon={status.icon}
          className="shrink-0 op-max-md:order-1"
        >
          {status.label}
        </OperationFact>
      )}
      {methodVersion && (
        <OperationFact
          icon={<LuGitBranch className="text-muted-foreground" />}
          label={t`Method version:`}
          className="shrink-0 op-max-md:order-5"
        >
          {methodVersion}
        </OperationFact>
      )}
      {/* A zero plan (or a batch's 1ms placeholder) renders nothing rather
          than "0 milliseconds". */}
      {plannedDurationMs > 1 && (
        <OperationFact
          icon={<LuTimer className="text-muted-foreground" />}
          label={t`Planned duration:`}
          className="shrink-0 op-max-md:order-5"
          valueClassName="tabular-nums"
        >
          {formatDurationMilliseconds(plannedDurationMs)}
        </OperationFact>
      )}
      {due && (
        <OperationFact
          icon={due.icon}
          tone={due.overdue ? "danger" : "default"}
          className="shrink-0 op-max-md:order-2"
        >
          {due.label}
        </OperationFact>
      )}
    </>
  );
}

/**
 * Labelled meters: each planned work type's time over its plan, then the
 * quantity. One row of up to 4 on a phone, then as many columns as fit.
 */
function Meters({
  planned,
  elapsed,
  quantity,
  batch = false
}: Pick<
  JobOperationRunProps<InstructionStep>,
  "planned" | "elapsed" | "quantity" | "batch"
>) {
  const { t } = useLingui();
  return (
    <div className="grid gap-y-2 op-max-md:grid-flow-col op-max-md:auto-cols-[minmax(0,1fr)] op-max-md:gap-x-2 op-md:grid-cols-[repeat(auto-fit,minmax(180px,1fr))] op-md:gap-x-6">
      {(
        [
          { type: "setup", label: t`Setup` },
          { type: "labor", label: t`Labor` },
          { type: "machine", label: t`Machine` }
        ] as const
      )
        .filter((meter) => planned[meter.type] > 0)
        .map((meter) => {
          const plan = planned[meter.type];
          const spent = elapsed[meter.type];
          // A batch with no planned time anywhere carries a 1ms placeholder
          // plan (so ratios never divide by zero). That is not a plan: show
          // elapsed time alone over an empty track.
          const hasPlan = plan > 1;
          const spentLabel = formatDurationMilliseconds(spent, {
            style: "short"
          });
          return (
            <BarProgress
              key={meter.type}
              label={meter.label}
              value={
                hasPlan
                  ? `${spentLabel} / ${formatDurationMilliseconds(plan, {
                      style: "short"
                    })}`
                  : spentLabel
              }
              stackOnPhone
              // A whole percent: the bar's aria-valuenow read "0.9259".
              progress={hasPlan ? round((spent / plan) * 100, 0) : 0}
              activeClassName={spent > plan ? "bg-red-500" : "bg-emerald-500"}
            />
          );
        })}
      <BarProgress
        stackOnPhone
        label={batch ? t`Batch quantity` : t`Quantity`}
        value={`${quantity.complete} / ${quantity.target}`}
        segments={[
          { value: quantity.complete, className: "bg-emerald-500" },
          { value: quantity.reworked, className: "bg-yellow-500" },
          { value: quantity.scrapped, className: "bg-red-500" }
        ]}
        max={quantity.target || 1}
        progress={(quantity.complete / (quantity.target || 1)) * 100}
      />
    </div>
  );
}

/** A job page in the More actions sheet: the host's link, or a new tab. */
function SheetLink({
  link,
  onNavigate
}: {
  link: JobOperationLink;
  onNavigate: () => void;
}) {
  const className =
    "flex items-center gap-3 rounded-md px-2 py-2.5 transition-colors hover:bg-accent";
  const content = (
    <>
      <span className="flex size-4 shrink-0 text-muted-foreground [&>svg]:size-4">
        {link.icon}
      </span>
      <span className="text-sm font-medium">{link.label}</span>
      {link.href && (
        <LuExternalLink className="ml-auto size-3.5 text-muted-foreground" />
      )}
    </>
  );
  if (isValidElement(link.link)) {
    return cloneElement(
      link.link,
      {
        className: cn(className, link.link.props.className),
        onClick: onNavigate
      },
      content
    );
  }
  return (
    <a href={link.href} target="_blank" rel="noreferrer" className={className}>
      {content}
    </a>
  );
}
