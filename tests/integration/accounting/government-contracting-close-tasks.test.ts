// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The period close's Government Contracting tasks, burden and earned value,
// are commercial: the community edition refuses them with entitlement and
// writes nothing.

import { newJournals, stampCutover } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  closePeriodEarnedValue,
  computePeriodBurden
} from "~/modules/accounting/accounting.server";

const GOVERNMENT_CONTRACTING = {
  category: "entitlement",
  message: "GOVERNMENT_CONTRACTING requires an upgraded plan"
} as const;

describe("in the community edition", () => {
  test("computing burden for a period is refused and posts nothing", async ({
    as,
    company
  }) => {
    const periodId = await stampCutover(company);
    let result: Awaited<ReturnType<typeof computePeriodBurden>> | undefined;

    const journals = await newJournals(company, async () => {
      result = await computePeriodBurden(as.system(), { periodId });
    });

    expect(result).toBeRefused(GOVERNMENT_CONTRACTING);
    expect(journals).toEqual([]);
  });

  test("closing earned value for a period is refused and writes no snapshot", async ({
    as,
    company
  }) => {
    const periodId = await stampCutover(company);

    const result = await closePeriodEarnedValue(as.system(), { periodId });

    expect(result).toBeRefused(GOVERNMENT_CONTRACTING);
    expect(
      await company.db
        .selectFrom("earnedValuePeriod")
        .select("id")
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([]);
  });
});
