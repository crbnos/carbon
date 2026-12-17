// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// The QuickBooks item an invoice's revenue account posts through: what it is
// called, and which existing item Carbon takes for it.

import {
  ProviderID,
  SyncFactory,
  upsertAccountMappings
} from "@carbon/ee/accounting";
import {
  jsonResponse,
  qboProvider
} from "@packages/ee/src/accounting/providers/provider-test-fixture";
import type { QboItemSyncer } from "@packages/ee/src/accounting/providers/quickbooks-online/entities/item";
import { USER } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { afterEach, beforeEach, vi } from "vitest";

type QboItem = {
  Id: string;
  Name: string;
  Type: string;
  Active: boolean;
  SyncToken: string;
  UnitPrice: number;
  IncomeAccountRef: { value: string };
};

let items: QboItem[];

const item = (Name: string, overrides: Partial<QboItem> = {}): QboItem => ({
  Id: `item-${items.length + 1}`,
  Name,
  Type: "Service",
  Active: true,
  SyncToken: "0",
  UnitPrice: 0,
  IncomeAccountRef: { value: "79" },
  ...overrides
});

beforeEach(() => {
  items = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.endsWith("/query")) {
      const name = /Name = '([^']*)'/.exec(url.searchParams.get("query")!)?.[1];
      return jsonResponse({
        QueryResponse: { Item: items.filter((row) => row.Name === name) }
      });
    }
    if ((init?.method ?? "GET") === "GET") {
      const id = url.pathname.split("/").at(-1);
      return jsonResponse({ Item: items.find((row) => row.Id === id) });
    }
    const body = JSON.parse(String(init!.body)) as QboItem;
    if (body.Id) {
      const current = items.find((row) => row.Id === body.Id)!;
      return jsonResponse({ Item: Object.assign(current, body) });
    }
    if (items.some((row) => row.Name === body.Name))
      return jsonResponse(
        { Fault: { Error: [{ code: "6240", Message: "Duplicate Name" }] } },
        400
      );
    const created = item(body.Name, body);
    items.push(created);
    return jsonResponse({ Item: created });
  });
});
afterEach(() => vi.restoreAllMocks());

/** A company whose sales account is mapped to QuickBooks account 79. */
async function connected(db: Db) {
  const f = await createInvoicedCompany(db);
  const salesAccountId = f.account("sales");
  const mapTo = (externalId: string) =>
    upsertAccountMappings(db, {
      companyId: f.companyId,
      integration: ProviderID.QUICKBOOKS,
      userId: USER,
      mappings: [
        {
          accountId: salesAccountId,
          externalId,
          externalName: "Product income"
        }
      ]
    });
  await mapTo("79");
  const { name } = await db
    .selectFrom("account")
    .select("name")
    .where("id", "=", salesAccountId)
    .executeTakeFirstOrThrow();
  return {
    salesAccountId,
    name,
    mapTo,
    /** As a new drain does it: nothing is cached from the last one. */
    ensure: () =>
      (
        SyncFactory.getSyncer({
          database: db,
          companyId: f.companyId,
          provider: qboProvider({ companyId: f.companyId }),
          config: {
            enabled: true,
            direction: "push-to-accounting",
            owner: "carbon"
          },
          entityType: "item"
        }) as QboItemSyncer
      ).ensureSalesItem({ revenueAccountId: salesAccountId })
  };
}

test("is named after the account, and made once", async ({ db }) => {
  const t = await connected(db);

  const id = await t.ensure();

  expect(await t.ensure()).toBe(id);
  expect(items.map((row) => row.Name)).toEqual([t.name]);
});

test("leaves an item of that name alone and marks its own", async ({ db }) => {
  const t = await connected(db);
  items.push(item(t.name, { UnitPrice: 25 }));

  await t.ensure();
  await t.ensure();

  expect(items.map((row) => [row.Name, row.UnitPrice])).toEqual([
    [t.name, 25],
    [`${t.name} (Carbon)`, 0]
  ]);
});

test("takes the item that carries the earlier name", async ({ db }) => {
  const t = await connected(db);
  items.push(item(`Carbon Sales ${t.salesAccountId}`));

  expect(await t.ensure()).toBe("item-1");
  expect(items).toHaveLength(1);
});

test("keeps the name a person gave it when its account moves", async ({
  db
}) => {
  const t = await connected(db);
  await t.ensure();
  items[0]!.Name = "Machined parts";
  await t.mapTo("81");

  await t.ensure();

  expect(items).toEqual([
    expect.objectContaining({
      Name: "Machined parts",
      IncomeAccountRef: expect.objectContaining({ value: "81" })
    })
  ]);
});
