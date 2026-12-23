// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  InspectionParameter,
  InspectionPlanTab,
  JSONContent
} from "@carbon/react";
import {
  Badge,
  cn,
  IconButton,
  InspectionPlanInstructions,
  InspectionPlanParameters,
  InspectionPlanTabs,
  ToggleGroup,
  ToggleGroupItem,
  useViewport
} from "@carbon/react";
import type { InspectionGridLayout } from "@carbon/utils/inspection-entry";
import { useLingui } from "@lingui/react/macro";
import type {
  ClipboardEvent as ReactClipboardEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MutableRefObject,
  ReactNode
} from "react";
import { useMemo, useState } from "react";
import {
  LuCheckCheck,
  LuChevronLeft,
  LuChevronRight,
  LuRows3,
  LuTableProperties
} from "react-icons/lu";
import InspectionGaugePicker from "./InspectionGaugePicker";
import { NumericCell, PassFailCell } from "./InspectionMatrixCells";
import type {
  InspectionGauge,
  InspectionMeasurement,
  InspectionSample,
  InspectionSamplingPlan,
  MeasurementSaveResult
} from "./types";
import type { CellPayload, Characteristic } from "./useInspectionMatrix";
import {
  countVerdicts,
  OVERALL_ROW_ID,
  useBulkEntry,
  useBusyReport,
  useCellSaves,
  useCharacteristics,
  useEntryKeys,
  useGaugePicks,
  useGridLayout,
  useSamplePlacement
} from "./useInspectionMatrix";

type InspectionMeasurementMatrixProps = {
  inspectionId: string;
  isReadOnly: boolean;
  isSerial: boolean;
  features: InspectionSamplingPlan[];
  samples: InspectionSample[];
  measurements: InspectionMeasurement[];
  gauges: InspectionGauge[];
  recentGaugeIds: string[];
  maxSampleSize: number;
  // Lot size caps how many samples can exist — a feature's n is the required
  // minimum, but the inspector may record up to the whole lot.
  lotSize: number;
  // Lot-level acceptance/rejection numbers, used only for the synthetic
  // "Overall result" row shown when the lot has no inspection-document features.
  lotAcceptanceNumber: number;
  lotRejectionNumber: number;
  activeFeatureId: string | null;
  onActiveFeatureChange: (id: string | null) => void;
  onMeasurementSaved: (result: MeasurementSaveResult) => void;
  // Buttons for the toolbar's end: the drawing and collapse toggles.
  toolbarActions?: ReactNode;
  // The plan's parameters (setup to read before measuring), on a Parameters
  // tab beside the characteristics. Passed only when the lot has a plan, so
  // the tab is always there to find, empty or not.
  parameters?: InspectionParameter[];
  // The plan's work instructions, on an Instructions tab. Passed with
  // `parameters`, only when the lot has a plan.
  workInstruction?: JSONContent | null;
  // Matrix position -> sample id, owned by the view so it survives a remount
  // (Hide / Show drawing). A save still running in the old matrix writes
  // here, so the new matrix's next save reuses that sample.
  placementRef?: MutableRefObject<Record<number, string>>;
  // True while any save or bulk run is in flight.
  onBusyChange?: (busy: boolean) => void;
};

// What the matrix's parts draw from: the lot's characteristics and sample
// positions, each cell's reading and the saves that change one.
type MatrixGrid = {
  characteristics: Characteristic[];
  hasFeatures: boolean;
  isReadOnly: boolean;
  isSerial: boolean;
  // One per shown sample position, keyed by its sample once it has one.
  columns: { key: string; label: string }[];
  sampleIdByColumn: Record<number, string>;
  sampleStatus: (sampleIndex: number) => string | undefined;
  bulkRunning: boolean;
  cellStatus: (sampleIndex: number, featureId: string) => string | undefined;
  cellValue: (sampleIndex: number, featureId: string) => number | null;
  persistCell: (
    characteristic: Characteristic,
    sampleIndex: number,
    payload: CellPayload
  ) => Promise<MeasurementSaveResult | null>;
  passAll: (characteristic: Characteristic) => void;
  gauges: InspectionGauge[];
  recentGauges: string[];
  gaugeFor: (featureId: string) => string | null;
  persistGauge: (featureId: string, gaugeId: string | null) => Promise<void>;
  activeFeatureId: string | null;
  onActiveFeatureChange: (id: string | null) => void;
};

