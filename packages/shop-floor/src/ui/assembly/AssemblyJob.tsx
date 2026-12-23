// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  BarProgress,
  cn,
  generateHTML,
  IconButton
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useEffect, useRef } from "react";
import { LuChevronLeft, LuChevronRight } from "react-icons/lu";

function PanelLabel({
  children,
  className
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <p
      className={cn(
        "text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground",
        className
      )}
    >
      {children}
    </p>
  );
}

/** The Progress section: the quantity bar. */
export function AssemblyProgress({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-col gap-3 border-b border-border px-3 py-3">
      <PanelLabel>
        <Trans>Progress</Trans>
      </PanelLabel>
      {children}
    </div>
  );
}

/** A count against its total, with a bar: Quantity, Steps. */
export function AssemblyCount({
  label,
  done,
  total,
  segments
}: {
  label: ReactNode;
  done: number;
  total: number;
  /** Colored parts of the bar (completed, reworked, scrapped); a plain bar without. */
  segments?: { value: number; className: string }[];
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {done}/{total}
        </span>
      </div>
      <BarProgress max={total || 1} progress={done} segments={segments} />
    </div>
  );
}

/** A unit of the build, as the unit list shows it. */
export type AssemblyUnit = {
  index: number;
  entity: {
    id: string;
    readableId?: string | null;
    status?: string | null;
  } | null;
};

/**
 * Every unit of a multi-unit build, with a pager. A serial build lists the
 * serials; a batch or untracked one lists Unit 1, Unit 2. A unit with an out
 * of spec record is red, a fully recorded one green, a scrapped serial struck
 * out; units past `maxNavigableIndex` (no serial minted yet) are disabled.
 * The current unit scrolls into view.
 */
export function AssemblyUnitNavigator({
  units,
  currentUnitIndex,
  maxNavigableIndex,
  title,
  labelByEntity,
  headerAction,
  unitHasBadResult,
  unitIsRecorded,
  onSelectUnit
}: {
  units: readonly AssemblyUnit[];
  /** -1 when no unit is held. */
  currentUnitIndex: number;
  maxNavigableIndex: number;
  /** "S/N", "Batch" or "Units". */
  title: ReactNode;
  /** List units by their serial. */
  labelByEntity: boolean;
  /** Before the pager: printing the unit's label. */
  headerAction?: ReactNode;
  unitHasBadResult: (index: number) => boolean;
  unitIsRecorded: (index: number) => boolean;
  onSelectUnit: (index: number) => void;
}) {
  const { t } = useLingui();
  const currentRef = useRef<HTMLButtonElement>(null);
  // The ref points at another row once the unit changes: scroll again.
  useEffect(() => {
    currentRef.current?.scrollIntoView({ block: "nearest" });
  }, [currentUnitIndex]);

  return (
    <div className="flex shrink-0 flex-col border-b border-border">
      <div className="flex items-center justify-between px-3 pb-1.5 pt-3">
        <PanelLabel>{title}</PanelLabel>
        <div className="flex items-center gap-0.5">
          {headerAction}
          <IconButton
            aria-label={t`Previous unit`}
            variant="ghost"
            size="lg"
            icon={<LuChevronLeft />}
            isDisabled={currentUnitIndex <= 0}
            onClick={() => onSelectUnit(currentUnitIndex - 1)}
          />
          <IconButton
            aria-label={t`Next unit`}
            variant="ghost"
            size="lg"
            icon={<LuChevronRight />}
            isDisabled={currentUnitIndex >= maxNavigableIndex}
            onClick={() => onSelectUnit(currentUnitIndex + 1)}
          />
        </div>
      </div>
      <div className="max-h-48 overflow-y-auto pb-2">
        {units.map((u) => {
          const isCurrent = u.index === currentUnitIndex;
          const bad = unitHasBadResult(u.index);
          const recorded = unitIsRecorded(u.index);
          const isScrapped = u.entity?.status === "Scrapped";
          const navigable = u.index <= maxNavigableIndex && !isScrapped;
          const number = u.index + 1;
          return (
            <button
              key={u.index}
              type="button"
              ref={isCurrent ? currentRef : undefined}
              aria-pressed={isCurrent}
              disabled={!navigable}
              title={
                isScrapped
                  ? t`Scrapped`
                  : navigable
                    ? undefined
                    : t`Not started yet`
              }
              onClick={() => onSelectUnit(u.index)}
              className={cn(
                "flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors",
                isCurrent
                  ? "bg-accent font-semibold text-foreground"
                  : navigable
                    ? "text-muted-foreground hover:bg-muted/60"
                    : "cursor-not-allowed text-muted-foreground/40",
                bad && "text-red-500",
                isScrapped && "opacity-50"
              )}
            >
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  bad || isScrapped
                    ? "bg-red-500"
                    : recorded
                      ? "bg-emerald-500"
                      : "bg-transparent"
                )}
              />
              {labelByEntity && u.entity ? (
                u.entity.readableId ? (
                  <span className="flex min-w-0 flex-col">
                    <span
                      className={cn(
                        "truncate font-medium",
                        isScrapped && "line-through"
                      )}
                    >
                      {u.entity.readableId}
                    </span>
                    <span className="truncate font-mono text-[0.625rem] text-muted-foreground">
                      {u.entity.id.slice(0, 8)}
                    </span>
                  </span>
                ) : (
                  <span
                    className={cn(
                      "truncate font-mono",
                      isScrapped && "line-through"
                    )}
                  >
                    {u.entity.id.slice(0, 8)}
                  </span>
                )
              ) : (
                <span className="truncate">{t`Unit ${number}`}</span>
              )}
              {isScrapped && (
                <span className="ml-auto shrink-0 text-[0.625rem] font-semibold uppercase tracking-wide text-red-500">
                  <Trans>Scrapped</Trans>
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** A containment action from a quality issue, with its notes. */
export type AssemblyContainmentAction = {
  id: string;
  actionTypeName: string;
  nonConformanceId: string;
  notes: unknown;
};

/** The containment actions that have notes, each opening to them. Renders nothing with none. */
export function AssemblyContainment({
  actions
}: {
  actions: readonly AssemblyContainmentAction[];
}) {
  const withNotes = actions.filter(
    (a) => a.notes && Object.keys(a.notes as object).length > 0
  );
  if (withNotes.length === 0) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-3">
      <PanelLabel className="mb-1 shrink-0">
        <Trans>Containment</Trans>
      </PanelLabel>
      <Accordion type="multiple" className="flex flex-col">
        {withNotes.map((action) => (
          <AccordionItem
            key={action.id}
            value={action.id}
            className="border-b-0"
          >
            <AccordionTrigger className="gap-2 py-2 text-left text-xs hover:no-underline">
              <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
                <span className="truncate font-semibold leading-tight text-foreground">
                  {action.actionTypeName}
                </span>
                <Badge
                  variant="outline"
                  className="w-fit font-mono text-[0.5625rem]"
                >
                  {action.nonConformanceId}
                </Badge>
              </span>
            </AccordionTrigger>
            <AccordionContent className="pb-2 pt-0">
              <div
                className="prose prose-sm max-w-none rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-[0.6875rem] leading-snug text-foreground/90 dark:prose-invert"
                dangerouslySetInnerHTML={{
                  __html: generateHTML(
                    action.notes as Parameters<typeof generateHTML>[0]
                  )
                }}
              />
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </div>
  );
}
