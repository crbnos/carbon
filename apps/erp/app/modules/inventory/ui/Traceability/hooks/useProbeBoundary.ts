// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import { type MutableRefObject, useEffect } from "react";
import { TRACE_API } from "~/modules/inventory/ui/Traceability/constants";
import type { LineagePayload } from "~/modules/inventory/ui/Traceability/utils";

const logger = getLogger("erp", "inventory", "traceability", "probe-boundary");

type Boundary = { incoming: Set<string>; outgoing: Set<string> };

type Args = {
  payload: LineagePayload;
  boundaryByNode: Boundary;
  /** Member entity id → cluster id. */
  memberToCluster: Record<string, string>;
  markExpandable: (id: string) => void;
  markExhausted: (id: string) => void;
  probeCacheRef: MutableRefObject<Map<string, LineagePayload>>;
  probedRef: MutableRefObject<Set<string>>;
};

export function useProbeBoundary({
  payload,
  boundaryByNode,
  memberToCluster,
  markExpandable,
  markExhausted,
  probeCacheRef,
  probedRef
}: Args) {
  useEffect(() => {
    let cancelled = false;
    const candidates = payload.entities.filter((e) => {
      if (probedRef.current.has(e.id)) return false;
      // A clustered member's edges belong to its group node, so it always looks
      // like a boundary. Probing it would fire one request per member and mark
      // an id that has no node to render the indicator on.
      if (memberToCluster[e.id]) return false;
      const hasIn = boundaryByNode.incoming.has(e.id);
      const hasOut = boundaryByNode.outgoing.has(e.id);
      return !hasIn || !hasOut;
    });
    if (candidates.length === 0) return;

    const knownEntityIds = new Set(payload.entities.map((e) => e.id));
    const knownActivityIds = new Set(payload.activities.map((a) => a.id));

    for (const ent of candidates) {
      probedRef.current.add(ent.id);
      const params = new URLSearchParams({
        trackedEntityId: ent.id,
        direction: "both",
        depth: "1"
      });
      fetch(`${TRACE_API.expand}?${params.toString()}`)
        .then((r) => r.json() as Promise<LineagePayload>)
        .then((res) => {
          if (cancelled) return;
          const hasNew =
            res.entities.some((e) => !knownEntityIds.has(e.id)) ||
            res.activities.some((a) => !knownActivityIds.has(a.id));
          if (hasNew) {
            probeCacheRef.current.set(ent.id, res);
            markExpandable(ent.id);
          } else {
            markExhausted(ent.id);
          }
        })
        .catch((error) => {
          // A failed probe leaves the expand indicator off.
          logger.warning("Failed to probe a tracked entity boundary", {
            trackedEntityId: ent.id,
            error
          });
        });
    }

    return () => {
      cancelled = true;
    };
  }, [
    payload,
    boundaryByNode,
    memberToCluster,
    markExpandable,
    markExhausted,
    probeCacheRef,
    probedRef
  ]);
}
