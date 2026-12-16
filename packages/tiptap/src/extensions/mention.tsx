// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  MentionNodeAttrs,
  MentionOptions
} from "@tiptap/extension-mention";
import Mention from "@tiptap/extension-mention";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { ReactNodeViewProps } from "@tiptap/react";
import { ReactNodeViewRenderer, ReactRenderer } from "@tiptap/react";
import type {
  SuggestionKeyDownProps,
  SuggestionProps
} from "@tiptap/suggestion";
import type { ComponentType, ReactNode, RefAttributes, RefObject } from "react";
import tippy, { type Instance, type Props } from "tippy.js";
import type {
  MentionListProps,
  MentionListRef
} from "../components/mention-list";
import { MentionList } from "../components/mention-list";

export interface MentionSuggestion {
  id: string;
  label: string;
  /** A second line, also searched: a part number, say. */
  helper?: string;
  /**
   * The text the link shows once picked, when it differs from the menu's
   * `label`. The built-in list inserts it.
   */
  chipLabel?: string;
  /**
   * The list's section. Sections show in the order the items first name them,
   * so list the most relevant first ("Materials" before "All items").
   */
  group?: string;
  icon?: ReactNode;
}

// A long list is cut here: searching narrows it, and a menu of hundreds of
// rows helps no one.
const MAX_SUGGESTIONS = 50;

/** Lower is better; null when the item does not match. */
function matchScore(
  item: MentionSuggestion,
  query: string,
  tokens: string[]
): number | null {
  const label = item.label.toLowerCase();
  const helper = item.helper?.toLowerCase() ?? "";
  // Every word typed must appear somewhere: "m4 ti" finds "M4 x 8 Titanium".
  for (const token of tokens) {
    if (!label.includes(token) && !helper.includes(token)) return null;
  }
  if (label.startsWith(query) || helper.startsWith(query)) return 0;
  const wordStart = (text: string) =>
    text.split(/[\s\-_/.]+/).some((word) => word.startsWith(tokens[0]!));
  if (wordStart(label) || wordStart(helper)) return 1;
  return 2;
}

/**
 * The suggestions matching what was typed after the trigger, best first:
 * by section, then by how the text matches (start of the name or number,
 * start of a word, anywhere), keeping the given order among equals.
 */
export function rankMentionSuggestions(
  items: MentionSuggestion[],
  rawQuery: string,
  limit = MAX_SUGGESTIONS
): MentionSuggestion[] {
  const query = rawQuery.trim().toLowerCase();
  const groupRank = new Map<string | undefined, number>();
  for (const item of items) {
    if (!groupRank.has(item.group)) groupRank.set(item.group, groupRank.size);
  }
  if (!query) {
    // Already in order within each section; only the sections need sorting.
    return [...items]
      .sort((a, b) => groupRank.get(a.group)! - groupRank.get(b.group)!)
      .slice(0, limit);
  }
  const tokens = query.split(/\s+/);
  const scored: { item: MentionSuggestion; rank: number; index: number }[] = [];
  items.forEach((item, index) => {
    const score = matchScore(item, query, tokens);
    if (score === null) return;
    scored.push({ item, rank: groupRank.get(item.group)! * 3 + score, index });
  });
  return scored
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map(({ item }) => item);
}

/**
 * A drop-in replacement for `MentionList`. Must forward a `MentionListRef` so the
 * suggestion plugin can delegate key handling to it.
 */
export type MentionListComponent = ComponentType<
  MentionListProps & RefAttributes<MentionListRef>
>;

export interface CreateMentionSuggestionOptions {
  /**
   * The trigger character for this mention type (e.g., "@" for users, "#" for tags)
   */
  char: string;
  /**
   * The list of suggestions to show, or a function that returns them
   */
  items: MentionSuggestion[] | (() => MentionSuggestion[]);
  /**
   * Optional ref to the element to append the popup to
   */
  elementRef?: RefObject<Element> | null;
  /**
   * Overrides the default search (`rankMentionSuggestions`). A custom list that
   * does its own searching passes `() => true`.
   */
  filter?: (item: MentionSuggestion, query: string) => boolean;
  /**
   * Let the query run past a space, for names like "M4 x 8 Fastener". The
   * menu still closes when a space follows the trigger, or once a query with
   * a space matches nothing, so prose typed after a stray trigger does not
   * keep it open.
   */
  allowSpaces?: boolean;
  /**
   * The mention node's name, for the check that a chip may go where the
   * trigger was typed. Defaults to `mention`.
   */
  name?: string;
  /**
   * What may precede the trigger character. `@tiptap/suggestion` defaults to
   * `[" "]`, so the trigger is ignored mid-word; pass `null` to allow it anywhere.
   */
  allowedPrefixes?: string[] | null;
  /**
   * Fires when the popup opens and closes. The host needs this to stop competing
   * for keys — ProseMirror consults `editorProps.handleKeyDown` before plugins,
   * so a host that swallows Enter would swallow the popup's Enter too.
   */
  onActiveChange?: (active: boolean) => void;
  /**
   * Renders the popup instead of the built-in `MentionList`. Use when the host needs its own
   * list behaviour (grouping, drill-down, its own search). Defaults to `MentionList`.
   */
  listComponent?: MentionListComponent;
}

