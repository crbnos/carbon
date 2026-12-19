// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The English of the `needsAccess` reason (`refusalReason`): `reasonText`
// (`../database-error`) reads it, and `ErrorReason` translates it the same way.

import { type GateLevel, LEVEL_ACTION } from "./levels";
import type { NeedsAccessReason } from "./refusal";
import { MODULES, moduleOf, pageById } from "./registry";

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

/** A page's level is null when the reason names an unknown one; a reason not in this shape names no page. */
export function needsAccessParts(values: NeedsAccessReason["values"]): {
  pages: { label: string; level: GateLevel | null }[];
  all: boolean;
} {
  const pages = Array.isArray(values.pages) ? values.pages : [];
  return {
    pages: pages.map(({ page, level }) => ({
      label: accessLabel(page),
      level: isGateLevel(level) ? level : null
    })),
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
  values: NeedsAccessReason["values"],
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

export function needsAccessText(values: NeedsAccessReason["values"]): string {
  const { pages, level, perPage } = needsAccessList(
    values,
    "en",
    (word) => ACCESS_LEVEL_WORD[word]
  );
  if (level) return `You need ${pages}: ${ACCESS_LEVEL_WORD[level]}`;
  return perPage ? `You need ${pages}` : `You need access to ${pages}`;
}
