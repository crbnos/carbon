// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Rillet documents voided from Carbon, and Rillet customers and vendors
// imported into Carbon, over the real syncers and rows. Rillet's HTTP API is
// the one faked boundary. The mappers are tested by value in
// packages/ee/src/accounting/providers/rillet/entities/__tests__.

import {
  DEFAULT_SYNC_CONFIG,
  RilletBillSyncer,
  RilletChargeSyncer,
  RilletCustomerSyncer,
  RilletProvider,
  RilletSalesInvoiceSyncer,
  RilletVendorSyncer
} from "@carbon/ee/accounting";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeEach, describe, vi } from "vitest";

type Json = Record<string, unknown>;

const rillet = {
  deleted: [] as string[],
  refuseNextDelete: false,
  customers: [] as Json[],
  vendors: [] as Json[],
  reset() {
    this.deleted = [];
    this.refuseNextDelete = false;
    this.customers = [];
    this.vendors = [];
  },
  handle(method: string, path: string): Response {
    const [, collection, id] = path.split("/");
    if (method === "DELETE") {
      if (this.refuseNextDelete) {
        this.refuseNextDelete = false;
        return Response.json(
          { message: "document has payments" },
          { status: 409 }
        );
      }
      this.deleted.push(path);
      return new Response(null, { status: 204 });
    }
    const records =
      collection === "customers"
        ? this.customers
        : collection === "vendors"
          ? this.vendors
          : null;
    const found = method === "GET" && records?.find((row) => row.id === id);
    if (found) return Response.json(found);
    if (records)
      return Response.json({ message: "not found" }, { status: 404 });
    throw new Error(`fake Rillet: ${method} ${path}`);
  }
};

const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.host === "api.rillet.com"
      ? rillet.handle(init.method ?? "GET", url.pathname)
      : realFetch(input, init);
  }
);
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => rillet.reset());

/** `database` is a pool of its own for a pull: its transaction holds one
 *  connection while the syncer reads its mappings on another. */
function context(company: Company, entityType: string, database = company.db) {
  return {
    database,
    companyId: company.companyId,
    provider: new RilletProvider({
      companyId: company.companyId,
      credentials: {
        type: "apiKey",
        apiKey: "test",
        environment: "production"
      },
      syncConfig: DEFAULT_SYNC_CONFIG
    }),
    config: { enabled: true, direction: "two-way", owner: "carbon" } as const,
    entityType
  } as never;
}

async function map(
  company: Company,
  entityType: string,
  entityId: string,
  externalId: string,
  metadata: Json | null = null
) {
  await company.db
    .insertInto("externalIntegrationMapping")
    .values({
      entityType,
      entityId,
      externalId,
      integration: "rillet",
      metadata: metadata as never,
      companyId: company.companyId
    })
    .execute();
}

const mappingOf = (company: Company, entityType: string, entityId: string) =>
  company.db
    .selectFrom("externalIntegrationMapping")
    .select(["externalId", "metadata"])
    .where("companyId", "=", company.companyId)
    .where("integration", "=", "rillet")
    .where("entityType", "=", entityType)
    .where("entityId", "=", entityId)
    .executeTakeFirstOrThrow();

// ---------------------------------------------------------------------------
// Void: Carbon → Rillet
// ---------------------------------------------------------------------------

