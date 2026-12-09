// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useVirtualizer } from "@tanstack/react-virtual";
import type {
  SuggestionKeyDownProps,
  SuggestionProps
} from "@tiptap/suggestion";
import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from "react";
import type { MentionSuggestion } from "../extensions/mention";

export interface MentionListRef {
  onKeyDown: (props: SuggestionKeyDownProps) => boolean;
}

export interface MentionListProps extends SuggestionProps<MentionSuggestion> {}

const ITEM_HEIGHT = 44;
const HEADER_HEIGHT = 28;
const MAX_HEIGHT = 6 * ITEM_HEIGHT + HEADER_HEIGHT;

type Row =
  | { kind: "header"; group: string }
  | { kind: "item"; item: MentionSuggestion; index: number };

/**
 * The link a picked suggestion inserts. Only its id and label: the menu's
 * icon, helper and section are not the link's.
 */
export function mentionAttrs(item: MentionSuggestion) {
  return { id: item.id, label: item.chipLabel ?? item.label };
}

/** The items, with a header row where each named section starts. */
function toRows(items: MentionSuggestion[]): Row[] {
  const rows: Row[] = [];
  let group: string | undefined;
  items.forEach((item, index) => {
    if (item.group && item.group !== group) {
      rows.push({ kind: "header", group: item.group });
    }
    group = item.group;
    rows.push({ kind: "item", item, index });
  });
  return rows;
}

export const MentionList = forwardRef<MentionListRef, MentionListProps>(
  (props, ref) => {
    const { items } = props;
    const rows = useMemo(() => toRows(items), [items]);
    // Item index -> row index, for scrolling the selection into view.
    const rowOf = useMemo(() => {
      const at: number[] = [];
      rows.forEach((row, i) => {
        if (row.kind === "item") at[row.index] = i;
      });
      return at;
    }, [rows]);

    // The selection resets to the top whenever the results change: keyed on
    // the list itself, so no effect is needed to reset it.
    const [selection, setSelection] = useState({ items, index: 0 });
    const selectedIndex = selection.items === items ? selection.index : 0;
    const parentRef = useRef<HTMLDivElement>(null);

    // The virtualizer lays rows out again only when the count or this key
    // function changes, so it is new with each set of rows: a header that
    // moves to another index with the count unchanged gets its own height.
    const getItemKey = useCallback(
      (i: number) => {
        const row = rows[i];
        if (!row) return i;
        return row.kind === "header"
          ? `header:${row.group}`
          : `item:${row.item.id}`;
      },
      [rows]
    );

    const virtualizer = useVirtualizer({
      count: rows.length,
      getScrollElement: () => parentRef.current,
      estimateSize: (i) =>
        rows[i]?.kind === "header" ? HEADER_HEIGHT : ITEM_HEIGHT,
      getItemKey,
      overscan: 5
    });

    const select = (index: number) => {
      setSelection({ items, index });
      virtualizer.scrollToIndex(rowOf[index] ?? 0, { align: "auto" });
    };

    useImperativeHandle(ref, () => ({
      onKeyDown: ({ event }: SuggestionKeyDownProps) => {
        // Nothing to pick: let the editor have the key.
        if (items.length === 0) return false;
        if (event.key === "ArrowUp") {
          select((selectedIndex + items.length - 1) % items.length);
          return true;
        }
        if (event.key === "ArrowDown") {
          select((selectedIndex + 1) % items.length);
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          const item = items[selectedIndex];
          if (item) props.command(mentionAttrs(item));
          return true;
        }
        return false;
      }
    }));

    if (items.length === 0) {
      return (
        <div className="bg-popover border rounded-md shadow-md px-3 py-2 text-muted-foreground text-sm">
          {props.query ? `No matches for "${props.query}"` : "No results"}
        </div>
      );
    }

    const height = rows.reduce(
      (sum, row) => sum + (row.kind === "header" ? HEADER_HEIGHT : ITEM_HEIGHT),
      0
    );

    return (
      <div
        role="listbox"
        className="bg-popover text-popover-foreground border rounded-md shadow-md overflow-hidden min-w-[280px] max-w-[360px]"
      >
        <div
          ref={parentRef}
          className="overflow-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
          style={{ height: `${Math.min(height, MAX_HEIGHT)}px` }}
        >
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative"
            }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = rows[virtualRow.index];
              if (!row) return null;
              const style = {
                height: `${virtualRow.size}px`,
                transform: `translateY(${virtualRow.start}px)`
              };
              if (row.kind === "header") {
                return (
                  <div
                    key={`header-${row.group}`}
                    role="presentation"
                    className="absolute top-0 left-0 w-full flex items-end px-3 pb-1 text-xs font-medium text-muted-foreground"
                    style={style}
                  >
                    {row.group}
                  </div>
                );
              }
              const { item, index } = row;
              const isSelected = index === selectedIndex;
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`absolute top-0 left-0 w-full flex items-center gap-2 text-left px-3 text-sm ${
                    isSelected
                      ? "bg-accent text-accent-foreground"
                      : "hover:bg-accent/50"
                  }`}
                  style={style}
                  key={item.id}
                  // Keep focus in the editor, so typing goes on narrowing.
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setSelection({ items, index })}
                  onClick={() => props.command(mentionAttrs(item))}
                >
                  {item.icon && (
                    <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
                      {item.icon}
                    </span>
                  )}
                  <span className="flex min-w-0 flex-col justify-center gap-0.5">
                    <span className="truncate leading-tight">{item.label}</span>
                    {item.helper && (
                      <span className="truncate text-xs leading-tight text-muted-foreground">
                        {item.helper}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }
);

MentionList.displayName = "MentionList";
