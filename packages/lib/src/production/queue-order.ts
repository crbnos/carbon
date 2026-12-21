// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * The dispatch order of a work center's cards, shared by the ERP priorities
 * board, the MES schedule and Next up: priority, then `sortId` (a batch card's
 * smallest member id, else the operation id) so ties keep one stable order
 * whatever order the rows arrive in. No dependencies: it runs in the browser.
 */
export function compareQueueCards(
  a: { priority: number; sortId: string },
  b: { priority: number; sortId: string }
): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  return a.sortId < b.sortId ? -1 : a.sortId > b.sortId ? 1 : 0;
}

/**
 * A card's place in the queue: its most urgent member's priority, then its
 * smallest member id. Always pass a batch's members from the whole queue, so
 * a board filter that hides a member never moves the card.
 */
export function queueCardKey(
  members: readonly { id: string; priority: number }[]
): { priority: number; sortId: string } {
  let priority = Number.POSITIVE_INFINITY;
  let sortId = "";
  for (const member of members) {
    priority = Math.min(priority, member.priority);
    if (!sortId || member.id < sortId) sortId = member.id;
  }
  return { priority, sortId };
}
