// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** Select options whose labels are their values. */
export const options = (values: readonly string[]) =>
  values.map((value) => ({ value, label: value }));

/** A row value as text: "" for none. */
export const text = (value: unknown) =>
  value === null || value === undefined ? "" : String(value);
