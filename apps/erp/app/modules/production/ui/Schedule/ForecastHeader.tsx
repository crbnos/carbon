// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  Calendar,
  Combobox,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  toast
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import {
  getLocalTimeZone,
  parseDate,
  startOfWeek,
  today
} from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { useEffect, useMemo, useState } from "react";
import {
  LuCalendarDays,
  LuCalendarRange,
  LuChevronDown,
  LuChevronLeft,
  LuChevronRight,
  LuRefreshCw
} from "react-icons/lu";
import {
  useFetcher,
  useNavigate,
  useNavigation,
  useSearchParams
} from "react-router";
import { useLocations } from "~/components/Form/Location";
import { path } from "~/utils/path";

export type ForecastRange = "day" | "week" | "shift";

/**
 * How the board lays out work: "compact" is one row per work center with its
 * operations side by side; "detailed" is the tree with a row per operation and
 * the people who staffed it.
 */
export type ForecastView = "compact" | "detailed";

/** Which date control the in-flight navigation belongs to, so only it spins. */
type PendingNav = "prev" | "next" | "today" | "date";

type ForecastHeaderProps = {
  range: ForecastRange;
  date: string;
  locationId: string;
  departmentId: string | null;
  shiftId: string | null;
  departments: { value: string; label: string }[];
  shifts: { id: string; name: string }[];
  view: ForecastView;
  onViewChange: (view: ForecastView) => void;
};

/**
 * The forecast page's header: location / department / shift filters, the
 * Day | Week | Shift window switcher, load counts, and date navigation with a
 * calendar / week-list popover — mirroring the people page's header pattern.
 */
