// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { InspectionParameter, JSONContent } from "@carbon/react";
import { Badge, cn, IconButton } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ReactElement, ReactNode, Ref } from "react";
import { Fragment } from "react";
import { LuEllipsisVertical, LuScan } from "react-icons/lu";
import {
  joinDetails,
  ScreenAppBar,
  ScreenAppBarBack,
  ScreenHeader,
  ScreenHeaderBack
} from "../ScreenHeader";
import { useInspectionScreen } from "./context";
import {
  type InspectionAddSample,
  type InspectionLotAction,
  InspectionLotActions,
  InspectionLotBottomBar,
  type InspectionRunMode
} from "./InspectionLotActions";
import {
  InspectionLotBody,
  InspectionLotMetaBar,
  InspectionLotProduction
} from "./InspectionLotLayout";
import type {
  InspectionGauge,
  InspectionLot,
  InspectionMeasurement,
  InspectionSample,
  InspectionSamplingPlan
} from "./types";
import type { InspectionLotState } from "./useInspectionLotState";

/** A work type with a timer. */
export type InspectionTimerType = "Setup" | "Labor" | "Machine";

/**
 * Which chrome a slot draws for: the header from `op-md`, or the phone app
 * bar below it.
 */
export type ScreenChrome = "header" | "appBar";

/**
 * The way back. `link` is the host's link element (the MES passes a router
 * `Link`); without one it is a button that calls `onClick`.
 */
export type InspectionRunBack = {
  label: ReactNode;
  link?: ReactElement<{ className?: string; children?: ReactNode }>;
  onClick?: () => void;
};

export type InspectionRunProps = {
  mode: InspectionRunMode;
  inspection: InspectionLot;
  /** `useInspectionLotState` of the same lot. */
  lot: InspectionLotState;
  isSerial: boolean;
  features: InspectionSamplingPlan[];
  samples: InspectionSample[];
  measurements: InspectionMeasurement[];
  gauges: InspectionGauge[];
  recentGaugeIds: string[];
  parameters: InspectionParameter[];
  workInstruction: JSONContent | null;
  documentName: string | null;
  /** The host's drawing over the matrix: a PDF with balloons, or a model. */
  drawing?: ReactNode;

  /** Under the lot's number in the header: the item. */
  itemLabel?: string | null;
  /** After the item: the operation or the work center. */
  detail?: string | null;
  /** Header markers beside the status: method version, rework. */
  badges?: ReactNode;
  back?: InspectionRunBack;
  /** Under the lot's number on phones. Defaults to `back.label`. */
  phoneSubtitle?: ReactNode;
  /**
   * The host's viewport, when it knows it: only that chrome mounts (the
   * header, or the app bar and bottom bar), so a slot's ids and test ids
   * exist once. Left out, both mount and the `op-*` classes pick one: the
   * ERP device frame.
   */
  phone?: boolean;

  /** `operation`: the work types with a timer, in order. */
  timerTypes?: readonly InspectionTimerType[];
  /** The host's timer for `type`: a `ScreenHeaderTimer` in its form. */
  renderTimer?: (type: InspectionTimerType, chrome: ScreenChrome) => ReactNode;

  addSample: InspectionAddSample | null;
  reject: InspectionLotAction;
  /** `operation`: absent until every unit has a verdict and both outcomes are there. */
  partial?: InspectionLotAction | null;
  accept: InspectionLotAction;
  /** `operation`: opens the host's action sheet. */
  onMore?: () => void;
  /**
   * `operation`: the host's Complete passed form around a
   * `CompletePassedButton` of the given `variant`, or null when it is off.
   */
  renderCompletePassed?: (variant: "header" | "bar") => ReactNode;

  /** The operation's counts, in the sampling plan popover. */
  production?: { production: number; scrap: number; rework: number };
  /** Markers in the progress strip, e.g. a voided receipt. */
  metaBadges?: ReactNode;
  /** Inline in the progress strip, e.g. the lot's notes. */
  metaNotes?: ReactNode;
  /** Between the header and the lot: the host's start gates. */
  banners?: ReactNode;
  /** The host's sheets and modals. */
  overlays?: ReactNode;
  /** The bottom bar's element: the MES lifts its toasts above it. */
  barRef?: Ref<HTMLDivElement>;
  /** The screen's height: the MES fills the viewport, the ERP its frame. */
  className?: string;
};

// What only a job operation's lot has: its timers, the action sheet, the
// partial verdict and Complete passed.
function operationParts({
  mode,
  timerTypes = [],
  renderTimer,
  partial = null,
  onMore,
  renderCompletePassed
}: InspectionRunProps) {
  if (mode !== "operation") {
    return {
      timers: null,
      partial: null,
      onMore: undefined,
      renderCompletePassed: undefined
    };
  }
  return {
    timers: renderTimer ? { timerTypes, renderTimer } : null,
    partial,
    onMore,
    renderCompletePassed
  };
}

type RunTimers = NonNullable<ReturnType<typeof operationParts>["timers"]>;

function Timers({
  timers,
  chrome
}: {
  timers: RunTimers;
  chrome: ScreenChrome;
}) {
  return (
    <>
      {timers.timerTypes.map((type) => (
        <Fragment key={type}>{timers.renderTimer(type, chrome)}</Fragment>
      ))}
    </>
  );
}

