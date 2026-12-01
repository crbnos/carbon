// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** A migration's time: the 14 digits its file name starts with. */
const timeOf = (file: string) => /^\d{14}(?=_)/.exec(file)?.[0];

export interface OutOfOrder {
  file: string;
  /** The migration it must come after, or whose time it repeats. */
  after: string;
  reason: "older" | "same time";
}

/**
 * The migrations a branch adds that do not come after every migration of its
 * base. A deploy applies such a file after newer ones it was never tested
 * behind, while a new database applies it before them, so the two can differ.
 */
export function findOutOfOrder(base: string[], branch: string[]): OutOfOrder[] {
  const known = new Set(base);
  const added = branch.filter((file) => timeOf(file) && !known.has(file));
  const newest = base.filter(timeOf).toSorted().at(-1);
  const found: OutOfOrder[] = [];
  for (const file of added.toSorted()) {
    const time = timeOf(file)!;
    const twin = [...base, ...branch].find(
      (other) => other !== file && timeOf(other) === time
    );
    if (twin) found.push({ file, after: twin, reason: "same time" });
    else if (newest && time < timeOf(newest)!) {
      found.push({ file, after: newest, reason: "older" });
    }
  }
  return found;
}
