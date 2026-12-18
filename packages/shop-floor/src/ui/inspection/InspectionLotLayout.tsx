// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { round } from "@carbon/database/precision";
import type { InspectionParameter, JSONContent } from "@carbon/react";
import {
  Badge,
  cn,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  usePaneResize,
  useViewport
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import {
  LuChevronDown,
  LuChevronUp,
  LuEye,
  LuEyeOff,
  LuInfo
} from "react-icons/lu";
import { useInspectionScreen } from "./context";
import InspectionMeasurementMatrix from "./InspectionMeasurementMatrix";
import type {
  InspectionGauge,
  InspectionLot,
  InspectionMeasurement,
  InspectionSample,
  InspectionSamplingPlan
} from "./types";
import type { InspectionLotState } from "./useInspectionLotState";

/**
 * The desktop header of a lot view, in three zones: where you are (the host's
 * `headerStart`, its `back` link, the lot's number over its item and `detail`,
 * an operation or a work center), its `timers` beside that, and the view's own
 * actions (`children`) at the right, the one filled finishing action last.
 * Phones use the app bar.
 */
export function InspectionLotHeader({
  inspection,
  lot,
  itemLabel,
  detail,
  badge,
  back,
  timers,
  children
}: {
  inspection: InspectionLot;
  lot: InspectionLotState;
  itemLabel: string | null | undefined;
  detail?: string | null;
  /** Marks the operation itself, e.g. a rework or correction. */
  badge?: ReactNode;
  /** The host's way back: a link, after `headerStart`. */
  back?: ReactNode;
  /** `InspectionTimerButton`s, beside the lot's number. */
  timers?: ReactNode;
  children: ReactNode;
}) {
  const { isPhone } = useViewport();
  const { headerStart } = useInspectionScreen();
  if (isPhone) return null;

  const subtitle = [itemLabel, detail].filter(Boolean).join(" · ");

  return (
    <header className="flex h-16 shrink-0 items-center gap-3 border-b border-border bg-card px-3 op-max-md:hidden op-lg:px-4">
      {headerStart || back ? (
        <>
          <div className="flex shrink-0 items-center gap-1">
            {headerStart}
            {back}
          </div>
          <div aria-hidden className="h-8 w-px shrink-0 bg-border" />
        </>
      ) : null}

      {/* The lot number and its badges never give way: the column's minimum
          width is theirs. Only the subtitle does: it may break anywhere (so
          it adds nothing to that minimum) and is clamped to one line. */}
      <div className="flex flex-col justify-center">
        <div className="flex items-center gap-2 [&>*]:shrink-0">
          <h1 className="whitespace-nowrap text-base font-semibold leading-tight tracking-tight">
            {inspection.inspectionId}
          </h1>
          {/* Below lg the status moves to the progress strip, so the lot
              number keeps its room beside the labeled actions. */}
          <Badge
            variant={lot.statusVariant}
            className="hidden shrink-0 op-lg:inline-flex"
          >
            {lot.statusLabel}
          </Badge>
          {badge}
        </div>
        {subtitle ? (
          <p className="line-clamp-1 text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">
            {subtitle}
          </p>
        ) : null}
      </div>

      {timers ? (
        <div className="ml-2 flex shrink-0 items-center gap-2">{timers}</div>
      ) : null}

      <div className="flex-1" />
      <div className="flex shrink-0 items-center gap-1.5">{children}</div>
    </header>
  );
}

/**
 * The lot's progress under the header: how many samples are in and how many
 * failed, and the lot. The sampling plan (Ac / Re, code letter, plan, lot
 * size, document) and `details` sit behind the info button: the inspector
 * needs them to settle a dispute, not to measure. `children` stay inline.
 */
export function InspectionLotMetaBar({
  inspection,
  lot,
  documentName,
  badges,
  details,
  children
}: {
  inspection: InspectionLot;
  lot: InspectionLotState;
  documentName: string | null;
  badges?: ReactNode;
  /** Extra facts for the plan popover, e.g. production counts. */
  details?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useLingui();
  const size = Math.max(1, inspection.sampleSize);
  return (
    <div className="flex min-h-11 shrink-0 items-center gap-x-3 gap-y-1 border-b border-border bg-card px-4 py-1.5 op-max-md:flex-wrap op-lg:px-5">
      <Badge variant={lot.statusVariant} className="shrink-0 op-lg:hidden">
        {lot.statusLabel}
      </Badge>
      {badges}
      <div className="flex min-w-0 items-center gap-2">
        <div
          role="progressbar"
          aria-label={t`Samples inspected`}
          aria-valuemin={0}
          aria-valuemax={inspection.sampleSize}
          aria-valuenow={lot.inspected}
          className="flex h-1.5 w-12 shrink-0 overflow-hidden rounded-full bg-muted op-sm:w-20"
        >
          <div
            className="h-full bg-emerald-500"
            style={{ width: `${(lot.passes / size) * 100}%` }}
          />
          <div
            className="h-full bg-red-500"
            style={{ width: `${(lot.fails / size) * 100}%` }}
          />
        </div>
        <span className="whitespace-nowrap text-sm tabular-nums">
          <Trans>
            {lot.inspected} of {inspection.sampleSize} inspected
          </Trans>
        </span>
        {lot.fails > 0 && (
          <span className="whitespace-nowrap text-sm font-medium text-red-600 tabular-nums dark:text-red-400">
            <Trans>{lot.fails} failed</Trans>
          </span>
        )}
      </div>
      {/* Why Accept is off, where it can be read on a touch screen. */}
      {!lot.isLocked && !lot.canAccept ? (
        <span className="min-w-0 truncate text-sm text-muted-foreground op-max-md:order-last op-max-md:basis-full">
          {lot.failedStatistically ? (
            <Trans>Over the reject limit: this lot can only be rejected.</Trans>
          ) : lot.gridBusy ? (
            <Trans>Saving readings…</Trans>
          ) : (
            <Trans>Accept unlocks when every sample is recorded in spec.</Trans>
          )}
        </span>
      ) : null}
      {children}
      <div className="flex-1" />
      <Popover>
        <PopoverTrigger asChild>
          <IconButton
            aria-label={t`Sampling plan`}
            variant="ghost"
            size="md"
            icon={<LuInfo />}
            className="-mr-1.5 size-9 shrink-0"
          />
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72 p-0">
          <dl className="divide-y divide-border text-sm [&>div]:flex [&>div]:justify-between [&>div]:gap-4 [&>div]:px-4 [&>div]:py-2.5 [&_dt]:text-muted-foreground [&_dd]:text-right [&_dd]:tabular-nums">
            <div>
              <dt>
                <Trans>Plan</Trans>
              </dt>
              <dd>{lot.planSummary}</dd>
            </div>
            <div>
              <dt>
                <Trans>Accept / reject at</Trans>
              </dt>
              <dd>
                {inspection.acceptanceNumber} / {inspection.rejectionNumber}
                {inspection.codeLetter ? ` · ${inspection.codeLetter}` : ""}
              </dd>
            </div>
            <div>
              <dt>
                <Trans>Lot size</Trans>
              </dt>
              <dd>{inspection.lotSize}</dd>
            </div>
            {documentName ? (
              <div>
                <dt>
                  <Trans>Drawing</Trans>
                </dt>
                <dd className="min-w-0 truncate">{documentName}</dd>
              </div>
            ) : null}
            {details}
          </dl>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/**
 * The operation's counts, a row of the meta bar's sampling plan popover: pass
 * it as `InspectionLotMetaBar`'s `details`.
 */
export function InspectionLotProduction({
  quantities
}: {
  quantities: { production: number; scrap: number; rework: number };
}) {
  return (
    <div>
      <dt>
        <Trans>Completed · scrap · rework</Trans>
      </dt>
      <dd>
        {quantities.production} · {quantities.scrap} · {quantities.rework}
      </dd>
    </div>
  );
}

// The drawing pane keeps a pinned height while the matrix is expanded; a
// draggable splitter trades space between them (the ERP InspectionView's
// layout).
const STACK_SPLITTER_H = 8;
const MIN_PDF_PANE_PX = 160;

/** While the matrix is expanded it keeps at least half the stack. */
function clampPdfPaneHeight(
  pdfPx: number,
  stackH: number,
  gridExpanded: boolean
): number {
  if (!gridExpanded || stackH <= STACK_SPLITTER_H + MIN_PDF_PANE_PX) {
    return Math.max(MIN_PDF_PANE_PX, pdfPx);
  }
  const minGrid = stackH * 0.5;
  const maxPdf = Math.max(MIN_PDF_PANE_PX, stackH - STACK_SPLITTER_H - minGrid);
  return Math.min(maxPdf, Math.max(MIN_PDF_PANE_PX, pdfPx));
}

/**
 * The meta bar and the body of a lot view: the drawing (a PDF with balloons,
 * or the model of a PMI plan) over the measurement matrix, or the matrix
 * alone. On phones both scroll with the page.
 */
export function InspectionLotBody({
  inspection,
  lot,
  metaBar,
  isSerial,
  features,
  samples,
  measurements,
  gauges,
  recentGaugeIds,
  parameters,
  workInstruction,
  drawing
}: {
  inspection: InspectionLot;
  lot: InspectionLotState;
  metaBar: ReactNode;
  isSerial: boolean;
  features: InspectionSamplingPlan[];
  samples: InspectionSample[];
  measurements: InspectionMeasurement[];
  gauges: InspectionGauge[];
  recentGaugeIds: string[];
  parameters: InspectionParameter[];
  workInstruction: JSONContent | null;
  /**
   * The drawing over the matrix while `lot.showDrawing`: the host's PDF with
   * the lot's balloons, or a PMI plan's model, linked to `lot.activeFeatureId`.
   */
  drawing?: ReactNode;
}) {
  const { t } = useLingui();
  const { showDrawing, hasDrawing, gridBusy, toggleDrawing } = lot;

  const [gridExpanded, setGridExpanded] = useState(true);
  const [pdfPaneHeightPx, setPdfPaneHeightPx] = useState(360);
  const [stackHeightPx, setStackHeightPx] = useState(0);
  // Until the user drags the splitter, the drawing takes ~45% of the measured
  // stack (capped by the matrix's half-stack minimum).
  const hasUserResizedRef = useRef(false);
  const stackRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!stackRef.current) return;
    const el = stackRef.current;
    const ro = new ResizeObserver(() => {
      const h = el.clientHeight;
      setStackHeightPx(h);
      setPdfPaneHeightPx((prev) =>
        clampPdfPaneHeight(
          hasUserResizedRef.current ? prev : h * 0.45,
          h,
          gridExpanded
        )
      );
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [gridExpanded, showDrawing]);

  const splitResize = usePaneResize({
    height: pdfPaneHeightPx,
    clamp: (height) => clampPdfPaneHeight(height, stackHeightPx, gridExpanded),
    enabled: gridExpanded && stackHeightPx > 0,
    onStart: () => {
      hasUserResizedRef.current = true;
    },
    onCommit: setPdfPaneHeightPx
  });

  const matrix = (toolbarActions?: ReactNode) => (
    <InspectionMeasurementMatrix
      parameters={inspection.inspectionDocumentId ? parameters : undefined}
      workInstruction={workInstruction}
      inspectionId={inspection.id}
      isReadOnly={lot.isLocked}
      isSerial={isSerial}
      features={features}
      samples={samples}
      measurements={measurements}
      gauges={gauges}
      recentGaugeIds={recentGaugeIds}
      maxSampleSize={lot.maxSampleSize}
      lotSize={inspection.lotSize}
      lotAcceptanceNumber={inspection.acceptanceNumber}
      lotRejectionNumber={inspection.rejectionNumber}
      activeFeatureId={lot.activeFeatureId}
      onActiveFeatureChange={lot.setActiveFeatureId}
      onMeasurementSaved={lot.onMeasurementSaved}
      placementRef={lot.placementRef}
      onBusyChange={lot.setGridBusy}
      toolbarActions={toolbarActions}
    />
  );

  return (
    // Phones: the meta bar scrolls away with the body.
    <div className="contents op-max-md:flex op-max-md:min-h-0 op-max-md:flex-1 op-max-md:flex-col op-max-md:overflow-y-auto">
      {metaBar}

      {showDrawing ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 pb-4 pt-2">
          <div
            ref={stackRef}
            className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden"
          >
            {/* The drawing — pinned height while the matrix is expanded */}
            <div
              ref={splitResize.paneRef}
              className={cn(
                "flex min-h-0 min-w-full flex-col overflow-hidden rounded-lg border bg-muted",
                gridExpanded ? "shrink-0" : "min-h-[220px] flex-1"
              )}
              style={{
                ...(gridExpanded ? { height: pdfPaneHeightPx } : undefined),
                minWidth: "100%"
              }}
            >
              {drawing}
            </div>

            {gridExpanded ? (
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label={t`Drag to resize drawing and characteristics`}
                aria-valuenow={round(pdfPaneHeightPx, 0)}
                className={cn(
                  "group flex h-2 shrink-0 cursor-row-resize touch-none items-center justify-center rounded-md px-2 hover:bg-muted/80 pointer-coarse:h-6 pointer-coarse:hit-area",
                  splitResize.isResizing && "bg-muted"
                )}
                {...splitResize.handleProps}
              >
                <span className="h-1 w-14 shrink-0 rounded-full bg-muted-foreground/40 group-hover:bg-muted-foreground/65" />
              </div>
            ) : null}

            {/* The matrix — collapsible bottom panel */}
            <div
              className={cn(
                "flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card",
                gridExpanded ? "min-h-0 flex-1" : "max-h-[14rem] shrink-0"
              )}
              style={
                gridExpanded && stackHeightPx > 0
                  ? { minHeight: stackHeightPx * 0.5 }
                  : undefined
              }
            >
              {matrix(
                <>
                  <IconButton
                    type="button"
                    variant="ghost"
                    aria-label={t`Hide drawing`}
                    title={t`Hide drawing`}
                    icon={<LuEyeOff className="h-4 w-4" />}
                    isDisabled={gridBusy}
                    onClick={toggleDrawing}
                  />
                  <IconButton
                    type="button"
                    variant="ghost"
                    aria-expanded={gridExpanded}
                    aria-label={
                      gridExpanded
                        ? t`Collapse characteristics table`
                        : t`Expand characteristics table`
                    }
                    icon={
                      gridExpanded ? (
                        <LuChevronDown className="h-4 w-4" />
                      ) : (
                        <LuChevronUp className="h-4 w-4" />
                      )
                    }
                    onClick={() => setGridExpanded((v) => !v)}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      ) : (
        // No drawing: the matrix runs edge to edge, no inset card.
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden op-max-md:flex-none op-max-md:overflow-visible">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card op-max-md:flex-initial">
            {matrix(
              hasDrawing ? (
                <IconButton
                  type="button"
                  variant="ghost"
                  aria-label={t`Show drawing`}
                  title={t`Show drawing`}
                  icon={<LuEye className="h-4 w-4" />}
                  isDisabled={gridBusy}
                  onClick={toggleDrawing}
                />
              ) : undefined
            )}
          </div>
        </div>
      )}
    </div>
  );
}