function OperationAppBarActions({
  timers,
  onMore
}: {
  timers: RunTimers | null;
  onMore?: () => void;
}) {
  const { t } = useLingui();
  return (
    <>
      {timers ? <Timers timers={timers} chrome="appBar" /> : null}
      {onMore ? (
        <IconButton
          aria-label={t`More actions`}
          variant="ghost"
          size="lg"
          icon={<LuEllipsisVertical />}
          onClick={onMore}
        />
      ) : null}
    </>
  );
}

function AddSampleAction({ addSample }: { addSample: InspectionAddSample }) {
  const { t } = useLingui();
  return (
    <IconButton
      aria-label={t`Add Sample`}
      variant="ghost"
      size="lg"
      icon={<LuScan />}
      onClick={addSample.onPress}
    />
  );
}

// The phone app bar's end: an operation's timers and action sheet, else Add
// Sample. Null when there is nothing: the bar draws a wrapper for any node.
function appBarActions(props: InspectionRunProps) {
  if (props.mode === "operation") {
    const { timers, onMore } = operationParts(props);
    return <OperationAppBarActions timers={timers} onMore={onMore} />;
  }
  return props.addSample ? (
    <AddSampleAction addSample={props.addSample} />
  ) : null;
}

// Below `op-md`: the lot's number, the way back and the actions.
function RunAppBar(props: InspectionRunProps) {
  const { inspection, back, phoneSubtitle } = props;
  return (
    <ScreenAppBar
      title={inspection.inspectionId}
      subtitle={phoneSubtitle ?? back?.label}
      back={
        back ? (
          <ScreenAppBarBack onClick={back.onClick}>
            {back.link}
          </ScreenAppBarBack>
        ) : undefined
      }
      actions={appBarActions(props)}
    />
  );
}

// From `op-md`: the lot, its status and timers, and the lot's actions.
function RunHeader(props: InspectionRunProps) {
  const { inspection, lot, back, itemLabel, detail, badges } = props;
  const { headerStart } = useInspectionScreen();
  const operation = operationParts(props);
  return (
    <ScreenHeader
      leading={headerStart}
      back={
        back ? (
          <ScreenHeaderBack label={back.label} onClick={back.onClick}>
            {back.link}
          </ScreenHeaderBack>
        ) : undefined
      }
      title={inspection.inspectionId}
      subtitle={joinDetails(itemLabel, detail)}
      badges={
        <>
          {/* Below op-lg the status moves to the progress strip, so the
              lot number keeps its room beside the labeled actions. */}
          <Badge
            variant={lot.statusVariant}
            className="hidden shrink-0 op-lg:inline-flex"
          >
            {lot.statusLabel}
          </Badge>
          {badges}
        </>
      }
      // The header draws the timers' wrapper for any node: none stays null.
      timers={
        operation.timers ? (
          <Timers timers={operation.timers} chrome="header" />
        ) : null
      }
    >
      <InspectionLotActions
        mode={props.mode}
        addSample={props.addSample}
        completePassed={operation.renderCompletePassed?.("header") ?? null}
        reject={props.reject}
        partial={operation.partial}
        accept={props.accept}
        onMore={operation.onMore}
      />
    </ScreenHeader>
  );
}

// The progress strip, and the drawing over the measurement matrix.
function RunBody({
  inspection,
  lot,
  isSerial,
  features,
  samples,
  measurements,
  gauges,
  recentGaugeIds,
  parameters,
  workInstruction,
  documentName,
  drawing,
  production,
  metaBadges,
  metaNotes
}: InspectionRunProps) {
  return (
    <InspectionLotBody
      inspection={inspection}
      lot={lot}
      isSerial={isSerial}
      features={features}
      samples={samples}
      measurements={measurements}
      gauges={gauges}
      recentGaugeIds={recentGaugeIds}
      parameters={parameters}
      workInstruction={workInstruction}
      drawing={drawing}
      metaBar={
        <InspectionLotMetaBar
          inspection={inspection}
          lot={lot}
          documentName={documentName}
          badges={metaBadges}
          details={
            production ? (
              <InspectionLotProduction quantities={production} />
            ) : null
          }
        >
          {metaNotes ? (
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              {metaNotes}
            </span>
          ) : null}
        </InspectionLotMetaBar>
      }
    />
  );
}

// Below `op-md`: the verdict actions in thumb reach.
function RunBottomBar(props: InspectionRunProps) {
  const operation = operationParts(props);
  return (
    <InspectionLotBottomBar
      barRef={props.barRef}
      completePassed={operation.renderCompletePassed?.("bar") ?? null}
      reject={props.reject}
      partial={operation.partial}
      accept={props.accept}
    />
  );
}

/**
 * An inspection lot's whole screen: the header (the phone app bar below
 * `op-md`), the host's banners, the progress strip, the drawing over the
 * measurement matrix, and the phone bottom bar. The MES and the ERP preview
 * both mount it, with their own data, actions and overlays. Wrap it in
 * `InspectionScreenProvider`.
 */
export function InspectionRun(props: InspectionRunProps) {
  const { phone, className, banners, overlays } = props;
  const showHeader = phone !== true;
  const showPhoneChrome = phone !== false;

  return (
    <div
      className={cn(
        "relative flex h-full w-full flex-col overflow-hidden bg-background text-foreground",
        className
      )}
    >
      {showPhoneChrome ? <RunAppBar {...props} /> : null}
      {showHeader ? <RunHeader {...props} /> : null}
      {banners}
      <RunBody {...props} />
      {showPhoneChrome ? <RunBottomBar {...props} /> : null}
      {overlays}
    </div>
  );
}