const documents = [
  {
    entityType: "invoice",
    collection: "invoices",
    Syncer: RilletSalesInvoiceSyncer,
    open: "Submitted",
    async insert(company: Company, id: string, status: string) {
      await seedBatch(company, (trx) =>
        trx
          .insertInto("salesInvoice")
          .values({
            id,
            invoiceId: id,
            customerId: company.customerId,
            currencyCode: "USD",
            exchangeRate: 1,
            status: status as never,
            companyId: company.companyId,
            createdBy: USER
          })
          .execute()
      );
    }
  },
  {
    entityType: "bill",
    collection: "bills",
    Syncer: RilletBillSyncer,
    open: "Open",
    async insert(company: Company, id: string, status: string) {
      await seedBatch(company, async (trx) => {
        const interaction = await trx
          .insertInto("supplierInteraction")
          .values({
            supplierId: company.supplierId,
            companyId: company.companyId
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("purchaseInvoice")
          .values({
            id,
            invoiceId: id,
            supplierId: company.supplierId,
            supplierInteractionId: interaction.id,
            currencyCode: "USD",
            exchangeRate: 1,
            status: status as never,
            companyId: company.companyId,
            createdBy: USER
          })
          .execute();
      });
    }
  },
  {
    entityType: "charge",
    collection: "charges",
    Syncer: RilletChargeSyncer,
    open: "Posted",
    async insert(company: Company, id: string, status: string) {
      // A charge is born Draft, and each later status sets only its own audit
      // columns.
      const now = new Date().toISOString();
      await seedBatch(company, async (trx) => {
        await trx
          .insertInto("charge")
          .values({
            id,
            chargeId: id,
            type: "Charge",
            status: "Draft",
            cardAccountId: company.account("payables"),
            transactionDate: "2026-09-11",
            currencyCode: "USD",
            exchangeRate: 1,
            amount: 100,
            companyId: company.companyId,
            createdBy: USER
          })
          .execute();
        const charge = trx
          .updateTable("charge")
          .where("id", "=", id)
          .where("companyId", "=", company.companyId);
        await charge
          .set({
            status: "Posted",
            postingDate: "2026-09-11",
            postedAt: now,
            postedBy: USER
          })
          .execute();
        if (status === "Voided")
          await charge
            .set({ status: "Voided", voidedAt: now, voidedBy: USER })
            .execute();
      });
    }
  }
] as const;

describe.each(documents)("a Rillet $entityType", (kind) => {
  async function mapped(
    company: Company,
    status: string,
    metadata: Json | null = null
  ) {
    const id = `${company.prefix}-${kind.entityType}`;
    await kind.insert(company, id, status);
    await map(company, kind.entityType, id, "remote-1", metadata);
    const syncer = new kind.Syncer(context(company, kind.entityType));
    return { id, push: () => syncer.pushToAccounting(id) };
  }

  test("voided in Carbon is deleted in Rillet once, and its mapping keeps what it held", async ({
    company
  }) => {
    const { id, push } = await mapped(company, "Voided", { retained: true });

    for (let run = 0; run < 2; run++) {
      await expect(push()).resolves.toMatchObject({
        status: "success",
        action: "deleted",
        remoteId: "remote-1"
      });
    }

    expect(rillet.deleted).toEqual([`/${kind.collection}/remote-1`]);
    expect(await mappingOf(company, kind.entityType, id)).toEqual({
      externalId: "remote-1",
      metadata: { retained: true, voided: true }
    });
  });

  test("whose delete Rillet refuses stays unmarked, so the void is tried again", async ({
    company
  }) => {
    const { id, push } = await mapped(company, "Voided");
    rillet.refuseNextDelete = true;

    await expect(push()).resolves.toMatchObject({ status: "error" });
    expect((await mappingOf(company, kind.entityType, id)).metadata).toBeNull();

    await expect(push()).resolves.toMatchObject({ action: "deleted" });
    expect(rillet.deleted).toEqual([`/${kind.collection}/remote-1`]);
  });

  test("already pushed and not voided is left as Rillet has it", async ({
    company
  }) => {
    const { push } = await mapped(company, kind.open);

    await expect(push()).resolves.toMatchObject({
      status: "skipped",
      remoteId: "remote-1"
    });
    expect(rillet.deleted).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Import: Rillet → Carbon
// ---------------------------------------------------------------------------

/** New customers and suppliers take their readable id from a sequence. */
async function withPartySequences(company: Company) {
  await company.db
    .insertInto("sequence")
    .values(
      [
        { table: "customer", name: "Customers", prefix: "CUS-" },
        { table: "supplier", name: "Suppliers", prefix: "SUP-" }
      ].map((row) => ({ ...row, companyId: company.companyId }))
    )
    .onConflict((oc) => oc.doNothing())
    .execute();
}

test("an imported Rillet customer named like another company's customer becomes a customer of its own, with its contact", async ({
  company,
  otherCompany,
  connect
}) => {
  await withPartySequences(company);
  const name = `${company.prefix} Acme Manufacturing`;
  await seedBatch(otherCompany, (trx) =>
    trx
      .insertInto("customer")
      .values({
        name,
        readableId: `${otherCompany.prefix}-ACME`,
        companyId: otherCompany.companyId
      })
      .execute()
  );
  rillet.customers.push({
    id: "ril-cus-1",
    name,
    emails: [{ email: `${company.prefix}@acme.example`, type: "MAIN_SENDER" }]
  });

  const result = await new RilletCustomerSyncer(
    context(company, "customer", await connect({ maxConnections: 2 }))
  ).pullFromAccounting("ril-cus-1");

  expect(result).toMatchObject({ status: "success", action: "created" });
  const customer = await company.db
    .selectFrom("customer")
    .select(["id", "companyId"])
    .where("name", "=", name)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(result.localId).toBe(customer.id);
  expect(
    await company.db
      .selectFrom("customerContact")
      .innerJoin("contact", "contact.id", "customerContact.contactId")
      .select([
        "contact.email",
        "contact.firstName",
        "contact.lastName",
        "contact.isCustomer"
      ])
      .where("customerContact.customerId", "=", customer.id)
      .where("customerContact.companyId", "=", company.companyId)
      .execute()
  ).toEqual([
    {
      email: `${company.prefix}@acme.example`,
      firstName: `${company.prefix} Acme`,
      lastName: "Manufacturing",
      isCustomer: true
    }
  ]);
  expect(
    await otherCompany.db
      .selectFrom("customer")
      .select("name")
      .where("companyId", "=", otherCompany.companyId)
      .where("name", "=", name)
      .execute()
  ).toHaveLength(1);
});

test("an imported Rillet vendor keeps the tax id Carbon holds, and fills a missing one", async ({
  company,
  otherCompany,
  connect
}) => {
  const database = await connect({ maxConnections: 2 });
  for (const [f, held, kept] of [
    [company, "99-0000000", "99-0000000"],
    [otherCompany, null, "12-3456789"]
  ] as const) {
    await seedBatch(f, (trx) =>
      trx
        .insertInto("supplierTax")
        .values({
          supplierId: f.supplierId,
          taxId: held,
          companyId: f.companyId
        })
        .onConflict((oc) =>
          oc.column("supplierId").doUpdateSet({ taxId: held })
        )
        .execute()
    );
    rillet.vendors = [
      { id: "ril-ven-1", name: `${f.prefix} supplier`, tax_id: "12-3456789" }
    ];

    await expect(
      new RilletVendorSyncer(context(f, "vendor", database)).pullFromAccounting(
        "ril-ven-1"
      )
    ).resolves.toMatchObject({ status: "success", localId: f.supplierId });
    expect(
      await f.db
        .selectFrom("supplierTax")
        .select("taxId")
        .where("supplierId", "=", f.supplierId)
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow()
    ).toEqual({ taxId: kept });
  }
});
