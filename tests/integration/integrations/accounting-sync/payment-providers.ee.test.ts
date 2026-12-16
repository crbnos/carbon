// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Each provider's payment syncer: which provider payments it pulls, and what
// it sends for a Carbon payment. The providers' HTTP APIs are the faked
// boundary. What is pushed at all is planPaymentPush, tested by value in
// packages/ee/src/accounting/core/payment-syncer.test.ts; voids, retries and
// the pulled payment's posting are in payment-sync.ee.test.ts.

import {
  EMPLOYEE_VENDOR_ENTITY_TYPE,
  ProviderID,
  type ShouldSyncContext,
  SyncFactory,
  upsertAccountMappings
} from "@carbon/ee/accounting";
import {
  jsonResponse,
  qboProvider,
  rilletProvider,
  xeroProvider
} from "@packages/ee/src/accounting/providers/provider-test-fixture";
import {
  insertCompany,
  newCompany,
  seed,
  seedBatch
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import {
  createInvoicedCompany,
  type InvoicedCompany
} from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeEach, describe, vi } from "vitest";

type Row = Record<string, unknown>;
type MappingRow = {
  companyId: string;
  integration: string;
  entityType: string;
  entityId: string;
  externalId: string;
  metadata?: Row | null;
};

const providers = {
  [ProviderID.RILLET]: (companyId: string) => rilletProvider({ companyId }),
  [ProviderID.XERO]: (companyId: string) => xeroProvider({ companyId }),
  [ProviderID.QUICKBOOKS]: (companyId: string) => qboProvider({ companyId })
};
type Provider = keyof typeof providers;

async function map(db: Db, row: MappingRow) {
  await db
    .insertInto("externalIntegrationMapping")
    .values({ ...row, metadata: (row.metadata ?? null) as never })
    .execute();
}

/** The company's posting-sync mode of each family, for `integration`. */
async function setFamilies(
  db: Db,
  row: { companyId: string; integration: string; families: Row }
) {
  await db
    .insertInto("companyIntegration")
    .values({
      id: row.integration,
      companyId: row.companyId,
      active: true,
      metadata: {
        settings: { postingSync: { families: row.families } }
      } as never,
      updatedBy: "system"
    })
    .execute();
}

function paymentSyncer(
  db: Db,
  companyId: string,
  provider: Provider,
  enabled = true
) {
  return SyncFactory.getSyncer({
    database: db,
    companyId,
    provider: providers[provider](companyId),
    config: { enabled, direction: "two-way", owner: "accounting" },
    entityType: "payment",
    // A first attempt: nothing to recover before a create.
    attempted: { entityType: "payment", ids: new Map() }
  });
}

// ---------------------------------------------------------------------------
// Pull: which provider payments come in
// ---------------------------------------------------------------------------

const remotePayments = {
  [ProviderID.RILLET]: {
    paid: { id: "pay-1", status: "SUCCESSFUL" },
    voided: { id: "pay-1", status: "FAILED" }
  },
  [ProviderID.XERO]: {
    paid: { PaymentID: "pay-1", Status: "AUTHORISED" },
    voided: { PaymentID: "pay-1", Status: "DELETED" }
  },
  [ProviderID.QUICKBOOKS]: {
    paid: { Id: "pay-1", TotalAmt: 500 },
    voided: { Id: "pay-1", TotalAmt: 0 }
  }
};
const families = [
  {
    family: "ar",
    entityId: "doc-1:pay-1",
    entityType: "invoice",
    otherType: "bill"
  },
  {
    family: "ap",
    entityId: "bill:doc-1:pay-1",
    entityType: "bill",
    otherType: "invoice"
  }
];

async function insertCompanyId(db: Db) {
  const company = newCompany();
  await seedBatch({ db }, (trx) => insertCompany(trx, company));
  return company.companyId;
}

