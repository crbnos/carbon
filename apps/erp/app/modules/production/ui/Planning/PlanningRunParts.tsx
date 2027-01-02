// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The pieces the MRP run drawer's two tabs share: the change icons and
// counts, the counts that filter, the item link, the changed fields (old →
// new), the change line and the Show more pager.

import type { Database } from "@carbon/database";
import {
  Button,
  cn,
  IconButton,
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTrigger,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Tr,
  TruncatedTooltipText,
  useViewport,
  VStack
} from "@carbon/react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import type { MouseEvent, ReactNode } from "react";
import { Fragment, useState } from "react";
import {
  LuChevronDown,
  LuChevronRight,
  LuCircleDot,
  LuCircleMinus,
  LuCirclePlus
} from "react-icons/lu";
import { Link } from "react-router";
import { DateTime } from "~/components";
import { Pill } from "~/components/Diff";
import { itemNumberOf, planningLinkOf } from "./planning-run-changes";

export type ChangeType = Database["public"]["Enums"]["planningRunChangeType"];

export const CHANGE_LABEL: Record<ChangeType, MessageDescriptor> = {
  Created: msg`Created`,
  Updated: msg`Updated`,
  Deleted: msg`Deleted`
};

/** A count's word: "3 created". */
const CHANGE_COUNT_LABEL: Record<ChangeType, MessageDescriptor> = {
  Created: msg`created`,
  Updated: msg`updated`,
  Deleted: msg`deleted`
};

export const CHANGE_TYPES: ChangeType[] = ["Created", "Updated", "Deleted"];

/** The order a reader takes an item's changes in: what can stop work first. */
export const CHANGE_ORDER: Record<ChangeType, number> = {
  Deleted: 0,
  Created: 1,
  Updated: 2
};

const CHANGE_ICON: Record<ChangeType, ReactNode> = {
  Created: <LuCirclePlus />,
  Updated: <LuCircleDot />,
  Deleted: <LuCircleMinus />
};

const CHANGE_ICON_COLOR: Record<ChangeType, string> = {
  Created: "text-green-500",
  Updated: "text-blue-500",
  Deleted: "text-red-500"
};

/**
 * A change as a mark: + created, ● updated, − deleted, each in its color and
 * named to a screen reader, so the color is never the only sign.
 */
export function ChangeIcon({
  type,
  muted = false,
  className
}: {
  type: ChangeType;
  muted?: boolean;
  className?: string;
}) {
  const { t } = useLingui();
  return (
    <span
      role="img"
      aria-label={t(CHANGE_LABEL[type])}
      className={cn(
        "inline-flex shrink-0 [&>svg]:size-4",
        muted ? "text-muted-foreground/60" : CHANGE_ICON_COLOR[type],
        className
      )}
    >
      {CHANGE_ICON[type]}
    </span>
  );
}

/**
 * An item's or a run's counts on one line. `full` says each in words ("2
 * created"), for a run's totals; `compact` gives the mark and the number,
 * the word on hover, for a table cell. Types at 0 are left out unless
 * `zeros`.
 */
export function ChangeCounts({
  counts,
  zeros = false,
  variant = "full"
}: {
  counts: Record<ChangeType, number>;
  zeros?: boolean;
  variant?: "full" | "compact";
}) {
  const { t } = useLingui();
  const count = useNumberFormatter();
  const shown = CHANGE_TYPES.filter((type) => zeros || counts[type] > 0);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-x-3 gap-y-0.5 text-sm",
        variant === "compact" ? "flex-nowrap" : "flex-wrap"
      )}
    >
      {shown.map((type) =>
        variant === "compact" ? (
          <Tooltip key={type}>
            <TooltipTrigger asChild>
              <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
                <ChangeIcon type={type} className="[&>svg]:size-3.5" />
                {count.format(counts[type])}
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {count.format(counts[type])} {t(CHANGE_COUNT_LABEL[type])}
            </TooltipContent>
          </Tooltip>
        ) : (
          <span
            key={type}
            className={cn(
              "inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums",
              counts[type] === 0 && "text-muted-foreground"
            )}
          >
            <ChangeIcon type={type} muted={counts[type] === 0} />
            {count.format(counts[type])} {t(CHANGE_COUNT_LABEL[type])}
          </span>
        )
      )}
    </span>
  );
}

/**
 * A tab's counts, which are also its filter: a press shows only that kind of
 * change, a second press shows all again. A kind with none is disabled.
 */
