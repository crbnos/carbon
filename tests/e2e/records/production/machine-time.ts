// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { RecordContext } from "@carbon/testing/helpers";

/** Machine time no operation took, waiting for a supervisor to review. */
export function machineTime({ app, ui }: RecordContext) {
  return {
    assert: {
      /** The review list is open and holds nothing to review. */
      async hasNothingToReview() {
        await app.goto("/x/production/machine-time");
        await ui.sees("Unattributed Time");
        await ui.lacks("Review");
      }
    }
  };
}
