// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import {
  CardDescription,
  CardTitle,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  HStack,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useUiScale,
  VStack
} from "@carbon/react";
import type { ChartConfig } from "@carbon/react/Chart";
import { ChartContainer, ChartTooltip } from "@carbon/react/Chart";
import { getTestId } from "@carbon/testing";
import { formatDate } from "@carbon/utils/date";
import { startOfPlanningWeek } from "@carbon/utils/datetime";
import { TEXT_SIZES } from "@carbon/utils/ui-scale";
import { getLocalTimeZone, parseDate, today } from "@internationalized/date";
import { useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import { memo, useDeferredValue, useEffect, useMemo, useState } from "react";
import { useFetcher, useLoaderData } from "react-router";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  XAxis,
  YAxis
} from "recharts";
import type { z } from "zod";
import { Hidden, Item, Location, Number, Submit } from "~/components/Form";
import {
  useCompanySettings,
  usePermissions,
  useQuantityFormatter
} from "~/hooks";
import { demandProjectionValidator } from "~/modules/production/production.models";
import { planningWeekNumber } from "~/modules/production/ui/Planning/planning-week-number";
import { path } from "~/utils/path";

type LoaderData = {
  periods?: Array<{ id: string; name?: string; startDate: string }>;
  initialValues?: z.infer<typeof demandProjectionValidator>;
};

type DemandProjectionsFormProps = {
  initialValues?: z.infer<typeof demandProjectionValidator>;
  consumedValues?: Record<number, number>;
  isEditing?: boolean;
  open?: boolean;
  onClose: () => void;
};

const WEEK_COUNT = 52;
const QUARTERS = [
  { value: "q1", start: 0, end: 13 },
  { value: "q2", start: 13, end: 26 },
  { value: "q3", start: 26, end: 39 },
  { value: "q4", start: 39, end: 52 }
] as const;

// Coerce the react-aria onChange value (or an initialValues entry) to a finite
// number. NOTE: the imported `Number` form component SHADOWS the global Number
// in this file, so we use parseFloat / isFinite / unary + instead of Number().
// Compact axis ticks (1.5K, 6K, 1.2M) so a 4- to 7-digit total still fits the
// fixed axis width. Module-level so useNumberFormatter keeps one instance.
const COMPACT_TICK_OPTIONS: Intl.NumberFormatOptions = {
  notation: "compact",
  compactDisplay: "short"
};

// Recharts 2 has no width="auto", and a compact label's width depends on the
// locale ("6K", "6000", "100.000", "10 लाख"), so each Y axis is sized from its
// widest likely tick. Recharts' ticks are round values between 0 and about
// 1.5x the max, and a compact label's width depends on its tier and digit
// count, so every eighth of the max up to 1.5x is measured: that reaches each
// tier a tick can land in ("400 mil" next to "1,6 M"). Ticks are text-xs
// (0.75rem), so the font follows the text size setting. Canvas measures the
// real font; the estimate covers SSR.
const AXIS_TICK_SAMPLES = Array.from({ length: 12 }, (_, i) => (i + 1) / 8);
const AXIS_TICK_REM = 0.75;
const AXIS_TICK_GAP_PX = 12;
const AXIS_MIN_WIDTH_PX = 32;
let tickMeasureContext: CanvasRenderingContext2D | null | undefined;

function measureTickLabel(label: string, fontPx: number) {
  if (typeof document === "undefined") return label.length * fontPx * 0.6;
  if (tickMeasureContext === undefined) {
    tickMeasureContext = document.createElement("canvas").getContext("2d");
  }
  if (!tickMeasureContext) return label.length * fontPx * 0.6;
  tickMeasureContext.font = `${fontPx}px ${getComputedStyle(document.body).fontFamily}`;
  return tickMeasureContext.measureText(label).width;
}

function yAxisWidth(
  max: number,
  format: (value: number) => string,
  fontPx: number
) {
  const widest = AXIS_TICK_SAMPLES.reduce(
    (width, k) => Math.max(width, measureTickLabel(format(max * k), fontPx)),
    0
  );
  return Math.max(AXIS_MIN_WIDTH_PX, widest + AXIS_TICK_GAP_PX);
}

const toFinite = (value: unknown): number => {
  if (typeof value === "number") return isFinite(value) ? value : 0;
  const parsed = parseFloat(String(value ?? ""));
  return isFinite(parsed) ? parsed : 0;
};

