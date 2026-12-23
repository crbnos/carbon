// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** A unit a lot can no longer sample: used up, rejected or scrapped. */
export function isUnsampleableEntityStatus(status: string | null | undefined) {
  return (
    status === "Consumed" || status === "Rejected" || status === "Scrapped"
  );
}
