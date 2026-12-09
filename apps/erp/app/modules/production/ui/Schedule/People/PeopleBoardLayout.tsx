// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Badge, Button, cn, Input, ScrollArea } from "@carbon/react";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { createContext, useContext, useMemo, useState } from "react";
import { LuSearch, LuStickyNote } from "react-icons/lu";
import { EmployeeAvatar } from "~/components";

/** Who a station row is, for the roster search to find. */
export type Searchable = { name: string | null; abilities: string[] };

/**
 * The roster search is the board's one search: it filters the people still
 * to place and lights up the matching people already at stations, so a lead
 * can find anyone from one box.
 */
const BoardSearch = createContext<{
  /** as typed */
  input: string;
  setInput: (input: string) => void;
  /** trimmed and lower-cased, for matching */
  query: string;
  /** distinct people at stations the query matches */
  placedMatches: number;
}>({ input: "", setInput: () => {}, query: "", placedMatches: 0 });

/**
 * The day and week boards share one shape: the people still to place pinned
 * on the left, every station as a tile in a wrapping grid on the right, and
 * pickers (never drag) to move people between them.
 */
export function BoardSplit({
  roster,
  placed,
  children
}: {
  roster: ReactNode;
  /** everyone at a station, one entry per person */
  placed: Searchable[];
  children: ReactNode;
}) {
  const [input, setInput] = useState("");
  const query = input.trim().toLowerCase();
  const search = useMemo(
    () => ({
      input,
      setInput,
      query,
      placedMatches: query
        ? placed.filter((p) => matchesRoster(query, p.name, p.abilities)).length
        : 0
    }),
    [input, query, placed]
  );
  return (
    <BoardSearch.Provider value={search}>
      <div className="flex h-full w-full overflow-hidden max-md:flex-col">
        {roster}
        <div className="min-h-0 flex-1 overflow-y-auto bg-muted/30">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] content-start items-start gap-3 p-3">
            {children}
          </div>
        </div>
      </div>
    </BoardSearch.Provider>
  );
}

/** The left panel: a title, a count and a search the caller filters by. */
export function RosterPanel({
  title,
  count,
  children
}: {
  title: string;
  count: number;
  children: (query: string) => ReactNode;
}) {
  const { t } = useLingui();
  const { input, setInput, query, placedMatches } = useContext(BoardSearch);
  return (
    <aside
      aria-label={title}
      className="flex w-[300px] flex-shrink-0 flex-col border-r bg-card max-md:h-[45dvh] max-md:w-full max-md:border-b max-md:border-r-0"
    >
      <div className="flex flex-col gap-2 border-b p-3">
        <div className="flex items-center justify-between">
          <span className="text-sm font-semibold">{title}</span>
          <Badge variant="secondary">{count}</Badge>
        </div>
        <div className="relative">
          <LuSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            size="sm"
            className="pl-8"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={t`Search people or skills`}
            aria-label={t`Search people or skills`}
          />
        </div>
        <p
          aria-live="polite"
          className="px-1 text-xs text-muted-foreground empty:sr-only"
        >
          {placedMatches > 0 &&
            t`${plural(placedMatches, {
              one: "# matching person placed, highlighted",
              other: "# matching people placed, highlighted"
            })}`}
        </p>
      </div>
      <ScrollArea className="flex-1">
        <div className="flex flex-col gap-4 p-2">{children(query)}</div>
      </ScrollArea>
    </aside>
  );
}

export function RosterGroup({
  label,
  count,
  children
}: {
  label: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="flex items-center justify-between px-1 text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
        <span>{label}</span>
        <span className="tabular-nums">{count}</span>
      </h3>
      {children}
    </section>
  );
}

/** Everyone at a station, once each, for the board search to count. */
export function placedPeople<K>(
  columns: Map<
    K,
    { employee: { id: string; name: string | null }; abilities: string[] }[]
  >,
  poolKey: K
): Searchable[] {
  const byEmployee = new Map<string, Searchable>();
  for (const [key, items] of columns) {
    if (key === poolKey) continue;
    for (const item of items)
      byEmployee.set(item.employee.id, {
        name: item.employee.name,
        abilities: item.abilities
      });
  }
  return [...byEmployee.values()];
}

/** Name or skill contains the (lower-cased) query. */
export function matchesRoster(
  query: string,
  name: string | null,
  abilities: string[]
) {
  return (
    !query ||
    (name ?? "").toLowerCase().includes(query) ||
    abilities.some((ability) => ability.toLowerCase().includes(query))
  );
}

