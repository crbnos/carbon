// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  accountMappingRows,
  fakeDatabase
} from "../../../../core/fake-database-test-fixture";
import type { RilletProductWrite } from "../../models";
import { RilletItemSyncer } from "../item";

/**
 * The merchandise path resolves the product price scale from the company's own
 * base currency row (company.baseCurrencyCode -> currency.decimalPlaces), the
 * same authoritative source the bill syncer threads through. A hardcoded
 * 2-decimal serialization gives a JPY price cents it cannot have and truncates
 * a 3-decimal BHD price.
 */
function makeMerchandiseSyncer(
  baseCurrencyCode: string,
  decimalPlaces: number
) {
  const db = fakeDatabase({
    company: [{ id: "company-1", baseCurrencyCode, companyGroupId: "group-1" }],
    currency: [
      { code: baseCurrencyCode, companyGroupId: "group-1", decimalPlaces }
    ],
    accountDefault: [{ companyId: "company-1", salesAccount: "acct-sales" }],
    externalIntegrationMapping: accountMappingRows(
      { "acct-sales": "4000" },
      "rillet"
    )
  });
  return new RilletItemSyncer({
    database: db.database,
    companyId: "company-1",
    provider: { id: "rillet" } as never,
    config: { enabled: true, direction: "push-to-accounting", owner: "carbon" },
    entityType: "item"
  });
}

const merchandiseItem = {
  id: "item-1",
  code: "PART-1",
  name: "Part 1",
  description: "Part 1",
  companyId: "company-1",
  type: "Part" as const,
  unitOfMeasureCode: "EA",
  unitCost: 0,
  unitSalePrice: 1000,
  isPurchased: true,
  isSold: true,
  isTrackedAsInventory: false,
  updatedAt: "2026-09-09T00:00:00.000Z"
};

describe("Rillet merchandise product price precision", () => {
  it("serializes a 0-decimal base currency (JPY) at its own scale", async () => {
    const syncer = makeMerchandiseSyncer("JPY", 0);
    const payload = await (
      syncer as unknown as {
        mapToRemote(item: unknown): Promise<RilletProductWrite>;
      }
    ).mapToRemote(merchandiseItem);

    expect(payload.price.amount).toEqual({ amount: "1000", currency: "JPY" });
  });
});
