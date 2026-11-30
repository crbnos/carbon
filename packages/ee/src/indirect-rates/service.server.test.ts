// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { EntitlementError } from "../entitlements.server";
import {
  deleteContractRateCeiling,
  deleteIndirectPool,
  deleteIndirectPoolAccount,
  indirectRateRows,
  setIndirectRate,
  updateBurdenSettings,
  upsertContractRateCeiling,
  upsertIndirectPool,
  upsertIndirectPoolAccount
} from "./service.server";

// This file runs in the Community edition, where no company has the feature.
// The client cannot answer, so a change that reaches it fails the test.
describe("without Government Contracting", () => {
  const unused = {} as never;
  const input = { id: "1", companyId: "c1", userId: "u1" } as never;

  it.each([
    ["upsertIndirectPool", upsertIndirectPool],
    ["deleteIndirectPool", deleteIndirectPool],
    ["upsertIndirectPoolAccount", upsertIndirectPoolAccount],
    ["deleteIndirectPoolAccount", deleteIndirectPoolAccount],
    ["setIndirectRate", setIndirectRate],
    ["upsertContractRateCeiling", upsertContractRateCeiling],
    ["deleteContractRateCeiling", deleteContractRateCeiling],
    ["updateBurdenSettings", updateBurdenSettings]
  ])("%s is refused", async (_name, change) => {
    await expect(change(unused, input)).rejects.toBeInstanceOf(
      EntitlementError
    );
  });
});

describe("indirectRateRows", () => {
  it("writes one row per period from the first to the twelfth, period rate and YTD rate the same", () => {
    const rows = indirectRateRows({
      companyId: "company-1",
      userId: "user-1",
      indirectPoolId: "pool-1",
      fiscalYear: 2026,
      fromPeriod: 10,
      rateType: "Provisional",
      rate: 0.28
    });

    const row = {
      companyId: "company-1",
      indirectPoolId: "pool-1",
      fiscalYear: 2026,
      rateType: "Provisional",
      periodRate: 0.28,
      ytdRate: 0.28,
      createdBy: "user-1",
      updatedBy: "user-1",
      updatedAt: expect.any(String)
    };
    expect(rows).toEqual([
      { ...row, periodNumber: 10 },
      { ...row, periodNumber: 11 },
      { ...row, periodNumber: 12 }
    ]);
  });
});