describe.each(
  (Object.keys(providers) as Provider[]).flatMap((provider) =>
    families.map((family) => ({ provider, ...family }))
  )
)(
  "pulling a $provider $family payment",
  ({ provider, family, entityId, entityType, otherType }) => {
    const { paid, voided } = remotePayments[provider];

    /** A company, with the document mapped as `mapping` changes it. */
    async function pullSetup(db: Db, mapping: Partial<MappingRow> = {}) {
      const companyId = await insertCompanyId(db);
      await map(db, {
        entityType,
        entityId: `${companyId}-document`,
        externalId: "doc-1",
        integration: provider,
        companyId,
        ...mapping
      });
      return {
        companyId,
        pulls: async (remoteEntity: unknown = paid, isFirstSync = true) => {
          const syncer = paymentSyncer(db, companyId, provider) as unknown as {
            shouldSync(
              context: ShouldSyncContext<unknown, unknown>
            ): Promise<unknown>;
          };
          const decision = await syncer.shouldSync({
            direction: "pull",
            entityId,
            remoteEntity,
            isFirstSync
          });
          return decision === true;
        }
      };
    }

    test("pulls one that settles a document of the company", async ({ db }) => {
      const { pulls } = await pullSetup(db);
      expect(await pulls()).toBe(true);
    });

    // A provider's feed is the whole organization's: without its own mapping
    // the document is another Carbon company's, or was made at the provider.
    test("skips one whose document only another company maps", async ({
      db
    }) => {
      const otherCompanyId = await insertCompanyId(db);
      const { pulls } = await pullSetup(db, { companyId: otherCompanyId });
      expect(await pulls()).toBe(false);
    });

    test.for<[string, Partial<MappingRow>]>([
      ["only another provider maps", { integration: "another" }],
      ["only another document type maps", { entityType: otherType }],
      ["is another one", { externalId: "doc-2" }]
    ])("skips one whose document %s", async ([, mapping], { db }) => {
      const { pulls } = await pullSetup(db, mapping);
      expect(await pulls()).toBe(false);
    });

    test.for(["journals", "none"])(
      "skips one while the family is in %s mode",
      async (mode, { db }) => {
        const { companyId, pulls } = await pullSetup(db);
        await setFamilies(db, {
          companyId,
          integration: provider,
          families: { [family]: mode }
        });
        expect(await pulls()).toBe(false);
      }
    );

    test("pulls one while only the other family is in journals mode", async ({
      db
    }) => {
      const { companyId, pulls } = await pullSetup(db);
      await setFamilies(db, {
        companyId,
        integration: provider,
        families: { [family === "ar" ? "ap" : "ar"]: "journals" }
      });
      expect(await pulls()).toBe(true);
    });

    test("pulls one while only another company is in journals mode", async ({
      db
    }) => {
      const { pulls } = await pullSetup(db);
      await setFamilies(db, {
        companyId: await insertCompanyId(db),
        integration: provider,
        families: { [family]: "journals" }
      });
      expect(await pulls()).toBe(true);
    });

    test("pulls one while only another provider is in journals mode", async ({
      db
    }) => {
      const { companyId, pulls } = await pullSetup(db);
      await setFamilies(db, {
        companyId,
        integration: (Object.keys(providers) as Provider[]).find(
          (other) => other !== provider
        )!,
        families: { [family]: "journals" }
      });
      expect(await pulls()).toBe(true);
    });

    test("skips a voided one never recorded here, and pulls the void of a recorded one", async ({
      db
    }) => {
      const { pulls } = await pullSetup(db);
      expect(await pulls(voided)).toBe(false);
      expect(await pulls(voided, false)).toBe(true);
    });
  }
);

/** What QuickBooks answers for the payment `272:273`, decided against `rows`. */
async function pullsQboPayment(
  db: Db,
  rows: Pick<MappingRow, "entityType" | "entityId" | "externalId">[],
  remote: Row
) {
  const companyId = await insertCompanyId(db);
  for (const row of rows) {
    await map(db, {
      ...row,
      entityId: `${companyId}-${row.entityId}`,
      integration: ProviderID.QUICKBOOKS,
      companyId
    });
  }
  const syncer = paymentSyncer(
    db,
    companyId,
    ProviderID.QUICKBOOKS
  ) as unknown as {
    shouldSync(context: ShouldSyncContext<unknown, unknown>): Promise<unknown>;
  };
  return syncer.shouldSync({
    direction: "pull",
    entityId: "272:273",
    remoteEntity: { Id: "273", ...remote },
    isFirstSync: false
  });
}

// A QuickBooks payment whose first line settled a QuickBooks-only invoice was
// deleted there: its stub has no lines, and the Carbon payment stayed Posted.
test("QuickBooks: takes a payment Carbon recorded, whatever its first line", async ({
  db
}) => {
  expect(
    await pullsQboPayment(
      db,
      [{ entityType: "payment", entityId: "payment", externalId: "272:273" }],
      {}
    )
  ).toBe(true);
});

