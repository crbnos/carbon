// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { testContext } from "@tests/helpers/test-context";
import { expect, it } from "vitest";
import { clearDemandProjections } from "~/modules/production/production.service";

it("clearing demand forecasts answers a company without them with an entitlement error", async () => {
  const result = await clearDemandProjections(
    testContext(),
    { itemId: "item-1", locationId: "location-1" },
    [{ id: "period-1", startDate: "2026-11-22" }]
  );

  expect(result).toMatchObject({ category: "entitlement" });
});
