// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type ExpandedClaims,
  holdsGate,
  type PageGate
} from "@carbon/database/access";
import { path } from "#/utils/path";

/**
 * The MES task queues, in rail order: each one's address and gate (its MES
 * page at View, plus what its list reads). The queue's loader and the menu use
 * the same gate, so the menu never offers a queue its loader refuses.
 */
export const QUEUES = {
  operations: { to: path.to.operations, gate: { "mes.schedule": "View" } },
  assigned: { to: path.to.assigned, gate: { "mes.assigned": "View" } },
  active: { to: path.to.active, gate: { "mes.active": "View" } },
  recent: { to: path.to.recent, gate: { "mes.recent": "View" } },
  jobs: { to: path.to.jobs, gate: { "mes.jobs": "View" } },
  maintenance: {
    to: path.to.maintenance,
    gate: { "mes.maintenance": "View" }
  },
  picking: { to: path.to.picking, gate: { "mes.picking": "View" } },
  service: { to: path.to.service, gate: { "mes.service": "View" } },
  inspections: {
    to: path.to.inspections,
    gate: { "mes.inspections": "View" }
  },
  lineFeed: {
    to: path.to.lineFeed,
    gate: { "mes.lineFeed": "View", "inventory.pickingLists": "View" }
  },
  materialRequests: {
    to: path.to.materialRequests,
    gate: { "mes.materialRequests": "View", "inventory.pickingLists": "View" }
  }
} as const satisfies Record<string, { to: string; gate: PageGate }>;

export type QueueKey = keyof typeof QUEUES;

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

/** `path.to.operations` carries a `?saved=1` query; activity matches on paths. */
export const queuePath = (to: string) => to.split("?")[0];
