// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  IconButton
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import {
  LuArrowLeft,
  LuBoxes,
  LuChevronLeft,
  LuChevronRight,
  LuListFilter
} from "react-icons/lu";
import type { AssemblyBarItem } from "../../assembly";

/** A step as the bar draws it. */
export type AssemblyBarStep = {
  id: string;
  name?: string | null;
  done: boolean;
  /** Recorded out of spec: red instead of green. */
  bad: boolean;
};

/** Which steps the bar shows. */
export type AssemblyStepFilter = "all" | "completed" | "incomplete";

/** A sub-assembly's number and title, as the bar labels it. */
export type SubAssemblyLabel = { number: string; title: string };

/**
 * The segmented steps bar: one segment a step (green done, red out of spec,
 * dark current), a sub-assembly as one entry that opens it, a filter, and
 * the step count. `status` sits before the filter (the unit's serial, the
 * time against standard); `trailing` follows the count (the unit pager below
 * `op-lg`).
 */
export function AssemblyStepsBar({
  steps,
  items,
  currentStep,
  filter,
  onFilterChange,
  openSubAssembly = null,
  subAssembly,
  onGoToStep,
  onOpenSubAssembly,
  onCloseSubAssembly,
  status,
  trailing,
  className
}: {
  steps: readonly AssemblyBarStep[];
  items: readonly AssemblyBarItem[];
  currentStep: number;
  /** The host keeps it: a phone draws the bar in two places that share it. */
  filter: AssemblyStepFilter;
  onFilterChange: (filter: AssemblyStepFilter) => void;
  /** The sub-assembly opened: the bar shows only its steps. */
  /** A sub-assembly's items and handlers are needed only when `items` holds one. */
  openSubAssembly?: { headerId: string; indices: readonly number[] } | null;
  subAssembly?: (headerId: string) => SubAssemblyLabel;
  onGoToStep: (index: number) => void;
  onOpenSubAssembly?: (headerId: string, indices: readonly number[]) => void;
  onCloseSubAssembly?: () => void;
  status?: ReactNode;
  trailing?: ReactNode;
  className?: string;
}) {
  const { t } = useLingui();
  if (steps.length === 0) return null;

  const doneCount = steps.filter((s) => s.done).length;
  const remaining = steps.length - doneCount;
  const total = steps.length;
  const shown = (s: AssemblyBarStep) =>
    filter === "all" ? true : filter === "completed" ? s.done : !s.done;
  const tone = (s: AssemblyBarStep, i: number) =>
    s.done
      ? s.bad
        ? "bg-red-500"
        : "bg-emerald-500"
      : i === currentStep
        ? "bg-foreground"
        : "bg-border";
  const segment = (s: AssemblyBarStep, i: number) => {
    const number = i + 1;
    const name = s.name ?? "";
    return (
      <button
        key={s.id}
        type="button"
        aria-label={
          s.done
            ? t`Go to step ${number}: ${name} (done)`
            : t`Go to step ${number}: ${name}`
        }
        aria-current={i === currentStep ? "step" : undefined}
        onClick={() => onGoToStep(i)}
        className={cn(
          "h-3 flex-1 rounded-[2px] transition-colors",
          tone(s, i),
          !s.done && i !== currentStep && "hover:bg-muted-foreground/40"
        )}
      />
    );
  };
  const position = currentStep + 1;
  const labelOf = (headerId: string) =>
    subAssembly?.(headerId) ?? { number: "", title: "" };

  return (
    <div
      className={cn(
        "flex min-h-9 shrink-0 items-center gap-3 bg-card border-b border-border px-5 py-1 op-max-md:px-4",
        className
      )}
    >
      {/* The label follows the filter, so a bar of only green steps is never read as all done. */}
      <span className="whitespace-nowrap text-xs text-muted-foreground">
        {filter === "completed"
          ? t`${doneCount} completed`
          : filter === "incomplete"
            ? t`${remaining} incomplete`
            : t`${doneCount} / ${total} done`}
      </span>
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {openSubAssembly ? (
          <OpenSubAssembly
            label={labelOf(openSubAssembly.headerId)}
            onClose={() => onCloseSubAssembly?.()}
          >
            {openSubAssembly.indices
              .filter((i) => shown(steps[i]!))
              .map((i) => segment(steps[i]!, i))}
          </OpenSubAssembly>
        ) : (
          items.map((item) => {
            if (item.kind === "step") {
              const s = steps[item.index]!;
              return shown(s) ? segment(s, item.index) : null;
            }
            const allDone = item.indices.every((i) => steps[i]!.done);
            if (filter === "completed" && !allDone) return null;
            if (filter === "incomplete" && allDone) return null;
            const { number, title } = labelOf(item.headerId);
            return (
              <button
                key={item.headerId}
                type="button"
                aria-label={t`Open sub-assembly ${number}: ${title}`}
                title={t`Sub-Assembly ${number} · ${title}`}
                onClick={() => onOpenSubAssembly?.(item.headerId, item.indices)}
                style={{ flexGrow: item.indices.length }}
                className={cn(
                  "flex h-6 flex-1 basis-0 items-center gap-0.5 rounded-[3px] border px-1 transition-colors hover:bg-muted",
                  item.indices.includes(currentStep)
                    ? "border-foreground"
                    : "border-border"
                )}
              >
                <LuBoxes className="size-3.5 shrink-0 text-muted-foreground" />
                {item.indices.map((i) => (
                  <span
                    key={steps[i]!.id}
                    className={cn(
                      "h-2 flex-1 rounded-[1px]",
                      tone(steps[i]!, i)
                    )}
                  />
                ))}
              </button>
            );
          })
        )}
        {filter === "incomplete" && doneCount === total && (
          <span className="text-xs text-emerald-500">
            <Trans>All steps done</Trans>
          </span>
        )}
        {filter === "completed" && doneCount === 0 && (
          <span className="text-xs text-muted-foreground">
            <Trans>No completed steps yet</Trans>
          </span>
        )}
      </div>
      {status}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            aria-label={t`Filter steps`}
            variant={filter === "all" ? "ghost" : "active"}
            size="sm"
            icon={<LuListFilter />}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup
            value={filter}
            onValueChange={(v) => onFilterChange(v as AssemblyStepFilter)}
          >
            <DropdownMenuRadioItem value="all">
              <Trans>Show all</Trans>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="completed">
              <Trans>Show completed</Trans>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="incomplete">
              <Trans>Show incomplete</Trans>
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
        {position} / {total}
      </span>
      {trailing}
    </div>
  );
}