export function createMentionSuggestion({
  char,
  items,
  elementRef,
  filter,
  allowSpaces,
  name = "mention",
  allowedPrefixes,
  onActiveChange,
  listComponent
}: CreateMentionSuggestionOptions): MentionOptions["suggestion"] {
  const search = (query: string) => {
    const itemList = typeof items === "function" ? items() : items;
    return filter
      ? itemList.filter((item) => filter(item, query))
      : rankMentionSuggestions(itemList, query);
  };
  return {
    char,
    ...(allowedPrefixes !== undefined && { allowedPrefixes }),
    ...(allowSpaces && {
      allowSpaces,
      // This replaces Mention's own `allow`, so keep its check: no chip where
      // the parent cannot hold one, such as a code block.
      allow: ({ state, range }) => {
        const type = state.schema.nodes[name];
        const { parent } = state.doc.resolve(range.from);
        if (!type || !parent.type.contentMatch.matchType(type)) return false;
        const query = state.doc.textBetween(range.from + char.length, range.to);
        // A space straight after the trigger is prose ("torque @ 12 Nm"):
        // left open, the menu would take the Enter that ends the line.
        if (/^\s/.test(query)) return false;
        return !/\s/.test(query) || search(query).length > 0;
      }
    }),
    items: ({ query }) => search(query),
    render: () => {
      let component: ReactRenderer<MentionListRef> | null = null;
      let popup: Instance<Props>[] | null = null;

      return {
        onStart: (props: SuggestionProps<MentionSuggestion>) => {
          onActiveChange?.(true);
          component = new ReactRenderer(listComponent ?? MentionList, {
            props,
            editor: props.editor
          });

          if (!props.clientRect) {
            return;
          }

          popup = tippy("body", {
            getReferenceClientRect: props.clientRect as () => DOMRect,
            appendTo: () => elementRef?.current ?? document.body,
            content: component.element,
            showOnCreate: true,
            interactive: true,
            trigger: "manual",
            placement: "bottom-start"
          });
        },

        onUpdate(props: SuggestionProps<MentionSuggestion>) {
          component?.updateProps(props);

          if (!props.clientRect) {
            return;
          }

          popup?.[0]?.setProps({
            getReferenceClientRect: props.clientRect as () => DOMRect
          });
        },

        onKeyDown(props: SuggestionKeyDownProps) {
          if (props.event.key === "Escape") {
            popup?.[0]?.hide();
            return true;
          }

          return component?.ref?.onKeyDown(props) ?? false;
        },

        onExit() {
          onActiveChange?.(false);
          popup?.[0]?.destroy();
          component?.destroy();
        }
      };
    }
  };
}

export interface CreateMentionExtensionOptions {
  /**
   * A unique name for this mention extension (e.g., "item-mention", "customer-mention")
   */
  name: string;
  /**
   * The trigger character for this mention type
   */
  char: string;
  /**
   * The list of suggestions, or a function that returns them
   */
  items: MentionSuggestion[] | (() => MentionSuggestion[]);
  /**
   * Optional ref to append popup to
   */
  elementRef?: RefObject<Element> | null;
  /** See `CreateMentionSuggestionOptions`. */
  filter?: (item: MentionSuggestion, query: string) => boolean;
  /** See `CreateMentionSuggestionOptions`. */
  allowSpaces?: boolean;
  /**
   * Overrides the text shown inside the chip. Defaults to the trigger char
   * followed by the label, which is TipTap's own default.
   */
  renderLabel?: (attrs: { id: string | null; label?: string | null }) => string;
  /** See `CreateMentionSuggestionOptions`. */
  allowedPrefixes?: string[] | null;
  /** See `CreateMentionSuggestionOptions`. */
  onActiveChange?: (active: boolean) => void;
  /**
   * Renders the popup instead of the built-in `MentionList`. Use when the host needs its own
   * list behaviour (grouping, drill-down, its own search). Defaults to `MentionList`.
   */
  listComponent?: MentionListComponent;
  /**
   * Draws the chip itself as a React node view instead of static markup. Use when it
   * needs behaviour — a tooltip for a truncated label, say.
   */
  chipComponent?: ComponentType<ReactNodeViewProps>;
  /**
   * How wide the chip may grow before its label is cut off with an ellipsis:
   * `compact` (the default) caps it at 14rem; `line` lets it take the whole
   * line, for a label whose start must always show, such as a part number.
   * Either way it is one line high.
   */
  chipWidth?: "compact" | "line";
}

