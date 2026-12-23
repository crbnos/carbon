// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Badge, cn, Separator } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import {
  LuBarcode,
  LuCheck,
  LuCircle,
  LuCircleCheck,
  LuCircleDot,
  LuGroup,
  LuPackageOpen,
  LuPackageX,
  LuWrench
} from "react-icons/lu";
import { issuedForUnit } from "../../assembly";

/**
 * A titled section of a side column. On phones it flows at its height and the
 * page scrolls; from `op-lg` a `scrollable` section shares the column and
 * scrolls inside it.
 */
export function AssemblySection({
  title,
  children,
  scrollable,
  action
}: {
  title: ReactNode;
  children: ReactNode;
  scrollable?: boolean;
  /** A control at the end of the title row, such as Add. */
  action?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-col",
        scrollable ? "op-lg:min-h-0 op-lg:flex-1" : "shrink-0"
      )}
    >
      <Separator />
      <div className="flex shrink-0 items-center justify-between gap-2 px-3.5 pb-1 pt-2.5">
        <h3 className="text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground">
          {title}
        </h3>
        {action}
      </div>
      <div
        className={cn(
          "px-3.5 pb-2.5",
          scrollable && "op-lg:min-h-0 op-lg:flex-1 op-lg:overflow-y-auto"
        )}
      >
        {children}
      </div>
    </div>
  );
}

/** A part as its card reads it. */
export type AssemblyPart = {
  description?: string | null;
  itemReadableId?: string | null;
  quantity?: number | null;
  estimatedQuantity?: number | null;
  quantityIssued?: number | null;
  requiresSerialTracking?: boolean | null;
  requiresBatchTracking?: boolean | null;
};

const COMPACT_BADGE = "min-h-5 px-2 text-xs";
const SEGMENT_FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

type PartIssueState = "issued" | "partial" | "none";

function partIssueState({
  required,
  issued,
  fullyIssued
}: {
  required: number;
  issued: number;
  fullyIssued: boolean;
}): PartIssueState {
  // A part added on the floor has no requirement: once any is issued, nothing is outstanding.
  const isExtra = required === 0;
  if (fullyIssued || (isExtra && issued > 0)) return "issued";
  return !isExtra && issued > 0 ? "partial" : "none";
}

function PartStatusIcon({ state }: { state: PartIssueState }) {
  const { t } = useLingui();
  const className = "mt-0.5 size-3.5 shrink-0";
  if (state === "issued") {
    return (
      <LuCircleCheck
        aria-label={t`Issued`}
        className={cn(className, "text-emerald-500")}
      />
    );
  }
  if (state === "partial") {
    return (
      <LuCircleDot
        aria-label={t`Partially issued`}
        className={cn(className, "text-amber-500")}
      />
    );
  }
  return (
    <LuCircle
      aria-label={t`Not issued`}
      className={cn(className, "text-muted-foreground/50")}
    />
  );
}

function PartBadges({
  part,
  badges,
  isExtra,
  needsScan
}: {
  part: AssemblyPart;
  badges?: ReactNode;
  isExtra: boolean;
  needsScan: boolean;
}) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {badges}
      {isExtra && (
        <Badge variant="outline" className={COMPACT_BADGE}>
          <Trans>Added</Trans>
        </Badge>
      )}
      {part.requiresSerialTracking && (
        <Badge variant="secondary" className={COMPACT_BADGE}>
          <LuBarcode className="shrink-0 text-foreground" />
        </Badge>
      )}
      {part.requiresBatchTracking && (
        <Badge variant="secondary" className={COMPACT_BADGE}>
          <LuGroup className="shrink-0 text-emerald-500" />
        </Badge>
      )}
      {needsScan && (
        <Badge variant="orange" className={COMPACT_BADGE}>
          <Trans>Requires Scan</Trans>
        </Badge>
      )}
    </div>
  );
}

function PartCount({
  state,
  issued,
  required
}: {
  state: PartIssueState;
  issued: number;
  required: number;
}) {
  if (state === "issued") {
    return (
      <span className="flex items-center gap-1 text-[0.6875rem] font-medium tabular-nums text-emerald-500">
        {issued}/{required}
        <LuCheck className="size-3" />
      </span>
    );
  }
  if (state === "partial") {
    return (
      <span className="text-[0.6875rem] tabular-nums text-amber-500">
        {issued}/{required}
      </span>
    );
  }
  return (
    <span className="text-xs tabular-nums text-muted-foreground">
      ×{required}
    </span>
  );
}

function PartScrapSegment({
  partName,
  onScrap
}: {
  partName: string;
  onScrap: () => void;
}) {
  const { t } = useLingui();
  return (
    <button
      type="button"
      aria-label={t`Scrap parts of ${partName}`}
      title={t`Scrap parts`}
      onClick={onScrap}
      className={cn(
        "flex w-11 shrink-0 items-center justify-center border-l border-border text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive active:bg-destructive/20",
        SEGMENT_FOCUS
      )}
    >
      <LuPackageX className="size-4" />
    </button>
  );
}

/**
 * A part of the step: its issue state for this unit (a dot, then `issued /
 * required`), name, number and badges. The card issues or scans it on tap
 * (`onIssue`); a trailing segment scraps it (`onScrap`). A tracked part
 * stays tappable once issued, so each can be scanned again from its card.
 */