export function ChangeFilter({
  counts,
  value,
  onChange,
  note
}: {
  counts: Record<ChangeType, number>;
  value: ChangeType | "All";
  onChange: (value: ChangeType | "All") => void;
  /** Muted words after the counts, such as the routine updates' count. */
  note?: ReactNode;
}) {
  const { t } = useLingui();
  const count = useNumberFormatter();
  return (
    <div
      role="group"
      aria-label={t`Show changes`}
      className="flex min-w-0 flex-wrap items-center gap-1"
    >
      {CHANGE_TYPES.map((type) => {
        const active = value === type;
        return (
          <Button
            key={type}
            size="sm"
            variant={active ? "active" : "ghost"}
            aria-pressed={active}
            isDisabled={counts[type] === 0}
            leftIcon={<ChangeIcon type={type} muted={counts[type] === 0} />}
            className="tabular-nums"
            onClick={() => onChange(active ? "All" : type)}
          >
            {count.format(counts[type])} {t(CHANGE_COUNT_LABEL[type])}
          </Button>
        );
      })}
      {note && (
        <span className="px-1 text-xs text-muted-foreground">{note}</span>
      )}
    </div>
  );
}

/**
 * The item's number opens its order drawer in Material Planning at the
 * order's location; its name sits under it.
 */
export function ItemLink({
  change,
  className
}: {
  change: {
    itemId: string;
    locationId: string;
    orderType: "Make" | "Buy" | "Transfer";
    item: { readableIdWithRevision: string | null; name: string } | null;
  };
  className?: string;
}) {
  const { t } = useLingui();
  const planning = planningLinkOf(change);
  const number = itemNumberOf(change);
  return (
    // a long number or name, even one with no spaces, is cut inside the
    // cell rather than widening the table past the drawer
    <VStack spacing={0} className={cn("w-auto min-w-0 max-w-72", className)}>
      {planning ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Link
              to={planning}
              className="max-w-full truncate whitespace-nowrap font-medium hover:underline"
            >
              {number}
            </Link>
          </TooltipTrigger>
          <TooltipContent>
            {t`${number}: open in Material Planning`}
          </TooltipContent>
        </Tooltip>
      ) : (
        <TruncatedTooltipText
          tooltip={number}
          className="max-w-full truncate whitespace-nowrap font-medium"
        >
          {number}
        </TruncatedTooltipText>
      )}
      {change.item?.name && (
        <TruncatedTooltipText
          tooltip={change.item.name}
          className="line-clamp-1 text-xs text-muted-foreground [overflow-wrap:anywhere]"
        >
          {change.item.name}
        </TruncatedTooltipText>
      )}
    </VStack>
  );
}

/** Rows drawn at first, and added by each Show more: a run keeps up to 1,000. */
export const PAGE = 100;

export function ShowMore({
  shown,
  total,
  onMore
}: {
  shown: number;
  total: number;
  onMore: () => void;
}) {
  const count = useNumberFormatter();
  if (shown >= total) return null;
  return (
    <div className="flex w-full items-center justify-center gap-3 py-2">
      <span className="text-sm text-muted-foreground">
        <Trans>
          Showing {count.format(shown)} of {count.format(total)}
        </Trans>
      </span>
      <Button variant="secondary" size="sm" onClick={onMore}>
        <Trans>Show more</Trans>
      </Button>
    </div>
  );
}

/** A name that may be long: two lines at most, the whole of it on hover. */
export function ClampedText({
  text,
  className
}: {
  text: string;
  className?: string;
}) {
  return (
    <TruncatedTooltipText
      tooltip={text}
      className={cn(
        "line-clamp-2 min-w-24 max-w-56 [overflow-wrap:anywhere]",
        className
      )}
    >
      {text}
    </TruncatedTooltipText>
  );
}

export function LocationName({ name }: { name: string | null | undefined }) {
  return name ? <ClampedText text={name} /> : <>—</>;
}

/**
 * One side of a change, as the audit log draws it: the old value red and
 * struck through, the new green. An empty side reads "none"; a long one is
 * cut, the whole of it on hover.
 */
