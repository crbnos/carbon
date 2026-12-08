// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { withOwnEdits } from "./useOwnEdits";

const typed = { leadTime: 14, unitPrice: 0 };

it("keeps a row typed before the page's rows have it", () => {
  // A reload that began before the row was inserted.
  expect(withOwnEdits({}, { 1: typed })).toEqual({
    rows: { 1: typed },
    pending: { 1: typed }
  });
  // One that began before its second cell was saved.
  const older = { leadTime: 14, unitPrice: 4.5, updatedAt: null };
  const edit = { leadTime: 14, unitPrice: 9 };
  expect(withOwnEdits({ 1: older }, { 1: edit }).rows).toEqual({ 1: edit });
});

it("takes the page's row once it has what was typed", () => {
  const loaded = { 1: { ...typed, taxAmount: 2 }, 5: { leadTime: 3 } };
  expect(withOwnEdits(loaded, { 1: typed })).toEqual({
    rows: loaded,
    pending: {}
  });
});