export function AssemblyPartRow({
  part,
  usedHere,
  unitIndex = 0,
  issuedIsPerUnit = false,
  issuedOverride,
  badges,
  onIssue,
  onScrap
}: {
  part: AssemblyPart;
  /** The part is linked to the step on screen: the card is outlined. */
  usedHere?: boolean;
  /** The unit being built, 0-based: a job-wide issued quantity is shared by unit. */
  unitIndex?: number;
  /** The issued quantity is this unit's already. */
  issuedIsPerUnit?: boolean;
  /** This unit's issued quantity, from the step that backflushes it. */
  issuedOverride?: number;
  /** The host's badges first in the row: where it comes from, short stock. */
  badges?: ReactNode;
  onIssue?: () => void;
  onScrap?: () => void;
}) {
  const { t } = useLingui();
  const isTracked = !!(
    part.requiresSerialTracking || part.requiresBatchTracking
  );
  const partName = part.description || part.itemReadableId || "";
  const { required, issued, fullyIssued } = issuedForUnit(part, {
    unitIndex,
    issuedIsPerUnit,
    issuedOverride
  });
  const state = partIssueState({ required, issued, fullyIssued });

  const interactive = !!onIssue && (isTracked || !fullyIssued);
  const Wrapper = interactive ? "button" : "div";

  // Two targets side by side, since a button cannot hold a button.
  return (
    <div
      className={cn(
        "flex w-full items-stretch overflow-hidden rounded-lg border border-border bg-accent/30",
        usedHere && "ring-1 ring-inset ring-foreground/20"
      )}
    >
      <Wrapper
        {...(interactive
          ? {
              type: "button" as const,
              onClick: onIssue,
              "aria-label": isTracked
                ? t`Scan ${partName}`
                : t`Issue ${partName}`
            }
          : {})}
        className={cn(
          "flex min-w-0 flex-1 items-start gap-2.5 px-3 py-2.5 text-left transition-colors",
          interactive &&
            cn(
              "cursor-pointer hover:bg-accent/60 active:bg-accent",
              SEGMENT_FOCUS
            )
        )}
      >
        <PartStatusIcon state={state} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm font-medium leading-snug text-foreground">
            {part.description}
          </span>
          <span className="truncate font-mono text-[0.625rem] text-muted-foreground">
            {part.itemReadableId}
          </span>
          <PartBadges
            part={part}
            badges={badges}
            isExtra={required === 0}
            needsScan={isTracked && !fullyIssued}
          />
        </div>
        <div className="flex h-5 shrink-0 items-center">
          <PartCount state={state} issued={issued} required={required} />
        </div>
      </Wrapper>
      {onScrap && <PartScrapSegment partName={partName} onScrap={onScrap} />}
    </div>
  );
}

/**
 * A part the step uses from a kit issued earlier: name, number, count per
 * unit and the kit it came with. Read only: the kit line issued it, so the
 * row has no issue state and never holds the step.
 */
export function AssemblyKitPartRow({
  name,
  readableId,
  quantity,
  kitReadableId,
  kitOperationOrder,
  units
}: {
  name?: string | null;
  readableId?: string | null;
  /** Per unit of the parent at this step. */
  quantity: number;
  kitReadableId: string;
  /** The order of the operation the kit is issued at. */
  kitOperationOrder?: number | null;
  /** The units the shown work covers. From 2 the row also shows their total. */
  units?: number;
}) {
  const total = units !== undefined && units > 1 ? quantity * units : null;
  return (
    <div className="flex w-full items-start gap-2.5 rounded-lg border border-dashed border-border px-3 py-2.5 text-left">
      <LuPackageOpen className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium leading-snug text-foreground">
          {name || readableId}
        </span>
        {name && readableId && (
          <span className="truncate font-mono text-[0.625rem] text-muted-foreground">
            {readableId}
          </span>
        )}
        <span className="truncate text-xs text-muted-foreground">
          {kitOperationOrder == null ? (
            <Trans>From kit {kitReadableId}</Trans>
          ) : (
            <Trans>
              From kit {kitReadableId} · issued at Op {kitOperationOrder}
            </Trans>
          )}
        </span>
      </div>
      <div className="flex shrink-0 flex-col items-end">
        <span className="flex h-5 items-center text-xs tabular-nums text-muted-foreground">
          {total === null ? (
            <>×{quantity}</>
          ) : (
            <Trans>×{quantity} per unit</Trans>
          )}
        </span>
        {total !== null && (
          <span className="text-xs font-medium tabular-nums text-foreground">
            <Trans>
              {total} for {units}
            </Trans>
          </span>
        )}
      </div>
    </div>
  );
}

/** A tool of the step: name, number and count, with the numbers of the pins that point at it. */
export function AssemblyToolRow({
  name,
  readableId,
  quantity,
  pins
}: {
  name?: string | null;
  readableId?: string | null;
  quantity: number;
  /** The shown picture's pins that point at this tool: the order of work. */
  pins?: readonly number[];
}) {
  return (
    <div className="flex w-full items-start gap-2.5 rounded-lg border border-border bg-accent/30 px-3 py-2.5 text-left">
      <LuWrench className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium leading-snug text-foreground">
          {name ?? <Trans>Unknown tool</Trans>}
        </span>
        {readableId && (
          <span className="truncate font-mono text-[0.625rem] text-muted-foreground">
            {readableId}
          </span>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <span className="text-xs tabular-nums text-muted-foreground">
          ×{quantity}
        </span>
        {pins && pins.length > 0 && (
          <div className="flex flex-wrap items-center justify-end gap-1">
            {pins.map((n) => (
              <span
                key={n}
                className="flex size-4 items-center justify-center rounded-full bg-foreground text-[0.5625rem] font-bold text-background"
              >
                {n}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** One parameter: its key and value. */
export function AssemblyParameterRow({
  name,
  value
}: {
  name: ReactNode;
  value: ReactNode;
}) {
  return (
    <div className="flex justify-between py-0.5">
      <span className="text-xs text-muted-foreground">{name}</span>
      <span className="text-xs font-medium">{value}</span>
    </div>
  );
}