export function DiffValue({
  value,
  variant
}: {
  value: string | null;
  variant: "old" | "new";
}) {
  const { t } = useLingui();
  if (value === null || value === "") {
    return <span className="text-muted-foreground">{t`none`}</span>;
  }
  return (
    <TruncatedTooltipText
      tooltip={value}
      className={cn(
        "inline-flex min-w-0 max-w-full [&>span]:max-w-full",
        variant === "old" && "[&>span]:line-through"
      )}
    >
      <Pill variant={variant}>{value}</Pill>
    </TruncatedTooltipText>
  );
}

/**
 * One side of a changed date, in the date component (its time zones on
 * hover): old red and struck through, new green; none reads "none".
 */
export function DiffDate({
  value,
  variant
}: {
  value: string | null;
  variant: "old" | "new";
}) {
  if (!value) return <DiffValue value={null} variant={variant} />;
  return (
    <Pill variant={variant}>
      {/* the strike sits outside the date: a phone draws it as a button */}
      <span className={cn(variant === "old" && "line-through")}>
        <DateTime value={value} variant="date" />
      </span>
    </Pill>
  );
}

/** One fact on a change's muted line: a label, then its value. */
export type DetailPart = {
  key: string;
  /** Words the value needs before it: "Order by", "Release". */
  label?: ReactNode;
  /** A short value, shown whole: a date, a quantity. */
  value?: ReactNode;
  /** A long value, cut to the line, whole on hover: a name, a reason. */
  text?: string | null;
};

/**
 * A change's muted line: its facts apart by "|". The bar leads its fact,
 * as the document header's meta line does, so a wrap never leaves one at the
 * end of a line; a long fact takes its own line before it is cut.
 */
export function DetailLine({ parts }: { parts: DetailPart[] }) {
  const shown = parts.filter((part) => part.value || part.text);
  if (shown.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
      {shown.map((part, index) => (
        <span
          key={part.key}
          className={cn(
            "inline-flex items-center gap-1.5 whitespace-nowrap",
            part.text ? "min-w-0 max-w-full" : "shrink-0"
          )}
        >
          {index > 0 && (
            <span aria-hidden className="shrink-0 text-muted-foreground/50">
              |
            </span>
          )}
          {part.label && <span className="shrink-0">{part.label}</span>}
          {part.text ? (
            <TruncatedTooltipText
              tooltip={part.text}
              className="min-w-0 truncate"
            >
              {part.text}
            </TruncatedTooltipText>
          ) : (
            part.value
          )}
        </span>
      ))}
    </div>
  );
}

/** One changed field: its name, its old value and its new. */
export type FieldDiff = {
  key: string;
  label: string;
  from: ReactNode;
  to: ReactNode;
};

/** How many changed fields a change line shows before "+N more". */
const INLINE_FIELDS = 3;

/**
 * An update's changed fields on one line, old → new, the first three; "+N
 * more" opens every one of them, one to a line, as the audit log lists a
 * change. Unchanged fields are never shown.
 */
