// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An Onshape sync makes a part for a BOM row no part matches, as the system,
// so it needs Create on Parts as well as Edit on the method's item.
import type { Company } from "@tests/helpers/company";
import { needsAccess } from "@tests/helpers/page-claims";
import { expect, test } from "@tests/helpers/test";
import * as items from "~/modules/items/items.server";

const methodOf = async (company: Company) =>
  (
    await company.db
      .selectFrom("makeMethod")
      .select("id")
      .where("itemId", "=", company.assemblyId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).id;

const partsNamed = (company: Company, readableId: string) =>
  company.db
    .selectFrom("item")
    .select("id")
    .where("readableId", "=", readableId)
    .where("companyId", "=", company.companyId)
    .execute();

const syncNewPart = async (
  company: Company,
  ctx: Parameters<typeof items.syncOnshapeMethod>[0]
) =>
  items.syncOnshapeMethod(ctx, {
    makeMethodId: await methodOf(company),
    documentId: "doc",
    versionId: "ver",
    elementId: "el",
    rows: [
      {
        index: "1",
        readableId: `${company.prefix}-NEW`,
        name: "New bracket",
        quantity: 2,
        replenishmentSystem: "Buy",
        defaultMethodType: "Pull from Inventory",
        data: {}
      }
    ]
  });

test("refuses a row that would make a part to a caller who can only edit Parts, naming Create, and makes none", async ({
  as,
  company
}) => {
  const result = await syncNewPart(
    company,
    as.employee({ "parts.parts": ["view", "update"] })
  );

  expect(result).toBeRefused({
    category: "forbidden",
    reason: needsAccess("parts.parts", "Create")
  });
  expect(await partsNamed(company, `${company.prefix}-NEW`)).toEqual([]);
});

test("makes the part for a caller with Create on Parts", async ({
  as,
  company
}) => {
  const result = await syncNewPart(
    company,
    as.employee({ "parts.parts": ["view", "create", "update"] })
  );

  expect(result).toBeOk();
  expect(await partsNamed(company, `${company.prefix}-NEW`)).toHaveLength(1);
});
