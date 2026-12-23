// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

type SortableJob = { dueDate: string | null; releasedDate: string | null };

const sorts = {
  due: { field: "dueDate", direction: 1 },
  oldest: { field: "releasedDate", direction: 1 },
  newest: { field: "releasedDate", direction: -1 }
} as const satisfies Record<
  string,
  { field: keyof SortableJob; direction: 1 | -1 }
>;

export type JobSort = keyof typeof sorts;

export const defaultJobSort: JobSort = "newest";

export function isJobSort(value: unknown): value is JobSort {
  return typeof value === "string" && Object.hasOwn(sorts, value);
}

/** Jobs without the sorted date go last in either direction; ties keep their order. */
export function sortJobs<T extends SortableJob>(
  jobs: readonly T[],
  sort: JobSort
): T[] {
  const { field, direction } = sorts[sort];
  return jobs.toSorted((a, b) => {
    const [x, y] = [a[field], b[field]];
    if (!x || !y) return Number(!x) - Number(!y);
    return direction * (Date.parse(x) - Date.parse(y));
  });
}