const DemandProjectionsForm = ({
  initialValues: propInitialValues,
  consumedValues,
  isEditing = false,
  open = true,
  onClose
}: DemandProjectionsFormProps) => {
  const permissions = usePermissions();
  const { t, i18n } = useLingui();
  const numberFormatter = useNumberFormatter();
  const formatQuantity = useQuantityFormatter();
  const fetcher = useFetcher<{ id: string }>();
  const loaderData = useLoaderData<LoaderData>();
  const periods = loaderData?.periods ?? [];
  const initialValues = loaderData?.initialValues ??
    propInitialValues ?? {
      itemId: "",
      locationId: "",
      ...Object.fromEntries(
        Array.from({ length: WEEK_COUNT }, (_, i) => [`week${i}`, 0])
      )
    };

  const isDisabled = isEditing
    ? !permissions.has(Permissions.Production.DemandForecasts.Edit)
    : !permissions.has(Permissions.Production.DemandForecasts.Create);

  const companySettings = useCompanySettings();
  const useCalendarWeeks = companySettings?.useCalendarWeeks ?? false;
  // Each column is the week its hidden `weekStarts[i]` posts: the loader's
  // period, else the browser's week (the form posts no week without one).
  const firstWeek = startOfPlanningWeek(
    today(getLocalTimeZone()),
    companySettings?.planningWeekStartDay ?? "Sunday"
  ).toString();
  const weekStarts = Array.from(
    { length: WEEK_COUNT },
    (_, i) =>
      periods[i]?.startDate ?? parseDate(firstWeek).add({ weeks: i }).toString()
  );
  // The number each week is headed with: 1, 2, … from this week, or the
  // calendar week of the year when the company plans by calendar week.
  const weekNumbers = weekStarts.map((weekStart, i) =>
    planningWeekNumber(weekStart, i, useCalendarWeeks)
  );
  const weekLabels = weekNumbers.map((weekNumber, i) => {
    const formattedDate = formatDate(
      weekStarts[i],
      { month: "numeric", day: "numeric" },
      i18n.locale
    );
    return t`Week ${weekNumber} (${formattedDate})`;
  });

  // Local mirror of the 52 week inputs, seeded from initialValues, that drives
  // the summary chart. The Number inputs remain the source of truth for submit;
  // this state exists only for visualization.
  const [weekValues, setWeekValues] = useState<number[]>(() =>
    Array.from({ length: WEEK_COUNT }, (_, i) =>
      toFinite((initialValues as Record<string, unknown>)[`week${i}`])
    )
  );

  // Re-seed the chart when the drawer is reused for a different projection
  // (same route, new item/location) — otherwise it keeps the prior values.
  useEffect(() => {
    setWeekValues(
      Array.from({ length: WEEK_COUNT }, (_, i) =>
        toFinite((initialValues as Record<string, unknown>)[`week${i}`])
      )
    );
    // oxlint-disable-next-line react/exhaustive-deps -- the new form builds initialValues every render, so depending on it resets the chart on any parent render
  }, [initialValues.itemId, initialValues.locationId, weekStarts[0]]);

  const handleWeekChange = (index: number, value: number) => {
    setWeekValues((prev) => {
      const next = [...prev];
      next[index] = isFinite(value) ? value : 0;
      return next;
    });
  };

  // Editing a week input commits on blur — i.e. exactly as focus tabs to the next
  // field. Rendering the recharts chart in that same synchronous commit tears its
  // SVG/container DOM down and back up mid-focus-move, hijacking the tab. Defer the
  // chart's data so the urgent render (input value + focus move) lands first and the
  // chart re-renders in a low-priority pass afterwards, off the focus path.
  const deferredWeekValues = useDeferredValue(weekValues);

  // Per-week demand plus a running/cumulative total, so the chart shows both the
  // shape of demand and the total committed across the horizon. Memoized on the
  // deferred values so the chart child's props are referentially stable during the
  // urgent commit and <DemandChart> (memo) skips it.
  const chartData = useMemo(() => {
    let cumulative = 0;
    return deferredWeekValues.map((demand, i) => {
      cumulative += demand;
      return {
        week: weekNumbers[i] ?? i + 1,
        demand,
        cumulative
      };
    });
  }, [deferredWeekValues, weekNumbers]);

  const chartConfig: ChartConfig = useMemo(
    () => ({
      demand: { label: t`Weekly demand`, color: "hsl(var(--primary))" },
      cumulative: {
        label: t`Cumulative`,
        color: "hsl(var(--muted-foreground))"
      }
    }),
    [t]
  );

  return (
    <Drawer
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose?.();
      }}
    >
      <DrawerContent>
        <ValidatedForm
          // A new week grid (the planning week start changed) remounts the
          // form, so typed values never post under other weeks' dates.
          key={weekStarts[0]}
          validator={demandProjectionValidator}
          method="post"
          action={
            isEditing
              ? path.to.demandProjection(
                  initialValues.itemId!,
                  initialValues.locationId!
                )
              : path.to.newDemandProjection
          }
          defaultValues={initialValues}
          fetcher={fetcher}
          className="flex flex-col h-full"
          data-testid={getTestId("form", "demandForecast")}
        >
          <DrawerHeader>
            <DrawerTitle asChild>
              <CardTitle>
                {isEditing ? t`Edit Demand Forecast` : t`New Demand Forecast`}
              </CardTitle>
            </DrawerTitle>
            <CardDescription>
              {t`Set demand forecast values for each week`}
            </CardDescription>
          </DrawerHeader>
          <DrawerBody>
            <div>
              {/* Hidden fields for periods */}
              {periods?.map((period, index) => (
                <Hidden
                  key={period.id}
                  name={`weekStarts[${index}]`}
                  value={period.startDate}
                />
              ))}
            </div>
            <VStack spacing={4}>
              <Item
                name="itemId"
                label={t`Item`}
                type="Part"
                replenishmentSystem="Make"
                isReadOnly={isEditing}
                locationId={initialValues.locationId || undefined}
              />
              <Location
                name="locationId"
                label={t`Location`}
                isReadOnly={isEditing}
              />

              {/* Summary chart: weekly demand bars + cumulative total line. */}
              <div className="w-full">
                <div className="text-sm font-medium mb-2">
                  {t`52-week demand`}
                </div>
                <DemandChart
                  chartData={chartData}
                  chartConfig={chartConfig}
                  numberFormatter={numberFormatter}
                />
              </div>

              {/* Quarter tabs. ALL 52 week inputs stay mounted (forceMount +
                  hidden-when-inactive) so ValidatedForm still serializes every
                  week{i} field regardless of the active tab. */}
              <Tabs defaultValue="q1" className="w-full">
                <TabsList className="w-full">
                  {QUARTERS.map((quarter) => (
                    <TabsTrigger
                      key={quarter.value}
                      value={quarter.value}
                      className="flex-1"
                    >
                      {t`Wk ${quarter.start + 1}–${quarter.end}`}
                    </TabsTrigger>
                  ))}
                </TabsList>
                {QUARTERS.map((quarter) => (
                  <TabsContent
                    key={quarter.value}
                    value={quarter.value}
                    forceMount
                    className="data-[state=inactive]:hidden pt-4"
                  >
                    <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                      {Array.from(
                        { length: quarter.end - quarter.start },
                        (_, offset) => {
                          const index = quarter.start + offset;
                          const consumed = consumedValues?.[index];
                          return (
                            <div key={index} className="flex flex-col gap-1">
                              <Number
                                name={`week${index}`}
                                label={weekLabels[index]}
                                minValue={0}
                                onChange={(value) =>
                                  handleWeekChange(index, value)
                                }
                              />
                              {consumed !== undefined && (
                                <span className="text-xs text-muted-foreground">
                                  {t`${formatQuantity(consumed)} consumed`}
                                </span>
                              )}
                            </div>
                          );
                        }
                      )}
                    </div>
                  </TabsContent>
                ))}
              </Tabs>
            </VStack>
          </DrawerBody>

          <DrawerFooter>
            <HStack className="justify-end">
              <Submit
                isLoading={fetcher.state !== "idle"}
                isDisabled={fetcher.state !== "idle" || isDisabled}
              >
                {isEditing ? t`Update Forecast` : t`Create Forecast`}
              </Submit>
            </HStack>
          </DrawerFooter>
        </ValidatedForm>
      </DrawerContent>
    </Drawer>
  );
};

