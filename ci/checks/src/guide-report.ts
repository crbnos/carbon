// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { FileLoad } from "./sources/guides";

export type GuideReport = {
  /** Source files measured. */
  files: number;
  /** Bytes of guides and rules loaded for one file: the heaviest and the typical. */
  max: { bytes: number; file: string };
  /** What loads for that heaviest file, largest first. */
  heaviest: { file: string; bytes: number }[];
  p90: number;
  median: number;
  /** What each rule or guide costs: its bytes times the files it loads for, largest first. */
  costliest: { file: string; bytes: number; loadsFor: number }[];
};

/**
 * What an agent pays to open a source file, and which rule or guide costs the
 * most across the repo. A rule's cost is its size times the number of files it
 * loads for: a 10 KB rule on 9,000 files outweighs a 12 KB rule on 40.
 */
export function guideReport(loads: FileLoad[], top = 10): GuideReport {
  const totals = loads
    .map(({ file, sources }) => ({
      file,
      bytes: sources.reduce((sum, source) => sum + source.bytes, 0)
    }))
    .sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));
  const at = (share: number) =>
    totals[Math.min(totals.length - 1, Math.floor(totals.length * share))]
      ?.bytes ?? 0;

  const cost = new Map<string, { bytes: number; loadsFor: number }>();
  for (const { sources } of loads) {
    for (const { file, bytes } of sources) {
      const seen = cost.get(file);
      if (seen) seen.loadsFor += 1;
      else cost.set(file, { bytes, loadsFor: 1 });
    }
  }

  const max = totals[0] ?? { bytes: 0, file: "" };
  const heaviest = [
    ...(loads.find(({ file }) => file === max.file)?.sources ?? [])
  ].sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));

  return {
    files: totals.length,
    max,
    heaviest,
    p90: at(0.1),
    median: at(0.5),
    costliest: [...cost.entries()]
      .map(([file, value]) => ({ file, ...value }))
      .sort(
        (a, b) =>
          b.bytes * b.loadsFor - a.bytes * a.loadsFor ||
          a.file.localeCompare(b.file)
      )
      .slice(0, top)
  };
}