// Past this many people a tile folds, so one crowded station neither buries
// its own Assign nor pushes every other station below the fold.
const FOLD_AT = 6;

/** One station: name, headcount, a coverage line, its people, its Assign. */
export function StationTile({
  name,
  summary,
  rows,
  footer
}: {
  name: string;
  summary: ReactNode;
  rows: { key: string; who: Searchable; node: ReactNode }[];
  footer: ReactNode;
}) {
  const { t } = useLingui();
  const { query } = useContext(BoardSearch);
  const [expanded, setExpanded] = useState(false);
  const isMatch = (row: (typeof rows)[number]) =>
    !!query && matchesRoster(query, row.who.name, row.who.abilities);
  const hasMatch = rows.some(isMatch);
  // fold to one fewer than the limit, so "Show more" never reveals just one;
  // a folded tile still shows whoever the search matches
  const folded = rows.length > FOLD_AT && !expanded;
  const shown = folded
    ? rows.filter((row, i) => i < FOLD_AT - 1 || isMatch(row))
    : rows;
  const hidden = rows.length - shown.length;
  return (
    <section
      aria-label={name}
      className={cn(
        "flex min-h-[132px] flex-col rounded-xl border bg-card transition-opacity",
        query && !hasMatch && "opacity-50"
      )}
    >
      <div className="flex flex-col gap-1.5 px-3 pt-2.5 pb-2">
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">
            {name}
          </span>
          <span className="text-xs tabular-nums text-muted-foreground">
            {rows.length}
          </span>
        </div>
        {summary}
      </div>
      <div className="flex flex-1 flex-col gap-1 px-2 pb-2">
        {shown.map((row) => (
          <div
            key={row.key}
            className={cn(
              "rounded-lg transition-opacity",
              hasMatch &&
                (isMatch(row)
                  ? "ring-2 ring-primary ring-offset-1 ring-offset-card"
                  : "opacity-40")
            )}
          >
            {row.node}
          </div>
        ))}
        {rows.length > FOLD_AT && (hidden > 0 || expanded) && (
          <Button
            variant="ghost"
            size="sm"
            className="justify-start text-muted-foreground"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? t`Show fewer` : t`Show ${hidden} more`}
          </Button>
        )}
        {footer}
      </div>
    </section>
  );
}

/**
 * A person on either board: avatar, name, one muted line of context, and
 * trailing facts or actions. A tap anywhere opens it; the name is the
 * keyboard control.
 */
export function PersonRow({
  employeeId,
  name,
  detail,
  note,
  trailing,
  muted,
  onOpen
}: {
  employeeId: string;
  name: string | null;
  detail?: string;
  note?: string | null;
  trailing?: ReactNode;
  muted?: boolean;
  onOpen?: () => void;
}) {
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- pointer-only shortcut so a tap anywhere on the row opens it; the name button is the keyboard/AT control
    <div
      onClick={(e) => {
        // React bubbles clicks out of portals (the ⋯ menu) into this row
        if (!e.currentTarget.contains(e.target as Node)) return;
        if ((e.target as HTMLElement).closest("a, button, [role=menuitem]"))
          return;
        onOpen?.();
      }}
      className={cn(
        "group flex min-h-11 items-center gap-2 rounded-lg border bg-card px-2 py-1 transition-colors",
        onOpen && "cursor-pointer hover:bg-accent/50",
        muted && "opacity-60"
      )}
    >
      <div className="flex-shrink-0">
        <EmployeeAvatar employeeId={employeeId} withName={false} size="xs" />
      </div>
      <div className="min-w-0 flex-1 leading-tight">
        {onOpen ? (
          <button
            type="button"
            className="block max-w-full truncate rounded-sm text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onOpen}
          >
            {name}
          </button>
        ) : (
          <p className="truncate text-sm font-medium">{name}</p>
        )}
        {(detail || note) && (
          <p className="flex items-center gap-1 truncate text-xs text-muted-foreground">
            {note && (
              <LuStickyNote
                className="h-3 w-3 flex-shrink-0"
                aria-label={note}
              />
            )}
            <span className="truncate tabular-nums">{detail || note}</span>
          </p>
        )}
      </div>
      {trailing && (
        <div className="flex flex-shrink-0 items-center gap-1">{trailing}</div>
      )}
    </div>
  );
}
