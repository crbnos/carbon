// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

type SortableJob = { jobId: string; releasedDate: string | null };

// Numeric, so J999 sorts before J1000.
const { compare } = new Intl.Collator("en", { numeric: true });

const comparators = {
  jobIdAsc: (a, b) => compare(a.jobId, b.jobId),
  jobIdDesc: (a, b) => compare(b.jobId, a.jobId),
  // Unreleased jobs (listed through an active batch) go last.
  releasedDesc: (a, b) =>
    (b.releasedDate ? Date.parse(b.releasedDate) : 0) -
      (a.releasedDate ? Date.parse(a.releasedDate) : 0) ||
    compare(b.jobId, a.jobId)
} satisfies Record<string, (a: SortableJob, b: SortableJob) => number>;

export type JobSort = keyof typeof comparators;

export const defaultJobSort: JobSort = "jobIdAsc";

export function isJobSort(value: unknown): value is JobSort {
  return typeof value === "string" && Object.hasOwn(comparators, value);
}

export function sortJobs<T extends SortableJob>(
  jobs: readonly T[],
  sort: JobSort
): T[] {
  return jobs.toSorted(comparators[sort]);
}
