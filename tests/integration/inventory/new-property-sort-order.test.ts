// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Every property stored before its first drag sits at the column default,
// sort order 1.

import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { updateBatchPropertyOrder } from "~/modules/inventory/inventory.server";
import {
  getBatchProperties,
  upsertBatchProperty
} from "~/modules/inventory/inventory.service";
import { upsertConfigurationParameter } from "~/modules/items/items.service";

/** The part: one never-dragged property, one dragged below it, and a
 *  configuration parameter at 2. The assembly: two never-dragged properties,
 *  stored newest first. */
async function properties(company: Company) {
  const { companyId, partId, assemblyId } = company;
  await seed(company, async (trx) => {
    await trx
      .insertInto("batchProperty")
      .values([
        {
          itemId: partId,
          label: "Heat number",
          dataType: "text",
          companyId,
          createdBy: USER
        },
        {
          itemId: partId,
          label: "Mill",
          dataType: "text",
          sortOrder: 2,
          companyId,
          createdBy: USER
        },
        {
          itemId: assemblyId,
          label: "Second",
          dataType: "text",
          companyId,
          createdBy: USER,
          createdAt: "2026-01-02T00:00:00Z"
        },
        {
          itemId: assemblyId,
          label: "First",
          dataType: "text",
          companyId,
          createdBy: USER,
          createdAt: "2026-01-01T00:00:00Z"
        }
      ])
      .execute();
    await trx
      .insertInto("configurationParameter")
      .values({
        itemId: partId,
        key: "length",
        label: "Length",
        dataType: "numeric",
        sortOrder: 2,
        companyId,
        createdBy: USER
      })
      .execute();
  });
}

async function labels(
  client: SupabaseClient<Database>,
  company: Company,
  itemId: string
) {
  const listed = await getBatchProperties(client, [itemId], company.companyId);
  expect(listed.error).toBeNull();
  return listed.data?.map((property) => property.label);
}

async function idOf(company: Company, itemId: string, label: string) {
  const row = await company.db
    .selectFrom("batchProperty")
    .select("id")
    .where("itemId", "=", itemId)
    .where("companyId", "=", company.companyId)
    .where("label", "=", label)
    .executeTakeFirstOrThrow();
  return row.id;
}

describe("a new batch property", () => {
  test("is listed after every property of the item, dragged ones included", async ({
    client,
    company
  }) => {
    await properties(company);

    const insert = await upsertBatchProperty(client, {
      itemId: company.partId,
      label: "Coating",
      dataType: "text",
      companyId: company.companyId,
      userId: USER
    });
    expect(insert.error).toBeNull();

    expect(await labels(client, company, company.partId)).toEqual([
      "Heat number",
      "Mill",
      "Coating"
    ]);
  });
});

describe("batch properties that share a sort order", () => {
  test("are listed in the order they were created", async ({
    client,
    company
  }) => {
    await properties(company);

    expect(await labels(client, company, company.assemblyId)).toEqual([
      "First",
      "Second"
    ]);
  });
});

describe("updateBatchPropertyOrder", () => {
  test("writes the item's new order", async ({ as, client, company }) => {
    await properties(company);
    const { assemblyId } = company;

    const result = await updateBatchPropertyOrder(as.system(), {
      itemId: assemblyId,
      updates: [
        { id: await idOf(company, assemblyId, "Second"), sortOrder: 1 },
        { id: await idOf(company, assemblyId, "First"), sortOrder: 2 }
      ]
    });
    expect(result.error).toBeNull();

    expect(await labels(client, company, assemblyId)).toEqual([
      "Second",
      "First"
    ]);
  });

  test("refuses a property of another item and writes nothing", async ({
    as,
    client,
    company
  }) => {
    await properties(company);
    const { assemblyId, partId } = company;
    const partBefore = await labels(client, company, partId);

    // Written, the first row would move First below Second.
    const result = await updateBatchPropertyOrder(as.system(), {
      itemId: assemblyId,
      updates: [
        { id: await idOf(company, assemblyId, "First"), sortOrder: 2 },
        { id: await idOf(company, partId, "Heat number"), sortOrder: 3 }
      ]
    });
    expect(result.error?.category).toBe("rule");

    expect(await labels(client, company, assemblyId)).toEqual([
      "First",
      "Second"
    ]);
    expect(await labels(client, company, partId)).toEqual(partBefore);
  });

  test("refuses a property listed twice", async ({ as, client, company }) => {
    await properties(company);
    const { assemblyId } = company;
    const first = await idOf(company, assemblyId, "First");

    const result = await updateBatchPropertyOrder(as.system(), {
      itemId: assemblyId,
      updates: [
        { id: first, sortOrder: 2 },
        { id: first, sortOrder: 3 }
      ]
    });
    expect(result.error?.category).toBe("rule");

    expect(await labels(client, company, assemblyId)).toEqual([
      "First",
      "Second"
    ]);
  });
});

describe("a new configuration parameter", () => {
  test("is numbered after the item's last parameter", async ({
    client,
    company
  }) => {
    await properties(company);

    const insert = await upsertConfigurationParameter(client, {
      itemId: company.partId,
      key: "width",
      label: "Width",
      dataType: "numeric",
      companyId: company.companyId,
      userId: USER
    });
    expect(insert.error).toBeNull();

    const parameter = await company.db
      .selectFrom("configurationParameter")
      .select("sortOrder")
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .where("key", "=", "width")
      .executeTakeFirstOrThrow();
    expect(parameter.sortOrder).toBe(3);
  });
});
