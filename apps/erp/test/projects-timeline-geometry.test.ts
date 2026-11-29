// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { dayIndex } from "~/modules/projects/ui/Elements/timeline-geometry";

it("counts the whole days between two dates", () => {
  expect(dayIndex("2026-10-08", "2026-10-01")).toBe(7);
});
