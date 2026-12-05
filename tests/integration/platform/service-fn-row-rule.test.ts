// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A row rule's permission is the page of the row's type, so the gate reads the
// row first, as the system. It may read only the caller's company's rows.
import { rowRule } from "@carbon/api/permissions";
import { defineServiceFn, refusalOf } from "@carbon/api/service-fn.server";
import type { KyselyDatabase } from "@carbon/database/client";
import {
  errorIn,
  expectOk,
  expectRefusal,
  valueIn
} from "@carbon/testing/result";
import { type TwoCompanies } from "@tests/helpers/callers";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import type { Insertable } from "kysely";
import { z } from "zod";

type ItemType = NonNullable<Insertable<KyselyDatabase["item"]>["type"]>;

const setCost = defineServiceFn({
  input: z.object({ itemId: z.string() }),
  permission: rowRule("item", "Edit", { id: "itemId" }),
  async run() {
    return "ran";
  }
});

const deleteSupplierParts = defineServiceFn({
  input: z.object({ ids: z.array(z.string()) }),
  permission: rowRule("item", "View", {
    id: "ids",
    from: "supplierPart",
    path: [["itemId", "item"]]
  }),
  async run() {
    return "ran";
  }
});

/** Edits tools, sees parts, and holds nothing on the other item pages. */
const toolEditor = (t: TwoCompanies) =>
  t.as.employee({
    "parts.tools": ["view", "create", "update"],
    "parts.parts": ["view"]
  });

async function item(company: Company, type: ItemType): Promise<string> {
  const id = `${company.prefix}-a-${type.toLowerCase()}`;
  await seed(company, (trx) =>
    trx
      .insertInto("item")
      .values({
        id,
        readableId: id,
        name: type,
        type,
        itemTrackingType: "Inventory",
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

/** `f`'s supplier part of `itemId`, which the database lets name any item. */
async function supplierPart(company: Company, itemId: string): Promise<string> {
  const id = `${company.prefix}-sp-${itemId}`;
  await seed(company, (trx) =>
    trx
      .insertInto("supplierPart")
      .values({
        id,
        itemId,
        supplierId: company.supplierId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

const FORBIDDEN = {
  category: "forbidden",
  message: "You do not have permission to do this"
};

test("a row is checked against the page of its type", async ({
  companies,
  company
}) => {
  const ctx = toolEditor(companies);
  expect(
    expectOk(await setCost(ctx, { itemId: await item(company, "Tool") }))
  ).toEqual("ran");
  expect(
    errorIn(await setCost(ctx, { itemId: await item(company, "Part") }))
  ).toMatchObject(FORBIDDEN);
  // No page owns a fixture, so nothing the caller holds reaches it.
  expect(
    errorIn(await setCost(ctx, { itemId: await item(company, "Fixture") }))
  ).toMatchObject(FORBIDDEN);
});

test("another company's row and a row that does not exist are both not found", async ({
  companies,
  otherCompany
}) => {
  const theirs = await item(otherCompany, "Tool");
  for (const itemId of [theirs, "missing"]) {
    const settled = await setCost(toolEditor(companies), { itemId });
    const data = valueIn(settled);
    const error = errorIn(settled);
    expect(data).toBeNull();
    expect(error).toMatchObject({
      category: "notFound",
      status: 404,
      message: `item ${itemId} was not found`
    });
  }
});

test("a list is refused whole when one row is another company's", async ({
  companies,
  company,
  otherCompany
}) => {
  const ours = await supplierPart(company, await item(company, "Tool"));
  const theirs = await supplierPart(
    otherCompany,
    await item(otherCompany, "Tool")
  );
  const call = (ids: string[]) =>
    deleteSupplierParts(toolEditor(companies), { ids });

  expect((await call([ours])).unwrap()).toBe("ran");
  const settled = await call([ours, theirs]);
  const data = valueIn(settled);
  const error = errorIn(settled);
  expect(data).toBeNull();
  expect(error?.category).toBe("notFound");
});

test("a list needs the page of every row's type", async ({
  companies,
  company
}) => {
  const tool = await supplierPart(company, await item(company, "Tool"));
  const part = await supplierPart(company, await item(company, "Part"));
  const material = await supplierPart(company, await item(company, "Material"));
  const call = (ids: string[]) =>
    deleteSupplierParts(toolEditor(companies), { ids });

  expect((await call([tool, part])).unwrap()).toBe("ran");
  expect(expectRefusal(await call([tool, material]))).toMatchObject(FORBIDDEN);
});

test("a row of ours that names another company's item is not found", async ({
  companies,
  company,
  otherCompany
}) => {
  const crossed = await supplierPart(company, await item(otherCompany, "Tool"));
  const settled = await deleteSupplierParts(toolEditor(companies), {
    ids: [crossed]
  });
  const data = valueIn(settled);
  const error = errorIn(settled);
  expect(data).toBeNull();
  expect(error?.category).toBe("notFound");
});

test("a body checks a rule only it can name", async ({
  companies,
  company
}) => {
  const itemId = await item(company, "Part");
  const check = (level: "View" | "Edit") =>
    refusalOf(toolEditor(companies), rowRule("item", level, { id: "itemId" }), {
      itemId
    });
  expect(await check("View")).toBeNull();
  expect((await check("Edit"))?.category).toBe("forbidden");
});
