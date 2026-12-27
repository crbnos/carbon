// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ShortcutDefinition, ShortcutInput } from "@carbon/react";
import { SHORTCUTS } from "@carbon/react";

/**
 * Single source of truth for every ERP key combo (shared combos come from
 * `SHORTCUTS` in @carbon/react; MES has its own file). Components import
 * named constants — never write a combo string literal at a call site.
 */
export { SHORTCUTS };

/** Global search / go-to palette. */
export const searchShortcut: ShortcutDefinition = {
  key: "K",
  modifiers: ["mod"]
};

/**
 * Detail-page section tabs (⌘⇧<letter>), bound by DetailsTopbar/DetailSidebar
 * link definitions. Planning is N — P was silently double-bound to Purchasing
 * for years (the legacy record-based hook dropped duplicates).
 */
export const DETAIL_TAB_SHORTCUTS = {
  details: "mod+shift+d",
  /** Inventory item pages. */
  activity: "mod+shift+a",
  accounting: "mod+shift+a",
  purchasing: "mod+shift+p",
  planning: "mod+shift+n",
  inventory: "mod+shift+i",
  quality: "mod+shift+q",
  /** Item pages use X — S belongs to Shipping on the supplier/customer sidebars. */
  sales: "mod+shift+x",
  contacts: "mod+shift+c",
  locations: "mod+shift+l",
  payment: "mod+shift+p",
  tax: "mod+shift+t",
  shipping: "mod+shift+s",
  processes: "mod+shift+r"
} as const satisfies Record<string, ShortcutInput>;

/**
 * Project page tabs. Details keeps the shared detail-page combo; the others
 * take the first free letter of their name.
 */
export const PROJECT_TAB_SHORTCUTS = {
  elements: "mod+shift+e",
  milestones: "mod+shift+m",
  baselines: "mod+shift+b",
  changeRequests: "mod+shift+r",
  costs: "mod+shift+c",
  time: "mod+shift+h",
  billing: "mod+shift+i",
  stock: "mod+shift+k",
  pegging: "mod+shift+p",
  settings: "mod+shift+s",
  details: DETAIL_TAB_SHORTCUTS.details
} as const satisfies Record<string, ShortcutInput>;

/**
 * Project Elements page and element page. Single letters, so they are bound
 * only while one of those pages is mounted and never while typing in a
 * field (the keyboard shortcuts spec rules out global single letters).
 * New element is the list page's New key (`n`): bare `c` starts the global
 * c-then-letter Create sequence, and the Create menu has no page context.
 */
export const PROJECT_SHORTCUTS = {
  create: SHORTCUTS.newRecord,
  logTime: "t",
  issueMaterial: "i"
} as const satisfies Record<string, ShortcutInput>;

/** Document-line explorer actions (Quote, SO, PO, invoices, procedures…). */
export const EXPLORER_SHORTCUTS = {
  addLine: "mod+shift+l",
  addAttribute: "mod+shift+a",
  addParameter: "mod+shift+p"
} as const satisfies Record<string, ShortcutInput>;

/**
 * Onboarding flow. Enter is the continue key — onboarding screens are
 * one-obvious-action (choice screens / simple steps), so the Next button
 * carries this via its `shortcut` prop and shows the ↵ badge.
 */
export const ONBOARDING_SHORTCUTS = {
  continue: "enter"
} as const satisfies Record<string, ShortcutInput>;

/**
 * Unattributed Time review drawer. The table behind it pages on the arrows,
 * so the queue moves on j/k; 1–6 assign the matching suggestion card.
 */
export const MACHINE_TIME_REVIEW_SHORTCUTS = {
  previous: "k",
  next: "j",
  // One key per card: matches MACHINE_TIME_SUGGESTION_LIMIT
  // (ui/MachineTime/machine-time-suggestions.ee.ts).
  choose: ["1", "2", "3", "4", "5", "6"]
} as const satisfies Record<string, ShortcutInput | readonly ShortcutInput[]>;

/**
 * g-then-letter module go-to, keyed by the stable module `key` from
 * useModules() — never by position, since module order and visibility are
 * per-user. `shopFloor` is an external MES link and deliberately absent.
 */
export const MODULE_GO_TO_PREFIX = "g";

export const MODULE_GO_TO: Record<string, string> = {
  accounting: "a",
  documents: "d",
  inventory: "i",
  invoicing: "v",
  parts: "t",
  people: "o",
  production: "r",
  purchasing: "p",
  quality: "q",
  resources: "u",
  sales: "s",
  settings: "e",
  users: "y",
  workflows: "w"
};

/**
 * c-then-letter create, from anywhere — the Create menu's items, keyed by a
 * stable id (the menu is filtered by permission, so never by position). `c`
 * rather than `n`: bare `n` is already the list page's New button.
 */
export const CREATE_PREFIX = "c";

export const CREATE_SHORTCUTS = {
  batch: "b",
  customer: "c",
  employee: "e",
  issue: "i",
  job: "j",
  maintenance: "m",
  part: "p",
  pickingList: "l",
  purchaseOrder: "u",
  quote: "q",
  rfq: "r",
  salesOrder: "o",
  serviceJob: "v",
  stockTransfer: "x",
  supplier: "s",
  warehouseTransfer: "w"
} as const;

/** Leaves the rail's Customize mode without saving. */
export const navigationEditCancelShortcut: ShortcutInput = "escape";

/** The method editor workspace. */
export const METHOD_EDITOR_SHORTCUTS = {
  /** Collapse or restore the operations list. */
  toggleList: "bracketleft" as ShortcutInput,
  /** Collapse or restore the editor. */
  toggleEditor: "bracketright" as ShortcutInput,
  undo: "mod+z" as ShortcutInput,
  redo: "mod+shift+z" as ShortcutInput,
  review: "mod+enter" as ShortcutInput
} as const;
