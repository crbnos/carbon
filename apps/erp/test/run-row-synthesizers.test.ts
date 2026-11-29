// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, test } from "vitest";
import {
  runRowSynthesizers,
  synthesizeRentalAccruals
} from "~/modules/accounting/accounting.service";

// What the other runs synthesize, and that it happens before the proposal
// claims the due rows: test/database/ee/project-revenue.
test("a Lease run synthesizes only the rental accruals", () => {
  expect(runRowSynthesizers("Lease")).toEqual([synthesizeRentalAccruals]);
});
