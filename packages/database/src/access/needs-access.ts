// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The `needsAccess` reason: the pages a refused caller needs, as data, the one
// rule both the service-function gate and the route gate name pages by; and
// its English, which `reasonText` (`../database-error`) reads and
// `ErrorReason` translates the same way.

import { type AccessActor, admits, type AccessRequirement } from "./admits";
import { type GateLevel, LEVEL_ACTION, lowerLevel } from "./levels";
import { MODULES, moduleOf, type PageId, pageById, pageGate } from "./registry";
import { alternatives, isAnyOf, type PageGate } from "./resolve";

/** A page a refused caller needs, and the level they need on it. */
type NeededPage = { page: string; level: GateLevel };

/** `match: "all"`: every page is needed; `"any"`: any one of them is enough. */
export type NeedsAccessReason = {
  code: "needsAccess";
  values: { pages: NeededPage[]; match: "all" | "any" };
};

function neededPages(gate: PageGate): { page: PageId; level: GateLevel }[] {
  return (Object.entries(gate) as [PageId, GateLevel | undefined][]).flatMap(
    ([page, level]) => (level ? [{ page, level }] : [])
  );
}

/**
 * Why `actor` is refused `gate` in the company; null when the gate names no
 * page (`"system"`, `"employee"`, `{}`). A list names every page, any one
 * enough, each at the lowest level a gate asks of it. A page gate names the
 * pages the actor lacks, all needed; every page when they hold each alone
 * (refused for another reason: not a member).
 */
export function refusalReason(
  gate: AccessRequirement,
  actor: AccessActor,
  companyId: string
): NeedsAccessReason | null {
  if (typeof gate === "string") return null;
  if (Array.isArray(gate) || isAnyOf(gate)) {
    const lowest = new Map<string, GateLevel>();
    for (const { page, level } of alternatives(gate).flatMap(neededPages)) {
      const held = lowest.get(page);
      lowest.set(page, held ? (lowerLevel(held, level) as GateLevel) : level);
    }
    if (lowest.size === 0) return null;
    const pages = [...lowest].map(([page, level]) => ({ page, level }));
    return { code: "needsAccess", values: { pages, match: "any" } };
  }
  const pages = neededPages(gate as PageGate);
  if (pages.length === 0) return null;
  const lacking = pages.filter(
    ({ page, level }) => !admits(actor, companyId, pageGate(page, level))
  );
  return {
    code: "needsAccess",
    values: { pages: lacking.length > 0 ? lacking : pages, match: "all" }
  };
}

/** A page as the access grid names it: `Items › Parts`, or the module alone for a one-page module. */
function accessLabel(pageId: string): string {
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

/** A level by the action it adds, as the access grid's columns name it. */
const ACCESS_LEVEL_WORD = Object.fromEntries(
  Object.entries(LEVEL_ACTION).map(([level, action]) => [
    level,
    action.charAt(0).toUpperCase() + action.slice(1)
  ])
) as Record<GateLevel, string>;

/**
 * One rule for the English and the translated text; `perPage` when the pages
 * need different levels. A page's level is null when the reason names an
 * unknown one; a reason not in this shape names no page.
 */
export function needsAccessList(
  values: NeedsAccessReason["values"],
  locale: string,
  levelWord: (level: GateLevel) => string
): { pages: string; level: GateLevel | null; perPage: boolean } {
  const pages = (Array.isArray(values.pages) ? values.pages : []).map(
    ({ page, level }) => ({
      label: accessLabel(page),
      level: isGateLevel(level) ? level : null
    })
  );
  const list = new Intl.ListFormat(locale, {
    style: "long",
    type: values.match === "all" ? "conjunction" : "disjunction"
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