type CharacteristicProps = {
  grid: MatrixGrid;
  characteristic: Characteristic;
};

function PassAllButton({ grid, characteristic }: CharacteristicProps) {
  const { t } = useLingui();
  if (characteristic.isNumeric || grid.isReadOnly) return null;
  return (
    <IconButton
      type="button"
      size="sm"
      variant="ghost"
      aria-label={t`Pass all empty cells of ${characteristic.label}`}
      icon={<LuCheckCheck />}
      isDisabled={grid.bulkRunning || grid.columns.length === 0}
      onClick={(event) => {
        event.stopPropagation();
        grid.passAll(characteristic);
      }}
    />
  );
}

function CharacteristicProgress({ grid, characteristic }: CharacteristicProps) {
  const { t } = useLingui();
  const counts = countVerdicts(
    grid.cellStatus,
    grid.columns.length,
    characteristic.featureId
  );
  const complete =
    counts.recorded >= characteristic.sampleSize &&
    counts.failed <= characteristic.acceptanceNumber;
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Badge
        variant={complete ? "green" : "secondary"}
        className="tabular-nums"
      >
        {t`${counts.recorded} of ${characteristic.sampleSize}`}
      </Badge>
      {counts.failed > 0 && (
        <Badge variant="red" className="tabular-nums">
          {t`${counts.failed} failed`}
        </Badge>
      )}
    </span>
  );
}

