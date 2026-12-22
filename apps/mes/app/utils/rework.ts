// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import type { PageGate } from "@carbon/database/access";
import { Permissions } from "@carbon/database/access";
import { correctionIdOfTarget } from "#/services/models";

/** The gate of a rework to `target`: the rework or correction it posts, then the job's requirements. */
export function reworkGate(target: string): PageGate {
  return Permissions.all(
    postingGate(
      correctionIdOfTarget(target) !== null
        ? "trigger-correction"
        : "trigger-rework"
    ),
    postingGate("recalculate")
  );
}
