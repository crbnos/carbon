// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Import links a QuickBooks customer to the Carbon customer of the same name
// when no link exists. The match ignores case and spacing, and never takes a
// Carbon customer already linked to another QuickBooks record. A name with an
// "s" once never matched: the SQL pattern lost its backslash.

import { ProviderID, SyncFactory } from "@carbon/ee/accounting";
import {
  jsonResponse,
  qboProvider
} from "@packages/ee/src/accounting/providers/provider-test-fixture";
import { findUnlinkedPartiesByName } from "@packages/ee/src/accounting/providers/quickbooks-online/entities/party-match";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { afterEach, vi } from "vitest";

afterEach(() => vi.restoreAllMocks());

test("an unlinked customer matches by name whatever its case and spacing, and a linked one does not", async ({
  db
}) => {
  const f = await createInvoicedCompany(db);
  const prefix = f.companyId.slice(0, -"-company".length);
  await db
    .insertInto("customer")
    .values([
      {
        id: `${prefix}-loose`,
        readableId: `${prefix}-C1`,
        name: "barnett  design ",
        companyId: f.companyId
      },
      {
        id: `${prefix}-linked`,
        readableId: `${prefix}-C2`,
        name: "Barnett Designs",
        companyId: f.companyId
      },
      {
        id: `${prefix}-other`,
        readableId: `${prefix}-C3`,
        name: "Nebula Optics",
        companyId: f.companyId
      }
    ])
    .execute();
  await db
    .insertInto("externalIntegrationMapping")
    .values({
      entityType: "customer",
      entityId: `${prefix}-linked`,
      integration: "quickbooks",
      externalId: "58",
      companyId: f.companyId
    })
    .execute();

  const find = (name: string) =>
    findUnlinkedPartiesByName(db as never, {
      table: "customer",
      entityType: "customer",
      integration: "quickbooks",
      companyId: f.companyId,
      name
    });

  expect(await find("Barnett Design")).toEqual([
    { id: `${prefix}-loose`, name: "barnett  design " }
  ]);
  expect(await find("Barnett Designs")).toEqual([]);
});

test.for([
  ["links the one supplier with that email once the company chose it", true],
  ["makes a new supplier while the setting is missing", undefined]
] as const)(
  "an imported vendor no name matches %s",
  async ([, matchPartiesByEmail], { db, company: f }) => {
    await db
      .insertInto("companyIntegration")
      .values({
        id: ProviderID.QUICKBOOKS,
        companyId: f.companyId,
        active: true,
        metadata: {
          settings: { postingSync: { matchPartiesByEmail } }
        } as never,
        updatedBy: "system"
      })
      .execute();
    // The test company has no supplier numbering, so both would be blank.
    await db
      .updateTable("supplier")
      .set({ readableId: "SUP-1" })
      .where("id", "=", f.supplierId)
      .where("companyId", "=", f.companyId)
      .execute();
    const suppliers = () =>
      db
        .selectFrom("supplier")
        .select(["id", "name"])
        .where("companyId", "=", f.companyId)
        .orderBy("id")
        .execute();
    const { id: contactId } = await db
      .insertInto("contact")
      .values({
        companyId: f.companyId,
        firstName: "Ada",
        lastName: "Reyes",
        email: "Orders@Northgate.example"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("supplierContact")
      .values({ companyId: f.companyId, supplierId: f.supplierId, contactId })
      .execute();
    const before = await suppliers();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      jsonResponse({
        Vendor: {
          Id: "71",
          SyncToken: "0",
          DisplayName: "Northgate Metals LLC",
          PrimaryEmailAddr: { Address: "orders@northgate.example" }
        }
      })
    );

    const result = await SyncFactory.getSyncer({
      database: db,
      companyId: f.companyId,
      provider: qboProvider({ companyId: f.companyId }),
      config: { enabled: true, direction: "two-way", owner: "carbon" },
      entityType: "vendor"
    }).pullFromAccounting("71");

    expect(result).toMatchObject({ status: "success" });
    if (matchPartiesByEmail) {
      expect(result.localId).toBe(f.supplierId);
      expect(await suppliers()).toEqual(before);
    } else {
      expect(await suppliers()).toHaveLength(before.length + 1);
    }
  }
);
