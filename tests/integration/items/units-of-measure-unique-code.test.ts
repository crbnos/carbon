// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";

test("refuses a unit of measure code the company has in another case", async ({
  transaction: { db }
}) => {
  const companyId = testId();
  const insertUnit = (code: string, name: string) =>
    db
      .insertInto("unitOfMeasure")
      .values({ code, name, companyId, createdBy: "system" })
      .execute();

  await db
    .insertInto("company")
    .values({
      id: companyId,
      name: companyId,
      countryCode: "NO",
      baseCurrencyCode: "NOK",
      timezone: "UTC"
    })
    .execute();
  await insertUnit("kg", "Kilogram");

  await expect(insertUnit("KG", "Kilo")).rejects.toMatchObject({
    code: "23505"
  });
});
