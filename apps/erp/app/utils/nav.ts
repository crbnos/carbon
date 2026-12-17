// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type Gate,
  moduleOf,
  pageOfUrl,
  urlCoverage,
  urlSegments
} from "@carbon/database/access";
import type { Route } from "~/types";
import type { Handle } from "~/utils/handle";

type ModuleMatch = { pathname: string; handle?: unknown };

/**
 * The module the page on screen belongs to: that of the outermost matched
 * route that names one, by the page its URL belongs to or, for a route no
 * page covers (a module's layout, a memo's detail), by its `handle.module`.
 * Outermost, so a record's tab that another module's page owns (a customer's
 * bank accounts) stays in the record's module.
 */
export function moduleOfMatches(
  matches: readonly ModuleMatch[]
): string | undefined {
  for (const match of matches) {
    const page = pageOfUrl(match.pathname);
    if (page) return moduleOf(page);
    const module = (match.handle as Handle | undefined)?.module;
    if (module) return module;
  }
  return undefined;
}

type NavRoute = Pick<Route, "to" | "gate">;

type NavPermissions = { has: (gate: Gate) => boolean };

/**
 * The gate of a record's link to another module's list, filtered to the
 * record: it shows to everyone who can open the record, and the list checks
 * its own page.
 */
export const OPEN_LIST: Gate = {};

export function gateOfRoute(route: NavRoute): Gate {
  if (route.gate) return route.gate;
  const page = pageOfUrl(route.to);
  return page ? { [page]: "View" } : {};
}

type ActiveRoute = Pick<Route, "to">;

/**
 * The sidebar entries that are the one for the URL: of the entries whose
 * page is the page the URL belongs to (the longest registry path wins), or
 * for an entry with no page, whose `to` the URL contains, the one whose `to`
 * the URL starts with, longest first. More than one only on a tie.
 *
 * Decided once for the whole sidebar: each entry asking on its own looks up
 * every sibling's page, which on every render is the entries squared.
 */
export function urlOwners<R extends ActiveRoute>(
  routes: readonly R[],
  pathname: string
): ReadonlySet<R> {
  const page = pageOfUrl(pathname);
  const owning = routes.filter((route) => {
    const own = pageOfUrl(route.to);
    return own ? own === page : pathname.includes(route.to);
  });
  const url = urlSegments(pathname);
  const coverage = owning.map((route) => urlCoverage(route.to, url));
  const best = Math.max(...coverage);
  return new Set(owning.filter((_, i) => coverage[i] === best));
}

export function visibleRoutes<R extends NavRoute>(
  routes: readonly R[],
  permissions: NavPermissions,
  extraRule?: (route: R) => boolean
): R[] {
  return routes.filter(
    (route) =>
      permissions.has(gateOfRoute(route)) && (extraRule?.(route) ?? true)
  );
}

export function visibleGroups<G extends { routes: readonly NavRoute[] }>(
  groups: readonly G[],
  permissions: NavPermissions,
  extraRule?: (route: G["routes"][number]) => boolean
): (Omit<G, "routes"> & { routes: G["routes"][number][] })[] {
  return groups
    .map((group) => ({
      ...group,
      routes: visibleRoutes(group.routes, permissions, extraRule)
    }))
    .filter((group) => group.routes.length > 0);
}
