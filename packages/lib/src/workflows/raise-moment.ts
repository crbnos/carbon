// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import type { MomentKey, MomentPayload } from "@carbon/workflows-core";
import { nanoid } from "nanoid";
import { trigger } from "../trigger";

const log = getLogger("lib", "workflows");

type MomentRaise<K extends MomentKey> = {
  outputs: MomentPayload<K>;
  companyId: string;
  /** `auth.uid()` of the actor; null for service-role / background writes. */
  actorId: string | null;
  /** A stable id for a raise its caller may repeat (a retried job), so the
   * repeat dedupes. Omitted, every call is a new moment. */
  momentId?: string;
};

/** The event a raise sends. One id serves as payload field, Inngest event id, and
 * the matcher's sourceEventId (`moment:<id>`), so a double send dedupes at both ends. */
export function momentEvent<K extends MomentKey>(
  key: K,
  { momentId = nanoid(), ...rest }: MomentRaise<K>
) {
  return { data: { momentId, moment: key, ...rest }, id: momentId };
}

/**
 * Announce a business moment a row change cannot express, after its write has
 * committed. Never throws into the caller — a lost moment beats a failed action.
 */
export async function raiseMoment<K extends MomentKey>(
  key: K,
  payload: MomentRaise<K>
): Promise<void> {
  const event = momentEvent(key, payload);
  try {
    await trigger("workflow-moment", event.data, { id: event.id });
  } catch (err) {
    log.error("Failed to raise workflow moment", {
      moment: key,
      momentId: event.id,
      error: err
    });
  }
}
