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

/**
 * An inspection lot's whole screen: the header (the phone app bar below
 * `op-md`), the host's banners, the progress strip, the drawing over the
 * measurement matrix, and the phone bottom bar. The MES and the ERP preview
 * both mount it, with their own data, actions and overlays. Wrap it in
 * `InspectionScreenProvider`.
 */
export function InspectionRun({
  mode,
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
  itemLabel,
  detail,
  badges,
  back,
  phoneSubtitle,
  phone,
  timerTypes = [],
  renderTimer,
  addSample,
  reject,
  partial = null,
  accept,
  onMore,
  renderCompletePassed,
  production,
  metaBadges,
  metaNotes,
  banners,
  overlays,
  barRef,
  className
}: InspectionRunProps) {
  const { t } = useLingui();
  const { headerStart } = useInspectionScreen();
  const isOperation = mode === "operation";
  const showHeader = phone !== true;
  const showPhoneChrome = phone !== false;

  const timers = (chrome: ScreenChrome) =>
    isOperation && renderTimer
      ? timerTypes.map((type) => (
          <Fragment key={type}>{renderTimer(type, chrome)}</Fragment>
        ))
      : null;

  return (
    <div
      className={cn(
        "relative flex h-full w-full flex-col overflow-hidden bg-background text-foreground",
        className
      )}
    >
      {showPhoneChrome ? (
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
          actions={
            isOperation ? (
              <>
                {timers("appBar")}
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
            ) : addSample ? (
              <IconButton
                aria-label={t`Add Sample`}
                variant="ghost"
                size="lg"
                icon={<LuScan />}
                onClick={addSample.onPress}
              />
            ) : null
          }
        />
      ) : null}

      {showHeader ? (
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
          timers={timers("header")}
        >
          <InspectionLotActions
            mode={mode}
            addSample={addSample}
            completePassed={
              isOperation ? renderCompletePassed?.("header") : null
            }
            reject={reject}
            partial={isOperation ? partial : null}
            accept={accept}
            onMore={isOperation ? onMore : undefined}
          />
        </ScreenHeader>
      ) : null}

      {banners}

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

      {showPhoneChrome ? (
        <InspectionLotBottomBar
          barRef={barRef}
          completePassed={isOperation ? renderCompletePassed?.("bar") : null}
          reject={reject}
          partial={isOperation ? partial : null}
          accept={accept}
        />
      ) : null}

      {overlays}
    </div>
  );
}
