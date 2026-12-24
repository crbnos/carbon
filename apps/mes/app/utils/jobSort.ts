// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

export const jobSorts = ["newest", "oldest", "due"] as const;
export type JobSort = (typeof jobSorts)[number];

export const JOB_SORT_PARAM = "sort";

/** The sort a URL parameter or cookie names, or null when it names none. */
export function parseJobSort(value: string | null | undefined): JobSort | null {
  return jobSorts.find((sort) => sort === value) ?? null;
}
