// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The `needsAccess` reason: the pages a refused caller needs, as data. The
// one rule both the service-function gate and the route gate name pages by.

import { type AccessActor, type AccessRequirement, admits } from "./admits";
import { type GateLevel, lowerLevel } from "./levels";
import type { AnyGate, PageGate } from "./resolve";

/** A page a refused caller needs, and the level they need on it. */
export type NeededPage = { page: string; level: GateLevel };

/** `match: "all"`: every page is needed; `"any"`: any one of them is enough. */
export type NeedsAccessReason = {
  code: "needsAccess";
  values: { pages: NeededPage[]; match: "all" | "any" };
};

function neededPages(gate: PageGate): NeededPage[] {
  return (Object.entries(gate) as [string, GateLevel | undefined][]).flatMap(
    ([page, level]) => (level ? [{ page, level }] : [])
  );
}

/** The gates of a list or an `{ anyOf }`, else null. */
function alternativesOf(gate: AnyGate): readonly PageGate[] | null {
  if (Array.isArray(gate)) return gate as readonly PageGate[];
  if ("anyOf" in gate) return (gate as { anyOf: readonly PageGate[] }).anyOf;
  return null;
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
  const list = alternativesOf(gate);
  if (list) {
    const lowest = new Map<string, GateLevel>();
    for (const { page, level } of list.flatMap(neededPages)) {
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
    ({ page, level }) =>
      !admits(actor, companyId, { [page]: level } as PageGate)
  );
  return {
    code: "needsAccess",
    values: { pages: lacking.length > 0 ? lacking : pages, match: "all" }
  };
}
