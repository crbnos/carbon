// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The `needsAccess` reason: the pages a refused caller needs. Kept apart from
// `error-reason` because it reads the access registry at runtime.

import {
  type GateLevel,
  LEVEL_ACTION,
  MODULES,
  moduleOf,
  type PageGate,
  pageById
} from "@carbon/database/access";
import type { FailureReason } from "./error-reason";

/** `pages` joined by `|`; `match: "all"` (set by `gateReason`) means every page, else any one. */
export function needsAccessReason(
  pages: readonly string[],
  level?: GateLevel
): FailureReason {
  return {
    code: "needsAccess",
    values: { pages: pages.join("|"), ...(level ? { level } : {}) }
  };
}

function levelEntries(gate: PageGate): [string, GateLevel][] {
  return (Object.entries(gate) as [string, GateLevel | undefined][]).filter(
    (entry): entry is [string, GateLevel] => !!entry[1]
  );
}

/**
 * Null when the gate names no page. A list names every page; a gate names the pages `held` lacks, all
 * needed (`match: "all"`), with their shared level or each page's own (`levels`).
 */
export function gateReason(
  gate: PageGate | readonly PageGate[],
  held?: (gate: PageGate) => boolean
): FailureReason | null {
  if (Array.isArray(gate)) {
    const entries = (gate as readonly PageGate[]).flatMap(levelEntries);
    if (entries.length === 0) return null;
    const levels = new Set(entries.map(([, level]) => level));
    return needsAccessReason(
      [...new Set(entries.map(([page]) => page))],
      levels.size === 1 ? entries[0]![1] : undefined
    );
  }
  const entries = levelEntries(gate as PageGate);
  if (entries.length === 0) return null;
  const lacking = held
    ? entries.filter(([page, level]) => !held({ [page]: level } as PageGate))
    : entries;
  // A caller who holds each page alone was refused for another reason (not a member).
  const named = lacking.length > 0 ? lacking : entries;
  const levels = named.map(([, level]) => level);
  const shared = new Set(levels).size === 1 ? levels[0] : undefined;
  const reason = needsAccessReason(
    named.map(([page]) => page),
    shared
  );
  if (named.length === 1) return reason;
  reason.values.match = "all";
  if (!shared) reason.values.levels = levels.join("|");
  return reason;
}

/** A page as the access grid names it: `Items › Parts`, or the module alone for a one-page module. */
export function accessLabel(pageId: string): string {
  const page = pageById(pageId);
  if (!page) return pageId;
  const module = MODULES.find((m) => m.id === moduleOf(pageId));
  if (!module) return page.label;
  return page.id.includes(".")
    ? `${module.label} › ${page.label}`
    : module.label;
}

function isGateLevel(value: string | undefined): value is GateLevel {
  return !!value && Object.hasOwn(LEVEL_ACTION, value);
}

/** A page's level is null when the reason names none, or an unknown one. */
export function needsAccessParts(values: Record<string, string>): {
  pages: { label: string; level: GateLevel | null }[];
  all: boolean;
} {
  const ids = (values.pages ?? "").split("|").filter(Boolean);
  const levels = values.levels?.split("|");
  const own = levels?.length === ids.length ? levels : undefined;
  return {
    pages: ids.map((id, i) => {
      const level = own ? own[i] : values.level;
      return {
        label: accessLabel(id),
        level: isGateLevel(level) ? level : null
      };
    }),
    all: values.match === "all"
  };
}

/** A level by the action it adds, as the access grid's columns name it. */
export const ACCESS_LEVEL_WORD = Object.fromEntries(
  Object.entries(LEVEL_ACTION).map(([level, action]) => [
    level,
    action.charAt(0).toUpperCase() + action.slice(1)
  ])
) as Record<GateLevel, string>;

/** One rule for the English and the translated text; `perPage` when the pages need different levels. */
export function needsAccessList(
  values: Record<string, string>,
  locale: string,
  levelWord: (level: GateLevel) => string
): { pages: string; level: GateLevel | null; perPage: boolean } {
  const { pages, all } = needsAccessParts(values);
  const list = new Intl.ListFormat(locale, {
    style: "long",
    type: all ? "conjunction" : "disjunction"
  });
  const levels = new Set(pages.map((page) => page.level));
  const perPage = levels.size > 1 && !levels.has(null);
  return {
    pages: list.format(
      pages.map((page) =>
        perPage ? `${page.label}: ${levelWord(page.level!)}` : page.label
      )
    ),
    level: levels.size === 1 ? (pages[0]?.level ?? null) : null,
    perPage
  };
}

export function needsAccessText(values: Record<string, string>): string {
  const { pages, level, perPage } = needsAccessList(
    values,
    "en",
    (word) => ACCESS_LEVEL_WORD[word]
  );
  if (level) return `You need ${pages}: ${ACCESS_LEVEL_WORD[level]}`;
  return perPage ? `You need ${pages}` : `You need access to ${pages}`;
}