function CharacteristicHeader({ grid, characteristic }: CharacteristicProps) {
  const isOverall = characteristic.featureId === OVERALL_ROW_ID;
  return (
    <div className="flex items-start gap-3 op-max-md:gap-2">
      {isOverall ? null : (
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-sm font-semibold text-foreground tabular-nums">
          {characteristic.label}
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="line-clamp-2 text-sm font-semibold text-foreground">
          {characteristic.description ??
            (isOverall ? characteristic.label : "—")}
        </div>
        {characteristic.limitsLabel || characteristic.specLabel ? (
          <div className="whitespace-nowrap text-sm tabular-nums text-muted-foreground">
            {characteristic.limitsLabel ?? characteristic.specLabel}
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          <CharacteristicProgress grid={grid} characteristic={characteristic} />
        </div>
      </div>
      <PassAllButton grid={grid} characteristic={characteristic} />
    </div>
  );
}

function CharacteristicGauge({ grid, characteristic }: CharacteristicProps) {
  return (
    <InspectionGaugePicker
      gauges={grid.gauges}
      characteristicLabel={characteristic.label}
      recentGaugeIds={grid.recentGauges}
      gaugeTypeId={characteristic.gaugeTypeId}
      gaugeTypeName={characteristic.gaugeTypeName}
      value={grid.gaugeFor(characteristic.featureId)}
      isReadOnly={grid.isReadOnly}
      onChange={(gaugeId) =>
        grid.persistGauge(characteristic.featureId, gaugeId)
      }
    />
  );
}

// The gauge under a characteristic's name, inside the cell that toggles the
// active characteristic: its clicks must not toggle it.
function HeaderGauge({
  grid,
  characteristic,
  className
}: CharacteristicProps & { className: string }) {
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- only stops the gauge picker's clicks from toggling the row or column; the picker inside is the control
    <div
      className={className}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <CharacteristicGauge grid={grid} characteristic={characteristic} />
    </div>
  );
}

type EntryProps = CharacteristicProps & { sampleIndex: number };

// The reading control for one characteristic × sample: a numeric input or
// pass / fail. The table puts it in a cell; phones in a card.
function Entry({ grid, characteristic, sampleIndex }: EntryProps) {
  const { t } = useLingui();
  const status = grid.cellStatus(sampleIndex, characteristic.featureId);
  const characteristicName =
    characteristic.featureId !== OVERALL_ROW_ID && characteristic.description
      ? `#${characteristic.label} ${characteristic.description}`
      : characteristic.label;
  // An entry cell's name: the characteristic and the sample it is for.
  const entryCellLabel = (characteristic: string, sample: string) =>
    t`${characteristic}, sample ${sample}`;
  const cellLabel = entryCellLabel(
    characteristicName,
    grid.columns[sampleIndex]?.label ?? ""
  );
  return characteristic.isNumeric ? (
    <NumericCell
      ariaLabel={cellLabel}
      disabled={grid.isReadOnly}
      status={status}
      spec={characteristic.spec}
      value={grid.cellValue(sampleIndex, characteristic.featureId)}
      aboveLabel={t`Above the upper limit`}
      belowLabel={t`Below the lower limit`}
      passLabel={t`Pass`}
      failLabel={t`Fail (out of tolerance)`}
      onCommit={(value) =>
        grid.persistCell(characteristic, sampleIndex, { value })
      }
    />
  ) : (
    <PassFailCell
      label={cellLabel}
      disabled={grid.isReadOnly || grid.bulkRunning}
      status={status}
      passLabel={t`Pass`}
      failLabel={t`Fail`}
      onToggle={(passed) =>
        grid.persistCell(characteristic, sampleIndex, { passed })
      }
    />
  );
}

function EntryCell({ grid, characteristic, sampleIndex }: EntryProps) {
  // A serial position whose part was deleted: shown, but takes no entry,
  // and keyboard entry skips it (no entry marker).
  if (grid.isSerial && !grid.sampleIdByColumn[sampleIndex]) {
    return (
      <td className="h-px border-b border-r border-border bg-muted/40 p-0 text-center align-middle text-muted-foreground/50 last:border-r-0">
        —
      </td>
    );
  }
  return (
    <td
      data-entry-cell
      data-attribute={characteristic.isNumeric ? undefined : ""}
      data-feature-id={characteristic.featureId}
      data-sample-index={sampleIndex}
      onFocusCapture={() =>
        grid.hasFeatures && grid.onActiveFeatureChange(characteristic.featureId)
      }
      className="relative h-px border-b border-r border-border p-0 text-center align-middle last:border-r-0"
    >
      <Entry
        grid={grid}
        characteristic={characteristic}
        sampleIndex={sampleIndex}
      />
    </td>
  );
}

// A characteristic's header cell makes it the active one (the drawing shows
// its balloon), by click or keyboard. Not role="button": the cell also holds
// the gauge picker, which a button would hide from assistive tech.
function activeToggle({ grid, characteristic }: CharacteristicProps) {
  const { hasFeatures, onActiveFeatureChange } = grid;
  const isActive =
    hasFeatures && grid.activeFeatureId === characteristic.featureId;
  const toggle = () =>
    onActiveFeatureChange(isActive ? null : characteristic.featureId);
  return {
    isActive,
    cellProps: {
      onClick: () => {
        if (hasFeatures) toggle();
      },
      tabIndex: hasFeatures ? 0 : undefined,
      "aria-current": isActive ? ("true" as const) : undefined,
      onKeyDown: (event: ReactKeyboardEvent) => {
        const isOwnKey =
          event.target === event.currentTarget &&
          (event.key === "Enter" || event.key === " ");
        if (!hasFeatures || !isOwnKey) return;
        event.preventDefault();
        toggle();
      }
    }
  };
}

function ByPartHeaderCell({ grid, characteristic }: CharacteristicProps) {
  const { isActive, cellProps } = activeToggle({ grid, characteristic });
  return (
    <th
      className={cn(
        "min-w-[160px] max-w-[240px] cursor-pointer border-b border-r border-border bg-card px-3 py-2 text-left align-top font-normal last:border-r-0",
        isActive && "bg-accent"
      )}
      {...cellProps}
    >
      <CharacteristicHeader grid={grid} characteristic={characteristic} />
      {grid.hasFeatures ? (
        <HeaderGauge
          grid={grid}
          characteristic={characteristic}
          className="-mx-3 -mb-2 mt-2 min-w-0 border-t border-border [&>*]:min-w-0"
        />
      ) : null}
    </th>
  );
}

function statusDot(status: string | undefined) {
  if (status === "Passed") return "bg-emerald-500";
  if (status === "Failed") return "bg-red-500";
  return "bg-muted-foreground/30";
}

function ByPartSampleCell({
  label,
  status,
  isSerial
}: {
  label: string;
  status: string | undefined;
  isSerial: boolean;
}) {
  return (
    <td className="sticky left-0 z-10 border-b border-r border-border bg-card px-3 py-2">
      <span className="flex items-center gap-2">
        <span
          aria-hidden
          className={cn("size-2 shrink-0 rounded-full", statusDot(status))}
        />
        <span
          className={cn(
            "max-w-[160px] truncate text-sm font-semibold tabular-nums",
            isSerial && "font-mono"
          )}
        >
          {label}
        </span>
      </span>
    </td>
  );
}

// A row per sample, a column per characteristic: for large batches.
function ByPartRows({ grid }: { grid: MatrixGrid }) {
  const { t } = useLingui();
  return (
    <>
      <thead className="sticky top-0 z-20">
        <tr>
          <th className="sticky left-0 z-30 min-w-[96px] op-max-md:min-w-[64px] border-b border-r border-border bg-card px-3 py-2 text-left font-medium text-muted-foreground">
            {t`Sample`}
          </th>
          {grid.characteristics.map((characteristic) => (
            <ByPartHeaderCell
              key={characteristic.featureId}
              grid={grid}
              characteristic={characteristic}
            />
          ))}
        </tr>
      </thead>
      <tbody>
        {grid.columns.map((column, sampleIndex) => (
          // The row is its position: keyed by sample, a first save would
          // remount the row and drop the focus of the next cell.
          <tr key={`sample-${sampleIndex}`}>
            <ByPartSampleCell
              label={column.label}
              status={grid.sampleStatus(sampleIndex)}
              isSerial={grid.isSerial}
            />
            {grid.characteristics.map((characteristic) => (
              <EntryCell
                key={`${characteristic.featureId}-${sampleIndex}`}
                grid={grid}
                characteristic={characteristic}
                sampleIndex={sampleIndex}
              />
            ))}
          </tr>
        ))}
      </tbody>
    </>
  );
}

function ByCharacteristicRow({ grid, characteristic }: CharacteristicProps) {
  const { isActive, cellProps } = activeToggle({ grid, characteristic });
  return (
    <tr className={cn(isActive && "bg-accent/40")}>
      <td
        className={cn(
          "sticky left-0 z-10 cursor-pointer border-b border-r border-border bg-card px-3 py-2 align-top op-max-md:max-w-[150px] op-max-md:px-2",
          isActive && "bg-accent"
        )}
        {...cellProps}
      >
        <CharacteristicHeader grid={grid} characteristic={characteristic} />
        {grid.hasFeatures ? (
          // Phones: the gauge sits under the characteristic.
          <HeaderGauge
            grid={grid}
            characteristic={characteristic}
            className="-mx-2 -mb-2 mt-2 hidden min-w-0 border-t border-border op-max-md:block [&>*]:min-w-0"
          />
        ) : null}
      </td>
      {grid.hasFeatures && (
        <td className="h-px border-b border-r border-border p-0 align-middle op-max-md:hidden">
          <CharacteristicGauge grid={grid} characteristic={characteristic} />
        </td>
      )}
      {grid.columns.map((_, sampleIndex) => (
        <EntryCell
          key={`${characteristic.featureId}-${sampleIndex}`}
          grid={grid}
          characteristic={characteristic}
          sampleIndex={sampleIndex}
        />
      ))}
    </tr>
  );
}

// A row per characteristic, a column per sample.
function ByCharacteristicRows({ grid }: { grid: MatrixGrid }) {
  const { t } = useLingui();
  return (
    <>
      <thead className="sticky top-0 z-20">
        <tr>
          <th className="sticky left-0 z-30 min-w-[220px] op-max-md:w-[150px] op-max-md:min-w-[150px] op-max-md:max-w-[150px] border-b border-r border-border bg-card px-3 py-2 text-left font-medium text-muted-foreground">
            {grid.hasFeatures ? t`Characteristic` : t`Result`}
          </th>
          {grid.hasFeatures && (
            <th className="min-w-[140px] border-b border-r border-border bg-card px-3 py-2 text-left font-medium text-muted-foreground op-max-md:hidden">
              {t`Gauge`}
            </th>
          )}
          {grid.columns.map((column) => (
            <th
              key={column.key}
              className="min-w-[96px] border-b border-r border-border bg-card px-2 py-2 text-center font-medium last:border-r-0"
            >
              <span className="block max-w-[140px] truncate font-mono text-xs">
                {column.label}
              </span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {grid.characteristics.map((characteristic) => (
          <ByCharacteristicRow
            key={characteristic.featureId}
            grid={grid}
            characteristic={characteristic}
          />
        ))}
      </tbody>
    </>
  );
}

function MatrixTable({
  grid,
  layout,
  onPasteCapture
}: {
  grid: MatrixGrid;
  layout: InspectionGridLayout;
  onPasteCapture: (event: ReactClipboardEvent) => void;
}) {
  const { tableRef, onKeyDownCapture } = useEntryKeys();
  return (
    <div
      className="min-h-0 flex-1 overflow-auto op-max-md:scroll-fade-x"
      onKeyDownCapture={onKeyDownCapture}
      onPasteCapture={onPasteCapture}
    >
      <table
        ref={tableRef}
        className="w-full border-separate border-spacing-0 text-sm"
      >
        {layout === "byPart" ? (
          <ByPartRows grid={grid} />
        ) : (
          <ByCharacteristicRows grid={grid} />
        )}
      </table>
    </div>
  );
}

function phoneTabTone(
  selected: boolean,
  { complete, failed }: { complete: boolean; failed: boolean }
) {
  if (selected) return "border-foreground bg-foreground text-background";
  if (failed) {
    return "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300";
  }
  if (complete) {
    return "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  }
  return "border-border bg-card";
}

// Whether every characteristic of a sample has a result, and whether one failed.
function sampleProgress(grid: MatrixGrid, sampleIndex: number) {
  let recorded = 0;
  let failed = false;
  for (const characteristic of grid.characteristics) {
    const status = grid.cellStatus(sampleIndex, characteristic.featureId);
    if (status) recorded += 1;
    if (status === "Failed") failed = true;
  }
  return { complete: recorded === grid.characteristics.length, failed };
}

type PhoneSampleProps = {
  grid: MatrixGrid;
  phoneSample: number;
  onPhoneSampleChange: (sampleIndex: number) => void;
};

function PhoneSampleBar({
  grid,
  phoneSample,
  onPhoneSampleChange
}: PhoneSampleProps) {
  const { t } = useLingui();
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-2 py-2">
      <IconButton
        aria-label={t`Previous sample`}
        variant="ghost"
        size="lg"
        icon={<LuChevronLeft />}
        isDisabled={phoneSample === 0}
        onClick={() => onPhoneSampleChange(phoneSample - 1)}
      />
      <div
        role="tablist"
        aria-label={t`Samples`}
        className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto scrollbar-hide"
      >
        {grid.columns.map((column, sampleIndex) => (
          <button
            key={column.key}
            type="button"
            role="tab"
            aria-selected={sampleIndex === phoneSample}
            onClick={() => onPhoneSampleChange(sampleIndex)}
            className={cn(
              "h-11 min-w-11 shrink-0 rounded-lg border px-3 text-sm font-medium tabular-nums transition-colors",
              phoneTabTone(
                sampleIndex === phoneSample,
                sampleProgress(grid, sampleIndex)
              )
            )}
          >
            {column.label}
          </button>
        ))}
      </div>
      <IconButton
        aria-label={t`Next sample`}
        variant="ghost"
        size="lg"
        icon={<LuChevronRight />}
        isDisabled={phoneSample >= grid.columns.length - 1}
        onClick={() => onPhoneSampleChange(phoneSample + 1)}
      />
    </div>
  );
}

function PhoneCharacteristicCard({
  grid,
  characteristic,
  sampleIndex
}: EntryProps) {
  const isOverall = characteristic.featureId === OVERALL_ROW_ID;
  return (
    <li className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3">
      <CharacteristicHeader grid={grid} characteristic={characteristic} />
      {/* Gauge and reading side by side: one row per card. */}
      <div className="grid grid-cols-2 gap-2 [&>*]:min-h-14 [&>*]:overflow-hidden [&>*]:rounded-lg [&>*]:border [&>*]:border-border">
        {isOverall ? null : (
          <div className="[&_button]:min-w-0 [&_button]:min-h-14">
            <CharacteristicGauge grid={grid} characteristic={characteristic} />
          </div>
        )}
        <div
          className={cn(
            "relative [&_input]:min-h-14 [&_input]:min-w-0 [&_input]:text-lg",
            isOverall && "col-span-2"
          )}
        >
          <Entry
            grid={grid}
            characteristic={characteristic}
            sampleIndex={sampleIndex}
          />
        </div>
      </div>
    </li>
  );
}

// Phones: one sample at a time, a card per characteristic. A grid of
// samples × characteristics leaves no room for the characteristic's name
// (the instruction) or a thumb-sized entry at 390px.
function PhoneMatrix({
  grid,
  phoneSample,
  onPhoneSampleChange
}: PhoneSampleProps) {
  const { t } = useLingui();
  const removed = grid.isSerial && !grid.sampleIdByColumn[phoneSample];
  return (
    <>
      <PhoneSampleBar
        grid={grid}
        phoneSample={phoneSample}
        onPhoneSampleChange={onPhoneSampleChange}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {removed ? (
          <p className="p-8 text-center text-sm text-muted-foreground">
            {t`This sample's part was removed.`}
          </p>
        ) : (
          <ul className="flex flex-col gap-3 p-3">
            {grid.characteristics.map((characteristic) => (
              <PhoneCharacteristicCard
                key={characteristic.featureId}
                grid={grid}
                characteristic={characteristic}
                sampleIndex={phoneSample}
              />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function LayoutToggle({
  layout,
  onLayoutChange
}: {
  layout: InspectionGridLayout;
  onLayoutChange: (value: string) => void;
}) {
  const { t } = useLingui();
  return (
    <ToggleGroup
      type="single"
      size="sm"
      value={layout}
      onValueChange={onLayoutChange}
      aria-label={t`Grid layout`}
    >
      <ToggleGroupItem value="byCharacteristic">
        <LuRows3 className="mr-1.5 size-4" />
        <span>{t`By characteristic`}</span>
      </ToggleGroupItem>
      <ToggleGroupItem value="byPart">
        <LuTableProperties className="mr-1.5 size-4" />
        <span>{t`By part`}</span>
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

function MatrixToolbar({
  tab,
  onTabChange,
  hasPlan,
  characteristicsTitle,
  failedReadings,
  bulkProgress,
  layoutToggle,
  toolbarActions
}: {
  tab: InspectionPlanTab;
  onTabChange: (tab: InspectionPlanTab) => void;
  hasPlan: boolean;
  characteristicsTitle: string;
  failedReadings: number;
  bulkProgress: { done: number; total: number } | null;
  layoutToggle: ReactNode;
  toolbarActions?: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <div className="flex min-h-10 flex-shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
      <span className="flex min-w-0 items-center gap-2">
        {hasPlan ? (
          <InspectionPlanTabs
            value={tab}
            onValueChange={onTabChange}
            characteristicsLabel={characteristicsTitle}
            className="op-max-md:w-auto op-max-md:px-0"
          />
        ) : (
          <span className="truncate text-sm font-medium text-foreground">
            {characteristicsTitle}
          </span>
        )}
        {failedReadings > 0 && (
          <Badge variant="red" className="tabular-nums">
            {t`${failedReadings} failed`}
          </Badge>
        )}
        {bulkProgress && (
          <Badge variant="secondary" className="tabular-nums">
            {t`Saving ${bulkProgress.done}/${bulkProgress.total}`}
          </Badge>
        )}
      </span>
      <span className="flex items-center gap-1">
        {layoutToggle}
        {toolbarActions}
      </span>
    </div>
  );
}

function MatrixContent({
  grid,
  tab,
  parameters,
  workInstruction,
  isPhone,
  layout,
  onPasteCapture,
  phoneSample,
  onPhoneSampleChange
}: PhoneSampleProps & {
  tab: InspectionPlanTab;
  parameters?: InspectionParameter[];
  workInstruction?: JSONContent | null;
  isPhone: boolean;
  layout: InspectionGridLayout;
  onPasteCapture: (event: ReactClipboardEvent) => void;
}) {
  const { t } = useLingui();
  if (parameters !== undefined && tab === "instructions") {
    return (
      <InspectionPlanInstructions workInstruction={workInstruction} size="lg" />
    );
  }
  if (parameters !== undefined && tab === "parameters") {
    return <InspectionPlanParameters parameters={parameters} size="lg" />;
  }
  if (grid.columns.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center text-sm text-muted-foreground">
        {grid.isSerial
          ? t`Scan a tracked entity to add the first sample column.`
          : t`No samples required.`}
      </div>
    );
  }
  if (isPhone) {
    return (
      <PhoneMatrix
        grid={grid}
        phoneSample={phoneSample}
        onPhoneSampleChange={onPhoneSampleChange}
      />
    );
  }
  return (
    <MatrixTable grid={grid} layout={layout} onPasteCapture={onPasteCapture} />
  );
}

// The name of each shown sample position: its number, or a serial lot's part.
function useSampleColumns({
  columnCount,
  isSerial,
  sampleAt,
  positionKey
}: {
  columnCount: number;
  isSerial: boolean;
  sampleAt: (sampleIndex: number) => InspectionSample | undefined;
  positionKey: (sampleIndex: number) => string;
}) {
  const { t } = useLingui();
  return useMemo(
    () =>
      Array.from({ length: columnCount }, (_, index) => {
        const key = positionKey(index);
        if (!isSerial) return { key, label: `${index + 1}` };
        const sample = sampleAt(index);
        if (!sample) return { key, label: t`Removed` };
        // MES entity display convention (AssemblyView precedent): readableId,
        // else the first 8 characters of the entity id.
        const entityLabel =
          sample.trackedEntity?.readableId ??
          sample.trackedEntityId?.slice(0, 8);
        return { key, label: entityLabel ?? `${index + 1}` };
      }),
    [columnCount, sampleAt, positionKey, isSerial, t]
  );
}

// Serial lots get one sample per scanned entity; non-serial lots show up to
// the max required n plus one spare, growing as samples are used, capped at
// the lot size. n is a minimum — recording MORE is always allowed.
function shownColumnCount({
  isSerial,
  isReadOnly,
  knownSampleCount,
  maxSampleSize,
  lotSize
}: {
  isSerial: boolean;
  isReadOnly: boolean;
  knownSampleCount: number;
  maxSampleSize: number;
  lotSize: number;
}) {
  if (isSerial) return knownSampleCount;
  const spare = isReadOnly ? 0 : 1;
  return Math.min(lotSize, Math.max(maxSampleSize, knownSampleCount + spare));
}

// Shop-floor features × samples matrix, with a transposed "by part" layout for
// large batches. Implements the same per-cell quiet POST contract as the ERP
// grid (measurement route for feature cells, sample route for the "Overall
// result" row) with plain touch-sized cells instead of the ERP Table.
const InspectionMeasurementMatrix = ({
  inspectionId,
  isReadOnly,
  isSerial,
  features,
  samples,
  measurements,
  gauges,
  recentGaugeIds,
  maxSampleSize,
  lotSize,
  lotAcceptanceNumber,
  lotRejectionNumber,
  activeFeatureId,
  onActiveFeatureChange,
  onMeasurementSaved,
  toolbarActions,
  parameters,
  workInstruction,
  placementRef,
  onBusyChange
}: InspectionMeasurementMatrixProps) => {
  const [tab, setTab] = useState<InspectionPlanTab>("characteristics");
  const { t } = useLingui();

  const { characteristics, hasFeatures } = useCharacteristics({
    features,
    maxSampleSize,
    lotAcceptanceNumber,
    lotRejectionNumber
  });
  const placement = useSamplePlacement({ samples, isSerial, placementRef });
  const { sampleById, sampleIdByColumn, sampleIdRef, knownSampleCount } =
    placement;
  const columnCount = shownColumnCount({
    isSerial,
    isReadOnly,
    knownSampleCount,
    maxSampleSize,
    lotSize
  });

  // Phones measure one sample at a time (see `PhoneMatrix`).
  const { isPhone } = useViewport();
  const [phoneSampleChoice, setPhoneSample] = useState(0);
  const phoneSample = Math.min(phoneSampleChoice, Math.max(0, columnCount - 1));

  const { layout, onLayoutChange } = useGridLayout(
    columnCount,
    characteristics.length
  );
  const busy = useBusyReport(onBusyChange);
  const { cellStatus, cellValue, persistCell, sampleStatusById } = useCellSaves(
    {
      inspectionId,
      isSerial,
      measurements,
      placement,
      busy,
      onMeasurementSaved
    }
  );
  const { bulkProgress, passAll, onPasteCapture } = useBulkEntry({
    characteristics,
    columnCount,
    knownSampleCount,
    isSerial,
    isReadOnly,
    lotSize,
    layout,
    sampleIdRef,
    cellStatus,
    persistCell,
    busy
  });
  const { gaugeFor, recentGauges, persistGauge } = useGaugePicks({
    inspectionId,
    features,
    recentGaugeIds
  });
  const columns = useSampleColumns({
    columnCount,
    isSerial,
    sampleAt: placement.sampleAt,
    positionKey: placement.positionKey
  });

  const failedReadings = characteristics.reduce(
    (sum, characteristic) =>
      sum +
      countVerdicts(cellStatus, columnCount, characteristic.featureId).failed,
    0
  );

  const grid: MatrixGrid = {
    characteristics,
    hasFeatures,
    isReadOnly,
    isSerial,
    columns,
    sampleIdByColumn,
    sampleStatus: (sampleIndex) => {
      const sampleId = sampleIdByColumn[sampleIndex];
      return sampleId
        ? (sampleStatusById[sampleId] ?? sampleById.get(sampleId)?.status)
        : undefined;
    },
    bulkRunning: bulkProgress !== null,
    cellStatus,
    cellValue,
    persistCell,
    passAll,
    gauges,
    recentGauges,
    gaugeFor,
    persistGauge,
    activeFeatureId,
    onActiveFeatureChange
  };

  const hasPlan = parameters !== undefined;
  const showsGrid = !hasPlan || tab === "characteristics";

  return (
    <>
      <MatrixToolbar
        tab={tab}
        onTabChange={setTab}
        hasPlan={hasPlan}
        characteristicsTitle={
          hasFeatures
            ? `${t`Characteristics`} (${characteristics.length})`
            : t`Result`
        }
        failedReadings={failedReadings}
        bulkProgress={bulkProgress}
        layoutToggle={
          columnCount > 0 && !isPhone && showsGrid ? (
            <LayoutToggle layout={layout} onLayoutChange={onLayoutChange} />
          ) : null
        }
        toolbarActions={toolbarActions}
      />
      <MatrixContent
        grid={grid}
        tab={tab}
        parameters={parameters}
        workInstruction={workInstruction}
        isPhone={isPhone}
        layout={layout}
        onPasteCapture={onPasteCapture}
        phoneSample={phoneSample}
        onPhoneSampleChange={setPhoneSample}
      />
    </>
  );
};

export default InspectionMeasurementMatrix;