// Isolated so its re-render is driven only by the (deferred) chart props, never by
// a week input committing. memo + referentially-stable props keep it out of the
// urgent Tab/blur commit — see the useDeferredValue note above.
type DemandChartProps = {
  chartData: Array<{ week: number; demand: number; cumulative: number }>;
  chartConfig: ChartConfig;
  numberFormatter: Intl.NumberFormat;
};

const DemandChart = memo(function DemandChart({
  chartData,
  chartConfig,
  numberFormatter
}: DemandChartProps) {
  const { t } = useLingui();
  // The chart is pointer-only (values live in its tooltip), so it carries a
  // text summary; the exact weekly values are the week inputs below it.
  const total = chartData.at(-1)?.cumulative ?? 0;
  const peak = chartData.reduce<(typeof chartData)[number] | undefined>(
    (best, d) => (!best || d.demand > best.demand ? d : best),
    undefined
  );
  const summary =
    peak && peak.demand > 0
      ? t`Demand chart: ${numberFormatter.format(total)} total over ${chartData.length} weeks, peaking at ${numberFormatter.format(peak.demand)} in week ${peak.week}.`
      : t`Demand chart: no demand entered.`;
  const tickFormatter = useNumberFormatter(COMPACT_TICK_OPTIONS);
  const formatTick = (value: number) => tickFormatter.format(value);
  const { textSize } = useUiScale();
  const { demandAxisWidth, cumulativeAxisWidth } = useMemo(() => {
    const format = (value: number) => tickFormatter.format(value);
    const fontPx = TEXT_SIZES[textSize] * AXIS_TICK_REM;
    const maxDemand = chartData.reduce((m, d) => Math.max(m, d.demand), 0);
    const maxCumulative = chartData.at(-1)?.cumulative ?? 0;
    return {
      demandAxisWidth: yAxisWidth(maxDemand, format, fontPx),
      cumulativeAxisWidth: yAxisWidth(maxCumulative, format, fontPx)
    };
  }, [chartData, tickFormatter, textSize]);
  return (
    <ChartContainer
      config={chartConfig}
      className="w-full h-[180px]"
      role="img"
      aria-label={summary}
    >
      <ComposedChart
        data={chartData}
        margin={{ top: 8, right: 0, bottom: 0, left: 0 }}
      >
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="week"
          tickLine={false}
          axisLine={false}
          minTickGap={16}
          tickFormatter={(value) => `${value}`}
        />
        {/* Weekly demand and the running total differ by ~50x, so each gets
            its own axis — on one shared axis the bars sit flat at the bottom. */}
        <YAxis
          yAxisId="demand"
          tickLine={false}
          axisLine={false}
          width={demandAxisWidth}
          allowDecimals={false}
          tickFormatter={formatTick}
        />
        <YAxis
          yAxisId="cumulative"
          orientation="right"
          tickLine={false}
          axisLine={false}
          width={cumulativeAxisWidth}
          allowDecimals={false}
          tickFormatter={formatTick}
        />
        <ChartTooltip
          cursor={{ fill: "hsl(var(--muted) / 0.4)" }}
          content={<DemandChartTooltip formatter={numberFormatter} />}
        />
        <Bar
          yAxisId="demand"
          dataKey="demand"
          fill="hsl(var(--primary))"
          fillOpacity={0.6}
          radius={[2, 2, 0, 0]}
          isAnimationActive={false}
        />
        <Line
          yAxisId="cumulative"
          type="monotone"
          dataKey="cumulative"
          stroke="hsl(var(--muted-foreground))"
          strokeWidth={2}
          dot={false}
          isAnimationActive={false}
        />
      </ComposedChart>
    </ChartContainer>
  );
});

function DemandChartTooltip({
  active,
  payload,
  formatter
}: {
  active?: boolean;
  payload?: Array<{
    payload: { week: number; demand: number; cumulative: number };
  }>;
  formatter: Intl.NumberFormat;
}) {
  const { t } = useLingui();
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="min-w-[10rem] rounded-lg border border-border/50 bg-background px-3 py-2 text-xs shadow-xl">
      <div className="font-medium mb-1.5">{t`Week ${d.week}`}</div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-muted-foreground">{t`Weekly demand`}</span>
        <span className="tabular-nums">{formatter.format(d.demand)}</span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-muted-foreground">{t`Cumulative`}</span>
        <span className="tabular-nums">{formatter.format(d.cumulative)}</span>
      </div>
    </div>
  );
}

export default DemandProjectionsForm;
