// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A new inventory count snapshots the location's on-hand into its lines. The
// header and the snapshot are written apart, so a snapshot that fails
// deletes the header: no empty Draft count is left behind.

import { type Company, seedBatch } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { stockPart } from "@tests/helpers/documents";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { createInventoryCount } from "~/modules/inventory/inventory.server";

const COUNTS = { inventory: "all" } as const;

/** Ten parts on hand at the location, and the count's number sequence. */
async function stockedLocation(company: Company) {
  await seedBatch(company, (trx) =>
    trx
      .insertInto("sequence")
      .values({
        table: "inventoryCount",
        name: "Inventory Count",
        prefix: "IC-",
        companyId: company.companyId
      })
      .execute()
  );
  await stockPart(company, 10);
}

const countsOf = (company: Company) =>
  company.db
    .selectFrom("inventoryCount")
    .select(["id", "status"])
    .where("companyId", "=", company.companyId)
    .execute();

test("a new count is a Draft with a line for each item's on-hand", async ({
  as,
  company
}) => {
  await stockedLocation(company);

  const result = await createInventoryCount(as.employee(COUNTS), {
    locationId: company.locationId
  });

  expect(result).toBeOk({ id: expect.any(String) });
  const { id } = result.unwrap();
  expect(await countsOf(company)).toEqual([{ id, status: "Draft" }]);
  const lines = await company.db
    .selectFrom("inventoryCountLine")
    .select(["itemId", "storageUnitId", "systemQuantity"])
    .where("inventoryCountId", "=", id)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(
    lines.map((line) => ({
      ...line,
      systemQuantity: Number(line.systemQuantity)
    }))
  ).toEqual([
    { itemId: company.partId, storageUnitId: null, systemQuantity: 10 }
  ]);
});

test("a count whose lines cannot be written is refused and leaves no count", async ({
  as,
  company
}) => {
  await stockedLocation(company);

  const result = await withRefusedWrites(
    company.db,
    "inventoryCountLine",
    sql`true`,
    () =>
      createInventoryCount(as.employee(COUNTS), {
        locationId: company.locationId
      })
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to generate count lines"
  });
  expect(await countsOf(company)).toEqual([]);
});
