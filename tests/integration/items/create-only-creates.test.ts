// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A create operation creates. Its building block is an upsert that updates
// when the row has an `id`, so an `id` sent to the create must not reach it:
// it would rewrite an existing record through an operation gated on Create.

import { USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { createUnitOfMeasure } from "~/modules/items/items.server";

test("a create sent an existing record's id leaves that record alone", async ({
  company,
  as
}) => {
  const existing = `${company.prefix}-uom`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("unitOfMeasure")
      .values({
        id: existing,
        code: "OLD",
        name: "Old unit",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );

  const result = await createUnitOfMeasure(
    as.employee({ "parts.units": "all" }),
    { id: existing, code: "NEW", name: "New unit" }
  );

  expect(result).toBeOk();
  const units = await company.db
    .selectFrom("unitOfMeasure")
    .select(["id", "code"])
    .where("companyId", "=", company.companyId)
    .where("code", "in", ["OLD", "NEW"])
    .orderBy("code")
    .execute();
  expect(units.map((unit) => unit.code)).toEqual(["NEW", "OLD"]);
  expect(units.find((unit) => unit.code === "OLD")?.id).toBe(existing);
});