function OpenSubAssembly({
  label,
  onClose,
  children
}: {
  label: SubAssemblyLabel;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const { number, title } = label;
  return (
    <>
      <Button
        variant="ghost"
        size="md"
        leftIcon={<LuArrowLeft />}
        onClick={onClose}
      >
        {t`All steps`}
      </Button>
      <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">
        {t`Sub-Assembly ${number} · ${title}`}
      </span>
      {children}
    </>
  );
}

/**
 * The steps bar's unit pager, for screens below `op-lg` where the job panel
 * and its unit list are hidden.
 */
export function AssemblyStepsBarUnitPager({
  index,
  noneSelected,
  count,
  maxIndex,
  onGoToUnit
}: {
  /** The unit on screen, 0-based. */
  index: number;
  /** No unit is held: the badge says so, and paging picks one. */
  noneSelected: boolean;
  count: number;
  /** The last unit that can be opened. */
  maxIndex: number;
  onGoToUnit: (index: number) => void;
}) {
  const { t } = useLingui();
  const current = index;
  const position = current + 1;
  return (
    <div className="flex items-center gap-0.5 op-lg:hidden">
      <IconButton
        aria-label={t`Previous unit`}
        variant="ghost"
        size="sm"
        icon={<LuChevronLeft />}
        isDisabled={current <= 0}
        onClick={() => onGoToUnit(current - 1)}
      />
      <Badge variant="secondary" className="whitespace-nowrap tabular-nums">
        {noneSelected ? (
          <Trans>No unit selected</Trans>
        ) : (
          <Trans>
            Unit {position} / {count}
          </Trans>
        )}
      </Badge>
      <IconButton
        aria-label={t`Next unit`}
        variant="ghost"
        size="sm"
        icon={<LuChevronRight />}
        isDisabled={current >= maxIndex}
        onClick={() => onGoToUnit(current + 1)}
      />
    </div>
  );
}
