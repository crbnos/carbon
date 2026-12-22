// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  isPrivateRead,
  MODULES,
  moduleOf,
  PAGES,
  type Page,
  type PageId
} from "@carbon/database/access";

/** A page as the access grid and the refusal toast name it: "Inventory › Picking Lists". */
export function pageLabel(pageId: string): string {
  const module = MODULES.find((m) => m.id === moduleOf(pageId));
  const page = PAGES.find((p) => p.id === pageId);
  return `${module?.label ?? moduleOf(pageId)} › ${page?.label ?? pageId}`;
}

/**
 * The access grid's note under a page row: only what RLS admits on the page's
 * tables, never backups, reports or system reads.
 */
export type PageReadNote = "thisPage" | "thisPageAndOwner" | "anyModulePage";

/** Pages whose RLS also admits each person's own rows (`owner(...)` in authz/manifest.ts). */
const OWNER_READ_PAGES: readonly PageId[] = ["people.timecards"];

/** Which note a page row gets, or null for none. Derived from the registry's read flags. */
export function pageReadNote(page: Page): PageReadNote | null {
  // `exactReads` narrows service reads only; RLS still admits any page of the module.
  if (page.exactReads) return "anyModulePage";
  if (page.tables.length === 0 || !page.tables.every(isPrivateRead))
    return null;
  return (OWNER_READ_PAGES as readonly string[]).includes(page.id)
    ? "thisPageAndOwner"
    : "thisPage";
}