export function FieldDiffs({ fields }: { fields: FieldDiff[] }) {
  const { t } = useLingui();
  if (fields.length === 0) return null;
  const inline = fields.slice(0, INLINE_FIELDS);
  const more = fields.length - inline.length;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      {/* no separators: each field's own label sets it apart, and a dot
          would dangle where the line wraps */}
      {inline.map((field) => (
        <FieldDiffInline key={field.key} field={field} />
      ))}
      {more > 0 && (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-xs text-muted-foreground"
              aria-label={t`Every field this update changed`}
            >
              <Plural value={more} one="+# more" other="+# more" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            // 14 fields fit where there is room; elsewhere the list scrolls
            className="w-[min(32rem,90vw)] max-h-[min(32rem,var(--radix-popover-content-available-height))] overflow-y-auto"
          >
            <PopoverHeader>
              <Plural
                value={fields.length}
                one="# field changed"
                other="# fields changed"
              />
            </PopoverHeader>
            <dl className="flex flex-col">
              {fields.map((field) => (
                <div
                  key={field.key}
                  className="flex flex-wrap items-center gap-2 py-1 text-sm"
                >
                  <dt className="min-w-[120px] font-medium text-muted-foreground">
                    {field.label}
                  </dt>
                  <dd className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-xs">
                    {field.from}
                    <span className="text-muted-foreground">→</span>
                    {field.to}
                  </dd>
                </div>
              ))}
            </dl>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

function FieldDiffInline({ field }: { field: FieldDiff }) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
      <span className="shrink-0 text-muted-foreground">{field.label}</span>
      {/* a long value (a URL, a reason) is cut here, whole in the popover */}
      <span className="inline-flex min-w-0 max-w-48">{field.from}</span>
      <span className="text-muted-foreground">→</span>
      <span className="inline-flex min-w-0 max-w-48">{field.to}</span>
    </span>
  );
}

/**
 * One change of a run, as a line under its item: the change's mark, what
 * the record is (a sentence), then what changed and why, and on the right
 * what became of it. The same line on a desk and a phone; a phone puts the
 * status under the words.
 */
export function ChangeLine({
  change,
  sentence,
  fields,
  detail,
  status,
  muted = false
}: {
  change: ChangeType;
  sentence: ReactNode;
  /** The changed fields, for an update. */
  fields?: ReactNode;
  /** A muted line under it: the reason, the release date. */
  detail?: ReactNode;
  status?: ReactNode;
  /** A deleted record reads as gone. */
  muted?: boolean;
}) {
  return (
    <li className="flex min-h-11 min-w-0 items-start gap-2.5 py-2">
      <ChangeIcon type={change} className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-start sm:gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span
            className={cn(
              "min-w-0 text-sm [overflow-wrap:anywhere]",
              muted && "text-muted-foreground"
            )}
          >
            {sentence}
          </span>
          {fields}
          {detail && (
            <div className="min-w-0 text-xs text-muted-foreground">
              {detail}
            </div>
          )}
        </div>
        {status && <div className="shrink-0">{status}</div>}
      </div>
    </li>
  );
}

/** The list a run of change lines sits in, under its item. */
export function ChangeLines({
  children,
  className
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <ul
      className={cn("flex w-full flex-col divide-y divide-border", className)}
    >
      {children}
    </ul>
  );
}

/**
 * Whether a click on an item row should leave it be: it landed on a control
 * of its own (the item's link, the chevron), came from a portal (a tooltip
 * or popover), or ended a text selection, such as copying the item's name.
 */
function keepsRow(event: MouseEvent<HTMLElement>) {
  const target = event.target as HTMLElement;
  if (!event.currentTarget.contains(target)) return true;
  // a selection in the row, not one left in the search box
  const selection = window.getSelection();
  if (
    selection &&
    !selection.isCollapsed &&
    selection.anchorNode &&
    event.currentTarget.contains(selection.anchorNode)
  ) {
    return true;
  }
  const control = target.closest(
    "a, button, input, select, textarea, [role=button]"
  );
  return control !== null && control !== event.currentTarget;
}

/**
 * An item heading its changes on a phone: its number and name, its counts,
 * and a chevron that opens its changes (as the ERP list's expandable rows).
 */
export function PhoneGroupHeader({
  item,
  context,
  counts,
  expansion
}: {
  item: ReactNode;
  context?: ReactNode;
  counts?: ReactNode;
  expansion?: { expanded: boolean; onToggle: () => void };
}) {
  const { t } = useLingui();
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a tap target the size of the header; the chevron <button> is the keyboard and screen-reader control, and the header holds the item's link, so it cannot be a button itself
    <div
      onClick={
        expansion
          ? (event) => {
              if (!keepsRow(event)) expansion.onToggle();
            }
          : undefined
      }
      className={cn(
        "flex min-w-0 items-center gap-3 border-b border-border px-4 py-3",
        expansion && "cursor-pointer",
        expansion?.expanded !== false && "bg-muted/40"
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {item}
        {(context || counts) && (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {counts}
            {context}
          </div>
        )}
      </div>
      {expansion && (
        <button
          type="button"
          aria-expanded={expansion.expanded}
          aria-label={expansion.expanded ? t`Collapse` : t`Expand`}
          onClick={expansion.onToggle}
          className="-my-2 -mr-2 flex size-11 shrink-0 items-center justify-center text-muted-foreground"
        >
          <LuChevronRight
            className={cn(
              "size-5 transition-transform duration-150 motion-reduce:transition-none",
              expansion.expanded && "rotate-90"
            )}
          />
        </button>
      )}
    </div>
  );
}

/** A column of the item rows, after the item (and its location). */
export type RunItemColumn<G> = {
  key: string;
  header: ReactNode;
  cell: (group: G) => ReactNode;
  className?: string;
};

/**
 * A tab's changes by item: one row per item that opens, one level only, to
 * its change lines. A table on a desk, a list on a phone; the first 100 items,
 * then Show more. One item found starts open, in every row it has.
 */
export function RunItems<G extends { key: string; itemId: string }>({
  groups,
  item,
  location,
  columns,
  phoneContext,
  phoneCounts,
  changes
}: {
  groups: G[];
  /** The item's number and name; `phone` lets it take the row's width. */
  item: (group: G, phone: boolean) => ReactNode;
  /** The location's name: given only when the run planned more than one. */
  location?: (group: G) => string | null | undefined;
  columns: RunItemColumn<G>[];
  /** What a phone shows under the item, after its counts. */
  phoneContext?: (group: G) => ReactNode;
  phoneCounts: (group: G) => ReactNode;
  /** The item's change lines, inset by `className`. */
  changes: (group: G, className: string) => ReactNode;
}) {
  const { t } = useLingui();
  const { isPhone } = useViewport();
  const [limit, setLimit] = useState(PAGE);
  // One item found (at two locations, or made and bought, it is two rows):
  // its rows start open, and close like any other. A new search remounts
  // the list, so this is worked out again for it.
  const [expanded, setExpanded] = useState<Set<string>>(() =>
    new Set(groups.map((group) => group.itemId)).size === 1
      ? new Set(groups.map((group) => group.key))
      : new Set()
  );
  const isOpen = (key: string) => expanded.has(key);
  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const page = groups.slice(0, limit);

  return (
    <VStack spacing={3} className="w-full">
      {isPhone ? (
        // the drawer's padding gives way, so a row spans the phone like a list
        <div className="-mx-4 w-[calc(100%+2rem)] border-t border-border">
          {page.map((group) => {
            const open = isOpen(group.key);
            const place = location?.(group);
            return (
              <Fragment key={group.key}>
                <PhoneGroupHeader
                  item={item(group, true)}
                  counts={phoneCounts(group)}
                  context={
                    <>
                      {phoneContext?.(group)}
                      {place && (
                        <span className="min-w-0 truncate">{place}</span>
                      )}
                    </>
                  }
                  expansion={{
                    expanded: open,
                    onToggle: () => toggle(group.key)
                  }}
                />
                {open &&
                  // inset under their item, so a change never reads as one
                  changes(group, "border-b border-border pl-9 pr-4")}
              </Fragment>
            );
          })}
        </div>
      ) : (
        <Table className="min-w-[640px] [&_td]:px-4 [&_th]:px-4 [&_th]:whitespace-nowrap">
          <Thead>
            <Tr>
              <Th className="w-px" />
              <Th>
                <Trans>Item</Trans>
              </Th>
              {location && (
                <Th>
                  <Trans>Location</Trans>
                </Th>
              )}
              {columns.map((column) => (
                <Th key={column.key}>{column.header}</Th>
              ))}
            </Tr>
          </Thead>
          <Tbody>
            {page.map((group) => {
              const open = isOpen(group.key);
              return (
                <Fragment key={group.key}>
                  <Tr
                    // the whole row opens its changes; the chevron is its
                    // keyboard way in
                    onClick={(event) => {
                      if (!keepsRow(event)) toggle(group.key);
                    }}
                    className={cn("cursor-pointer", open && "bg-muted/30")}
                  >
                    <Td className="w-px">
                      <IconButton
                        aria-label={open ? t`Hide changes` : t`Show changes`}
                        aria-expanded={open}
                        variant="ghost"
                        size="sm"
                        icon={open ? <LuChevronDown /> : <LuChevronRight />}
                        onClick={() => toggle(group.key)}
                      />
                    </Td>
                    <Td>{item(group, false)}</Td>
                    {location && (
                      <Td>
                        <LocationName name={location(group)} />
                      </Td>
                    )}
                    {columns.map((column) => (
                      <Td key={column.key} className={column.className}>
                        {column.cell(group)}
                      </Td>
                    ))}
                  </Tr>
                  {open && (
                    <Tr className="hover:bg-transparent">
                      <Td
                        colSpan={columns.length + (location ? 3 : 2)}
                        className="bg-muted/30 !p-0"
                      >
                        {/* the item row sets the width: a long reason is cut
                            to it, never widening the table past the drawer */}
                        <div className="w-0 min-w-full">
                          {changes(group, "pl-14 pr-4")}
                        </div>
                      </Td>
                    </Tr>
                  )}
                </Fragment>
              );
            })}
          </Tbody>
        </Table>
      )}
      <ShowMore
        shown={page.length}
        total={groups.length}
        onMore={() => setLimit((current) => current + PAGE)}
      />
    </VStack>
  );
}