test("QuickBooks: takes a payment whose second line settles a Carbon invoice, and only then", async ({
  db
}) => {
  const line = (TxnId: string, Amount: number) => ({
    Amount,
    LinkedTxn: [{ TxnId, TxnType: "Invoice" }]
  });
  const invoice = {
    entityType: "invoice",
    entityId: "invoice",
    externalId: "269"
  };
  expect(
    await pullsQboPayment(db, [invoice], {
      TotalAmt: 335,
      Line: [line("272", 60), line("269", 275)]
    })
  ).toBe(true);
  expect(
    await pullsQboPayment(db, [invoice], {
      TotalAmt: 60,
      Line: [line("272", 60)]
    })
  ).toMatch(/has no Carbon mapping/);
});

// ---------------------------------------------------------------------------
// Push: what a provider is sent for a Carbon payment
// ---------------------------------------------------------------------------

const PROVIDER_HOSTS = new Set([
  "api.rillet.com",
  "sandbox.api.rillet.com",
  "api.xero.com",
  "quickbooks.api.intuit.com",
  "sandbox-quickbooks.api.intuit.com"
]);

/** Every request a provider was sent, as [method, path, body]. */
const requests: [string, string, unknown][] = [];
const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!PROVIDER_HOSTS.has(url.host)) return realFetch(input, init);
    const method = init.method ?? "GET";
    requests.push([
      method,
      url.pathname,
      init.body ? JSON.parse(String(init.body)) : undefined
    ]);
    if (url.pathname.endsWith("/Accounts"))
      return jsonResponse({
        Accounts: [
          { Code: "1000", Type: "BANK", Status: "ACTIVE" },
          { Code: "6000", Type: "EXPENSE", Status: "ACTIVE" }
        ]
      });
    return jsonResponse({
      id: "remote-pay",
      status: "SUCCESSFUL",
      Payment: { Id: "remote-pay" },
      BillPayment: { Id: "remote-pay" },
      JournalEntry: { Id: "remote-entry" },
      Payments: [{ PaymentID: "remote-pay" }]
    });
  }
);
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  requests.length = 0;
});

const writes = () => requests.filter(([method]) => method !== "GET");

type Target = "bill" | "reimbursement";

/** An Open USD bill of a supplier of the company. */
async function createBill(f: InvoicedCompany) {
  const key = (name: string) => `${f.companyId}-${name}`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("supplier")
      .values({ id: key("supplier"), name: key("s"), companyId: f.companyId })
      .execute();
    await trx
      .insertInto("supplierInteraction")
      .values({
        id: key("interaction"),
        supplierId: key("supplier"),
        companyId: f.companyId
      })
      .execute();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: key("bill"),
        invoiceId: "AP-1",
        supplierId: key("supplier"),
        supplierInteractionId: key("interaction"),
        currencyCode: "USD",
        exchangeRate: 1,
        dateIssued: "2026-09-01",
        dateDue: "2026-10-01",
        postingDate: "2026-09-01",
        status: "Open",
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
  });
  return {
    documentId: key("bill"),
    party: { supplierId: key("supplier") },
    partyMapping: ["vendor", key("supplier")] as const
  };
}

/**
 * A Posted USD 100 payment of `target`, with the bank account, the document
 * and its party mapped for `provider` unless `unmapped` names them.
 */