/** Color and shape alone, for a chip that lays its own contents out. */
export const MENTION_CHIP_TONE_CLASS =
  "rounded-full px-1.5 py-0 text-[0.8125rem] font-medium leading-5 bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-400";

/** The same pill for a token that no longer points at anything. */
export const MENTION_CHIP_INVALID_TONE_CLASS =
  "rounded-full px-1.5 py-0 text-[0.8125rem] font-medium leading-5 bg-destructive text-destructive-foreground";

/**
 * The chip styling, exported so a non-editable rendition of the same token matches.
 * `inline-block`, not `inline-flex` — `text-overflow: ellipsis` never applies to a flex
 * container's anonymous item, so a long label used to overflow onto the line below.
 */
export const MENTION_CHIP_CLASS = `inline-block max-w-[14rem] overflow-hidden text-ellipsis whitespace-nowrap align-middle ${MENTION_CHIP_TONE_CLASS}`;

/** The chip for `chipWidth: "line"`: as wide as the line allows, still one line. */
const MENTION_CHIP_LINE_CLASS = `inline-block max-w-full overflow-hidden text-ellipsis whitespace-nowrap align-middle ${MENTION_CHIP_TONE_CLASS}`;

/**
 * Creates a configured mention extension for a specific type of mention.
 *
 * @example
 * // Create an items mention with @ trigger
 * const ItemMention = createMentionExtension({
 *   name: "item-mention",
 *   char: "@",
 *   items: [
 *     { id: "1", label: "Widget A" },
 *     { id: "2", label: "Widget B" },
 *   ],
 * });
 *
 * @example
 * // Create a customer mention with # trigger
 * const CustomerMention = createMentionExtension({
 *   name: "customer-mention",
 *   char: "#",
 *   items: [
 *     { id: "c1", label: "Acme Corp" },
 *     { id: "c2", label: "Global Inc" },
 *   ],
 * });
 */
export function createMentionExtension({
  name,
  char,
  items,
  elementRef,
  filter,
  allowSpaces,
  renderLabel,
  allowedPrefixes,
  onActiveChange,
  listComponent,
  chipComponent,
  chipWidth = "compact"
}: CreateMentionExtensionOptions) {
  const text = renderLabel
    ? ({ node }: { node: ProseMirrorNode }) =>
        renderLabel(node.attrs as MentionNodeAttrs)
    : undefined;

  return Mention.configure({
    HTMLAttributes: {
      class:
        chipWidth === "line" ? MENTION_CHIP_LINE_CLASS : MENTION_CHIP_CLASS,
      "data-mention-type": name
    },
    suggestion: createMentionSuggestion({
      char,
      items,
      elementRef,
      filter,
      allowSpaces,
      name,
      allowedPrefixes,
      onActiveChange,
      listComponent
    }),
    ...(text && {
      renderText: text,
      renderHTML: ({ node, options }) => [
        "span",
        { ...options.HTMLAttributes },
        text({ node })
      ]
    })
  }).extend({
    name,
    // The base extension declares `id` and `label` only; an undeclared attribute is
    // dropped on the way into the document.
    addAttributes() {
      return {
        ...this.parent?.(),
        invalid: {
          default: false,
          parseHTML: (element) =>
            element.getAttribute("data-invalid") === "true",
          renderHTML: (attributes) =>
            attributes.invalid ? { "data-invalid": "true" } : {}
        }
      };
    },
    // `as: "span"` — the default container is a div, which would break the line inside
    // the paragraph the chip sits in.
    ...(chipComponent && {
      addNodeView: () => ReactNodeViewRenderer(chipComponent, { as: "span" })
    })
  });
}

export { Mention };
