// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The materials list is one row per material, and its other columns are the
// one item the `materials` view picks. Its search reads every size.

import type { TwoCompanies } from "@tests/helpers/callers";
import { USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as items from "~/modules/items/items.server";
import { getMaterials } from "~/modules/items/items.service";

const SHEET = "SHEET-14GA";
const SIZES = ["36 x 96", "48 x 96", "48 x 120"];

const sheet = {
  id: SHEET,
  name: "Galvanized sheet 14ga",
  replenishmentSystem: "Buy",
  defaultMethodType: "Pull from Inventory",
  itemTrackingType: "Inventory",
  unitOfMeasureCode: "EA"
} as const;

/** The sheet in its three sizes, under the ID given: generated IDs off. */
async function addSheet({ as, company }: Pick<TwoCompanies, "as" | "company">) {
  await company.db
    .updateTable("companySettings")
    .set({ materialGeneratedIds: false })
    .where("id", "=", company.companyId)
    .execute();
  (
    await items.createMaterial(as.system(), { ...sheet, sizes: [...SIZES] })
  ).unwrap();
}

describe("the materials list search", () => {
  test.for(SIZES)(
    "finds the material by its size %s, whichever size its row shows",
    async (size, { as, client, company }) => {
      await addSheet({ as, company });

      const { data, error } = await getMaterials(client, company.companyId, {
        search: size
      });

      expect(error).toBeNull();
      expect(data?.map((row) => row.readableId)).toEqual([SHEET]);
    }
  );

  // A size's readable ID ends "…96" and its name starts "Galvanized": no one
  // value holds "96|Galvanized", so no search word may match across the two.
  test("does not find the material by text that spans two of its values", async ({
    as,
    client,
    company
  }) => {
    await addSheet({ as, company });

    const { data, error } = await getMaterials(client, company.companyId, {
      search: "96|Galvanized"
    });

    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  // Each word must match somewhere in the material's search text, not in one
  // size: "36" is in 36 x 96 and "120" in 48 x 120. Matching every word in the
  // same size needs a search by item, which the list query cannot express.
  test("finds the material when each word of the search matches a different size", async ({
    as,
    client,
    company
  }) => {
    await addSheet({ as, company });

    const { data, error } = await getMaterials(client, company.companyId, {
      search: "36 x 120"
    });

    expect(error).toBeNull();
    expect(data?.map((row) => row.readableId)).toEqual([SHEET]);
  });

  test("finds the material by the supplier part number of a size its row does not show", async ({
    as,
    client,
    company,
    db
  }) => {
    await addSheet({ as, company });
    const row = await db
      .selectFrom("materials")
      .select("id")
      .where("readableId", "=", SHEET)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    const otherSize = await db
      .selectFrom("item")
      .select("id")
      .where("readableId", "=", SHEET)
      .where("companyId", "=", company.companyId)
      .where("id", "!=", row.id!)
      .executeTakeFirstOrThrow();
    await db
      .insertInto("supplierPart")
      .values({
        itemId: otherSize.id,
        supplierId: company.supplierId,
        supplierPartId: "GALV-3696",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();

    const { data, error } = await getMaterials(client, company.companyId, {
      search: "GALV-3696"
    });

    expect(error).toBeNull();
    expect(data?.map((row) => row.readableId)).toEqual([SHEET]);
  });
});
