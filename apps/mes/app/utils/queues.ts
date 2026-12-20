// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { combineGates } from "@carbon/api/postings";
import {
  type ExpandedClaims,
  holdsGate,
  type PageGate,
  type PageId,
  pageById
} from "@carbon/database/access";
import { path } from "#/utils/path";

/** A queue's gate: its MES page at View, plus the pages its screen also reads. */
function screenGate(page: PageId): PageGate {
  const needs = pageById(page)?.alsoNeeds ?? [];
  return Object.fromEntries(
    [page, ...needs].map((id) => [id, "View"])
  ) as PageGate;
}

/**
 * The MES task queues, in rail order: each one's address and gate. The queue's
 * loader and the menu use the same gate, so the menu never offers a queue its
 * loader refuses.
 */
export const QUEUES = {
  operations: { to: path.to.operations, gate: screenGate("mes.schedule") },
  assigned: { to: path.to.assigned, gate: screenGate("mes.assigned") },
  active: { to: path.to.active, gate: screenGate("mes.active") },
  recent: { to: path.to.recent, gate: screenGate("mes.recent") },
  jobs: { to: path.to.jobs, gate: screenGate("mes.jobs") },
  maintenance: { to: path.to.maintenance, gate: screenGate("mes.maintenance") },
  picking: { to: path.to.picking, gate: screenGate("mes.picking") },
  service: { to: path.to.service, gate: screenGate("mes.service") },
  inspections: { to: path.to.inspections, gate: screenGate("mes.inspections") },
  lineFeed: { to: path.to.lineFeed, gate: screenGate("mes.lineFeed") },
  materialRequests: {
    to: path.to.materialRequests,
    gate: screenGate("mes.materialRequests")
  }
} as const satisfies Record<string, { to: string; gate: PageGate }>;

export type QueueKey = keyof typeof QUEUES;

/** A write from a queue's screens: the queue's own gate, with the postings' gates the write runs. */
export function queueWriteGate(key: QueueKey, ...gates: PageGate[]): PageGate {
  return combineGates(QUEUES[key].gate, ...gates);
}

/** Every queue key, in rail order. */
export const QUEUE_KEYS = Object.keys(QUEUES) as QueueKey[];

/** The queues the claims may open in the company, in rail order. */
export function allowedQueues(
  permissions: ExpandedClaims | null | undefined,
  companyId: string
): QueueKey[] {
  return QUEUE_KEYS.filter((key) =>
    holdsGate(permissions, QUEUES[key].gate, companyId)
  );
}

/**
 * The `key` queue when the claims may open it, else the MES root, which sends
 * the person on to their first allowed queue. For a redirect back to a queue
 * from a screen that is open to everyone.
 */
export function queueOrHome(
  key: QueueKey,
  permissions: ExpandedClaims | null | undefined,
  companyId: string
): string {
  return holdsGate(permissions, QUEUES[key].gate, companyId)
    ? QUEUES[key].to
    : path.to.authenticatedRoot;
}

/** `path.to.operations` carries a `?saved=1` query; activity matches on paths. */
export const queuePath = (to: string) => to.split("?")[0];
