// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A row rule's permission is the page of the row's type, so the gate reads the
// row first, as the system. It may read only the caller's company's rows.
import { rowRule } from "@carbon/api/permissions";
import { defineServiceFn, refusalOf } from "@carbon/api/service-fn.server";
import type { KyselyDatabase } from "@carbon/database/client";
import type { Insertable } from "kysely";
import { expect } from "vitest";
import { z } from "zod";
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { type TwoCompanies, twoCompanyTest } from "./two-companies";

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

async function item(f: Fixture, type: ItemType): Promise<string> {
  const id = `${f.prefix}-a-${type.toLowerCase()}`;
  await seed(f, (trx) =>
    trx
      .insertInto("item")
      .values({
        id,
        readableId: id,
        name: type,
        type,
        itemTrackingType: "Inventory",
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

/** `f`'s supplier part of `itemId`, which the database lets name any item. */
async function supplierPart(f: Fixture, itemId: string): Promise<string> {
  const id = `${f.prefix}-sp-${itemId}`;
  await seed(f, (trx) =>
    trx
      .insertInto("supplierPart")
      .values({
        id,
        itemId,
        supplierId: f.supplierId,
        companyId: f.companyId,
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

twoCompanyTest("a row is checked against the page of its type", async (t) => {
  const ctx = toolEditor(t);
  expect(await setCost(ctx, { itemId: await item(t.ours, "Tool") })).toEqual({
    data: "ran",
    error: null
  });
  expect(
    (await setCost(ctx, { itemId: await item(t.ours, "Part") })).error
  ).toMatchObject(FORBIDDEN);
  // No page owns a fixture, so nothing the caller holds reaches it.
  expect(
    (await setCost(ctx, { itemId: await item(t.ours, "Fixture") })).error
  ).toMatchObject(FORBIDDEN);
});

twoCompanyTest(
  "another company's row and a row that does not exist are both not found",
  async (t) => {
    const theirs = await item(t.theirs, "Tool");
    for (const itemId of [theirs, "missing"]) {
      const { data, error } = await setCost(toolEditor(t), { itemId });
      expect(data).toBeNull();
      expect(error).toMatchObject({
        category: "notFound",
        status: 404,
        message: `item ${itemId} was not found`
      });
    }
  }
);

twoCompanyTest(
  "a list is refused whole when one row is another company's",
  async (t) => {
    const ours = await supplierPart(t.ours, await item(t.ours, "Tool"));
    const theirs = await supplierPart(t.theirs, await item(t.theirs, "Tool"));
    const call = (ids: string[]) =>
      deleteSupplierParts(toolEditor(t), { ids });

    expect((await call([ours])).data).toBe("ran");
    const { data, error } = await call([ours, theirs]);
    expect(data).toBeNull();
    expect(error?.category).toBe("notFound");
  }
);

twoCompanyTest(
  "a list needs the page of every row's type",
  async (t) => {
    const tool = await supplierPart(t.ours, await item(t.ours, "Tool"));
    const part = await supplierPart(t.ours, await item(t.ours, "Part"));
    const material = await supplierPart(
      t.ours,
      await item(t.ours, "Material")
    );
    const call = (ids: string[]) =>
      deleteSupplierParts(toolEditor(t), { ids });

    expect((await call([tool, part])).data).toBe("ran");
    expect((await call([tool, material])).error).toMatchObject(FORBIDDEN);
  }
);

twoCompanyTest(
  "a row of ours that names another company's item is not found",
  async (t) => {
    const crossed = await supplierPart(t.ours, await item(t.theirs, "Tool"));
    const { data, error } = await deleteSupplierParts(toolEditor(t), {
      ids: [crossed]
    });
    expect(data).toBeNull();
    expect(error?.category).toBe("notFound");
  }
);

twoCompanyTest("a body checks a rule only it can name", async (t) => {
  const itemId = await item(t.ours, "Part");
  const check = (level: "View" | "Edit") =>
    refusalOf(
      toolEditor(t),
      rowRule("item", level, { id: "itemId" }),
      { itemId }
    );
  expect(await check("View")).toBeNull();
  expect((await check("Edit"))?.category).toBe("forbidden");
});