export function ForecastHeader({
  range,
  date,
  locationId,
  departmentId,
  shiftId,
  departments,
  shifts,
  view,
  onViewChange
}: ForecastHeaderProps) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const locations = useLocations();
  const regenerateFetcher = useFetcher<{
    success: boolean;
    error: string | null;
  }>();

  // Surface the regen outcome — a failed regen is never silent, and a quick
  // success confirms the board it repaints is fresh rather than empty-because-
  // broken.
  useEffect(() => {
    if (regenerateFetcher.state !== "idle" || !regenerateFetcher.data) return;
    if (regenerateFetcher.data.success) {
      toast.success(t`Schedule regenerated`);
    } else {
      toast.error(
        regenerateFetcher.data.error ?? t`Failed to regenerate schedule`
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regenerateFetcher.state, regenerateFetcher.data]);

  const [dateOpen, setDateOpen] = useState(false);
  const parsedDate = parseDate(date);

  // A forecast window can take seconds to load, so every date control reports
  // its own pending state. `navigation.location` IS the URL being loaded, so
  // which control is pending is derived from it rather than remembered from the
  // click: browser back/forward lights the right control too, and no click can
  // leave a spinner stuck. Scoping to this route's pathname keeps a navigation
  // away from the forecast (a sidebar link) from disabling the cluster.
  const navigation = useNavigation();
  const pendingParams =
    navigation.location?.pathname === path.to.scheduleForecast
      ? new URLSearchParams(navigation.location.search)
      : null;

  // The board reloads for a department or range change too, so the whole
  // cluster locks while anything is in flight — an impatient second click
  // cannot queue up navigations the user then has to step back through.
  const isNavigating = pendingParams !== null;

  // The view switch only replaces the URL (no reload), so the router's search
  // params can be behind on it — carry the current view into every navigation.
  const currentParams = () => {
    const params = new URLSearchParams(searchParams);
    if (view === "detailed") params.set("view", view);
    else params.delete("view");
    return params;
  };

  const setParam = (mutate: (params: URLSearchParams) => void) => {
    const newParams = currentParams();
    mutate(newParams);
    navigate(`?${newParams.toString()}`);
  };

  const setRange = (value: string) =>
    setParam((params) => {
      if (value === "day") params.delete("range");
      else params.set("range", value);
    });

  const setDepartment = (value: string) =>
    setParam((params) => {
      if (value === "all") params.delete("department");
      else params.set("department", value);
    });

  const setShift = (value: string) =>
    setParam((params) => params.set("shift", value));

  const goToToday = () => setParam((params) => params.delete("date"));

  // A shift is a single calendar day, so it steps by a day like the day view;
  // the week view steps by a whole week.
  const steppedDate = (direction: -1 | 1) =>
    parsedDate
      .add({ days: range === "week" ? direction * 7 : direction })
      .toString();

  const navigateDate = (direction: -1 | 1) =>
    setParam((params) => params.set("date", steppedDate(direction)));

  // Each control owns a distinct destination, so matching the pending `date`
  // against them names the one to spin. An unchanged `date` means the pending
  // navigation came from another control (range, department, shift) and no date
  // control should claim it.
  const pendingNav = ((): PendingNav | null => {
    if (!pendingParams) return null;
    const pendingDate = pendingParams.get("date");
    if (pendingDate === searchParams.get("date")) return null;
    if (pendingDate === null) return "today";
    if (pendingDate === steppedDate(-1)) return "prev";
    if (pendingDate === steppedDate(1)) return "next";
    return "date";
  })();

  const weekStart = startOfWeek(parsedDate, "en-GB");

  const dateLabel =
    range === "week"
      ? `${formatDate(
          weekStart.toString(),
          { month: "short", day: "numeric" },
          locale
        )} – ${formatDate(
          weekStart.add({ days: 6 }).toString(),
          { month: "short", day: "numeric" },
          locale
        )}`
      : formatDate(
          date,
          { weekday: "short", month: "short", day: "numeric" },
          locale
        );

  // A window of selectable weeks centered on the current selection (4 back →
  // 11 ahead), mirroring the people page's week popover.
  const weekOptions = useMemo(() => {
    const currentWeekStart = startOfWeek(today(getLocalTimeZone()), "en-GB");
    return Array.from({ length: 16 }, (_, i) => {
      const start = weekStart.add({ days: (i - 4) * 7 });
      return {
        start: start.toString(),
        label: `${formatDate(
          start.toString(),
          { month: "short", day: "numeric" },
          locale
        )} – ${formatDate(
          start.add({ days: 6 }).toString(),
          { month: "short", day: "numeric" },
          locale
        )}`,
        isSelected: start.compare(weekStart) === 0,
        isCurrent: start.compare(currentWeekStart) === 0
      };
    });
  }, [weekStart, locale]);

  return (
    <HStack className="pl-2 pr-4 py-2 flex flex-wrap gap-y-2 justify-between bg-card border-b border-border max-md:pl-4">
      <HStack className="flex-wrap gap-y-2">
        <HStack spacing={2} className="flex-wrap gap-y-2">
          <Combobox
            aria-label={t`Location`}
            asButton
            size="sm"
            value={locationId}
            options={locations}
            onChange={(selected) => {
              if (!selected) return;
              const newParams = currentParams();
              newParams.set("location", selected);
              window.location.href = `${path.to.scheduleForecast}?${newParams.toString()}`;
            }}
          />
          {departments.length > 0 && (
            <Combobox
              aria-label={t`Department`}
              asButton
              size="sm"
              value={departmentId ?? "all"}
              options={[
                { value: "all", label: t`All departments` },
                ...departments
              ]}
              onChange={(selected) => setDepartment(selected || "all")}
            />
          )}
          {range === "shift" && shifts.length > 0 && (
            <Combobox
              aria-label={t`Shift`}
              asButton
              size="sm"
              value={shiftId ?? shifts[0]?.id}
              options={shifts.map((shift) => ({
                value: shift.id,
                label: shift.name
              }))}
              onChange={(selected) => selected && setShift(selected)}
            />
          )}
        </HStack>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="secondary"
              size="md"
              leftIcon={<LuCalendarRange />}
              rightIcon={<LuChevronDown />}
            >
              {range === "week"
                ? t`Week`
                : range === "shift"
                  ? t`Shift`
                  : t`Day`}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup value={range} onValueChange={setRange}>
              <DropdownMenuRadioItem value="day">
                {t`Day`}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="week">
                {t`Week`}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="shift">
                {t`Shift`}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Tabs
          value={view}
          onValueChange={(value) =>
            onViewChange(value === "detailed" ? "detailed" : "compact")
          }
        >
          <TabsList>
            <TabsTrigger value="compact">
              <Trans>Compact</Trans>
            </TabsTrigger>
            <TabsTrigger value="detailed">
              <Trans>Detailed</Trans>
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </HStack>

      <HStack className="flex-wrap gap-y-2">
        <HStack>
          <regenerateFetcher.Form
            method="post"
            action={path.to.api.schedule(locationId)}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <IconButton
                  type="submit"
                  variant="secondary"
                  aria-label={t`Regenerate`}
                  icon={<LuRefreshCw />}
                  isDisabled={regenerateFetcher.state !== "idle"}
                  isLoading={regenerateFetcher.state !== "idle"}
                />
              </TooltipTrigger>
              <TooltipContent>
                <Trans>
                  Regenerate the schedule for this location now. It also runs
                  automatically about 30 seconds after the last scheduling
                  change (edits are batched, so several quick changes trigger a
                  single regeneration).
                </Trans>
              </TooltipContent>
            </Tooltip>
          </regenerateFetcher.Form>
          <Button
            variant="secondary"
            onClick={goToToday}
            isDisabled={isNavigating}
            isLoading={pendingNav === "today"}
          >
            <Trans>Today</Trans>
          </Button>
          <IconButton
            variant="secondary"
            onClick={() => navigateDate(-1)}
            icon={<LuChevronLeft />}
            isDisabled={isNavigating}
            isLoading={pendingNav === "prev"}
            aria-label={range === "week" ? t`Previous week` : t`Previous day`}
          />
          <Popover open={dateOpen} onOpenChange={setDateOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="secondary"
                className="min-w-[150px]"
                leftIcon={<LuCalendarDays />}
                isDisabled={isNavigating}
                isLoading={pendingNav === "date"}
              >
                {dateLabel}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              className={range === "week" ? "w-64 p-2" : "w-auto p-4"}
            >
              {range === "week" ? (
                <div className="flex max-h-80 flex-col gap-0.5 overflow-auto">
                  {weekOptions.map((week) => (
                    <button
                      key={week.start}
                      type="button"
                      className={cn(
                        "flex items-center justify-between rounded-md px-3 py-2 text-sm transition-colors hover:bg-muted",
                        week.isSelected && "bg-muted font-medium"
                      )}
                      onClick={() => {
                        setDateOpen(false);
                        setParam((params) => params.set("date", week.start));
                      }}
                    >
                      <span className="tabular-nums">{week.label}</span>
                      {week.isCurrent && (
                        <span className="text-[0.6875rem] font-medium text-primary">
                          <Trans>This week</Trans>
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              ) : (
                <Calendar
                  value={parsedDate}
                  onChange={(value) => {
                    if (!value) return;
                    setDateOpen(false);
                    setParam((params) => params.set("date", value.toString()));
                  }}
                />
              )}
            </PopoverContent>
          </Popover>
          <IconButton
            variant="secondary"
            onClick={() => navigateDate(1)}
            icon={<LuChevronRight />}
            isDisabled={isNavigating}
            isLoading={pendingNav === "next"}
            aria-label={range === "week" ? t`Next week` : t`Next day`}
          />
        </HStack>
      </HStack>
    </HStack>
  );
}