async function pushSetup(
  db: Db,
  provider: Provider,
  target: Target = "bill",
  overrides: {
    enabled?: boolean;
    payment?: { status?: "Draft"; totalAmount?: number };
    settlement?: {
      appliedAmount?: number;
      sourceAmount?: number;
      fxGainLossAmount?: number;
      discountAmount?: number;
      targetExchangeRate?: number;
    };
    families?: Row;
    /** Entity types whose mapping is missing. */
    unmapped?: string[];
    documentMetadata?: Row;
  } = {}
) {
  const f = await createInvoicedCompany(db);
  const { companyId } = f;
  await f.db
    .updateTable("companyGroup")
    .set({ ownerId: "system" })
    .where("id", "=", f.groupId)
    .execute();

  const { documentId, party, partyMapping } =
    target === "bill"
      ? await createBill(f)
      : {
          documentId: await f.reimbursement(),
          party: { employeeId: f.employeeId },
          partyMapping: [EMPLOYEE_VENDOR_ENTITY_TYPE, f.employeeId] as const
        };
  const paymentId = `${companyId}-payment`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId,
        paymentType: "Disbursement",
        ...party,
        paymentDate: "2026-09-01",
        postingDate: "2026-09-07",
        currencyCode: "USD",
        totalAmount: 100,
        exchangeRate: 1,
        bankAccount: f.account("bank"),
        status: "Posted",
        reference: "PAY-1",
        companyId,
        createdBy: "system",
        ...overrides.payment
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        ...(target === "bill"
          ? { targetPurchaseInvoiceId: documentId }
          : { targetReimbursementId: documentId }),
        appliedAmount: 100,
        sourceAmount: 100,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: "2026-09-01",
        companyId,
        createdBy: "system",
        ...overrides.settlement
      })
      .execute();
  });

  const unmapped = new Set(overrides.unmapped);
  if (!unmapped.has("account")) {
    await upsertAccountMappings(f.db, {
      companyId,
      integration: provider,
      userId: "system",
      mappings: [
        {
          accountId: f.account("bank"),
          externalId: "remote-bank",
          externalCode: "1000",
          externalName: "Bank"
        }
      ]
    });
  }
  if (!unmapped.has(target)) {
    await map(f.db, {
      companyId,
      integration: provider,
      entityType: target,
      entityId: documentId,
      externalId: "remote-doc",
      metadata: overrides.documentMetadata
    });
  }
  const [partyType, partyId] = partyMapping;
  await map(f.db, {
    companyId,
    integration: provider,
    entityType: partyType,
    entityId: partyId,
    externalId: `remote-${partyId}`
  });
  if (overrides.families) {
    await setFamilies(f.db, {
      companyId,
      integration: provider,
      families: overrides.families
    });
  }

  return {
    paymentId,
    /** Maps payables and the supplier discount account too. */
    mapAccounts: async () => {
      await f.db
        .updateTable("accountDefault")
        .set({ supplierPaymentDiscountAccount: f.account("discount") })
        .where("companyId", "=", companyId)
        .execute();
      await upsertAccountMappings(f.db, {
        companyId,
        integration: provider,
        userId: "system",
        mappings: [
          {
            accountId: f.account("employee-payable"),
            externalId: "remote-payable",
            externalCode: "2000",
            externalName: "Payables"
          },
          {
            accountId: f.account("discount"),
            externalId: "remote-discount",
            externalCode: "4500",
            externalName: "Discounts"
          }
        ]
      });
    },
    push: () =>
      paymentSyncer(
        f.db,
        companyId,
        provider,
        overrides.enabled
      ).pushToAccounting(paymentId),
    mapping: () =>
      f.db
        .selectFrom("externalIntegrationMapping")
        .select(["entityId", "externalId", "metadata"])
        .where("companyId", "=", companyId)
        .where("entityType", "=", "payment")
        .execute()
  };
}

describe.each(Object.keys(providers) as Provider[])(
  "pushing a Carbon payment to %s",
  (provider) => {
    test.for<[string, Parameters<typeof pushSetup>[3]]>([
      ["sync is disabled", { enabled: false }],
      ["the payment is a Draft", { payment: { status: "Draft" } }],
      ["the family is in journals mode", { families: { ap: "journals" } }],
      ["the plan parks it", { settlement: { targetExchangeRate: 1.1 } }]
    ])("sends nothing while %s", async ([, overrides], { db }) => {
      const { push, mapping } = await pushSetup(
        db,
        provider,
        "bill",
        overrides
      );
      expect(await push()).toMatchObject({ status: "skipped" });
      expect(requests).toEqual([]);
      expect(await mapping()).toEqual([]);
    });

    test.for<[string, Target, string, string]>([
      ["the bill has not synced", "bill", "bill", "UNSYNCED_DOCUMENT"],
      [
        "the reimbursement has not synced",
        "reimbursement",
        "reimbursement",
        "UNSYNCED_DOCUMENT"
      ],
      ["the bank account is not mapped", "bill", "account", "UNMAPPED_ACCOUNTS"]
    ])("warns while %s", async ([, target, unmapped, errorCode], { db }) => {
      const { push, mapping } = await pushSetup(db, provider, target, {
        unmapped: [unmapped]
      });
      expect(await push()).toMatchObject({
        status: "error",
        error: { errorCode, warning: true }
      });
      expect(writes()).toEqual([]);
      expect(await mapping()).toEqual([]);
    });
  }
);

// An employee-supplier bill pushed before the native reimbursement entity
// lives in Rillet's /reimbursements id space; only this stamp says so.
test("Rillet pays a bill that was pushed as a reimbursement through /reimbursements", async ({
  db
}) => {
  const { push, mapping, paymentId } = await pushSetup(
    db,
    ProviderID.RILLET,
    "bill",
    { documentMetadata: { remoteKind: "reimbursement" } }
  );
  expect(await push()).toMatchObject({ status: "success" });
  expect(writes()).toEqual([
    [
      "POST",
      "/reimbursements/remote-doc/payments",
      {
        amount: { amount: "100.00", currency: "USD" },
        date: "2026-09-07",
        account_code: "1000",
        external_references: [{ type: "carbon", id: paymentId }]
      }
    ]
  ]);
  expect(await mapping()).toMatchObject([
    { externalId: "reimbursement:remote-doc:remote-pay" }
  ]);
});

// A 50.83 payment in full of a 50.8333 base balance applies 50.8333 and keeps
// the 0.0033 rounding gap as FX. Another group's USD at 5 decimals would make
// the residual 330 minor units and park the payment.
test.for<[Provider, Row]>([
  [ProviderID.RILLET, { amount: { amount: "50.83", currency: "USD" } }],
  [ProviderID.XERO, { Payments: [{ Amount: 50.83 }] }],
  [ProviderID.QUICKBOOKS, { TotalAmt: 50.83, Line: [{ Amount: 50.83 }] }]
])(
  "%s is sent the cash of a full payment that leaves a rounding residual",
  async ([provider, body], { db }) => {
    const other = await createInvoicedCompany(db);
    await other.db
      .updateTable("currency")
      .set({ decimalPlaces: 5 })
      .where("code", "=", "USD")
      .where("companyGroupId", "=", other.groupId)
      .execute();
    const { push } = await pushSetup(db, provider, "bill", {
      payment: { totalAmount: 50.83 },
      settlement: {
        appliedAmount: 50.8333,
        sourceAmount: 50.83,
        fxGainLossAmount: 0.0033
      }
    });
    expect(await push()).toMatchObject({ status: "success" });
    expect(writes()).toMatchObject([
      [expect.any(String), expect.any(String), body]
    ]);
  }
);

// A QuickBooks payment has no discount of its own: cash alone left the bill
// open for the difference.
test("QuickBooks is sent a supplier discount as an entry the payment applies beside the bill", async ({
  db
}) => {
  const { push, paymentId, mapAccounts } = await pushSetup(
    db,
    ProviderID.QUICKBOOKS,
    "bill",
    {
      payment: { totalAmount: 95 },
      settlement: { appliedAmount: 95, sourceAmount: 95, discountAmount: 5 }
    }
  );
  expect(await push()).toMatchObject({
    status: "error",
    error: { errorCode: "UNMAPPED_ACCOUNTS", warning: true }
  });
  expect(writes()).toEqual([]);

  await mapAccounts();
  expect(await push()).toMatchObject({ status: "success" });

  const [entry, payment] = writes();
  expect(entry![1]).toMatch(/\/journalentry$/);
  expect(entry![2]).toMatchObject({
    Line: expect.arrayContaining([
      expect.objectContaining({
        Amount: 5,
        JournalEntryLineDetail: expect.objectContaining({
          PostingType: "Debit",
          AccountRef: expect.objectContaining({ value: "remote-payable" })
        })
      }),
      expect.objectContaining({
        Amount: 5,
        JournalEntryLineDetail: expect.objectContaining({
          PostingType: "Credit",
          AccountRef: expect.objectContaining({ value: "remote-discount" })
        })
      })
    ])
  });
  expect(payment![1]).toMatch(/\/billpayment$/);
  expect(payment![2]).toMatchObject({
    TotalAmt: 95,
    PrivateNote: `Carbon payment ${paymentId}`,
    Line: expect.arrayContaining([
      expect.objectContaining({
        LinkedTxn: [{ TxnId: "remote-doc", TxnType: "Bill" }]
      }),
      expect.objectContaining({
        LinkedTxn: [{ TxnId: "remote-entry", TxnType: "JournalEntry" }]
      })
    ])
  });
});
