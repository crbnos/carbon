// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Each sales invoice line keeps the rep it was billed for, from the draft's
// creation through posting and on to the Rillet invoice item. Conversions,
// posting, the sync ledger, the drain and the Rillet syncer are real; Rillet's
// HTTP API is the one faked boundary, and every write to it is recorded.

import {
  DEFAULT_SYNC_CONFIG,
  enqueueSyncOperation,
  getSyncOperationsByIds,
  RilletProvider,
  transitionOperation,
  upsertAccountMappings,
  upsertDimensionMapping
} from "@carbon/ee/accounting";
import { persistIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import { drainSyncOperations } from "@packages/jobs/src/inngest/functions/integrations/accounting-sync-operations";
import { reconcileEntities } from "@packages/jobs/src/inngest/functions/integrations/reconcile-executor";
import { loadIntegrationTopology } from "@packages/jobs/src/inngest/functions/integrations/topology";
import { callersOf, clientRefusing } from "@tests/helpers/callers";
import {
  type Company,
  seed,
  stampCutover,
  unwrap,
  USER
} from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterAll, beforeEach, vi } from "vitest";
import { postShipment } from "~/modules/inventory/inventory.service";
import {
  createSalesInvoiceFromSalesOrder,
  createSalesInvoiceFromShipment
} from "~/modules/invoicing/invoicing.server";
import { postSalesInvoice } from "~/modules/invoicing/invoicing.service";
import {
  getSalesRepFieldSettings,
  setIntegrationSyncEnabled,
  updateDimensionSync,
  updateSalesRepField
} from "~/modules/settings/settings.server";
import {
  captureUncapturedSalesInvoiceLineSalesPersons,
  invokeCreate,
  invokePosting
} from "~/modules/shared/shared.service";

type Field = {
  id: string;
  name: string;
  settings: Record<string, unknown>;
  values: Array<{ id: string; name: string; deactivated: boolean }>;
};
type Mutation = { org: string; method: string; path: string; body: unknown };

/** One Rillet organization per API key: its Fields, and the records Carbon
 *  creates in it. A create replays the record its Idempotency-Key made. */
class FakeRillet {
  orgs = new Map<
    string,
    { fields: Field[]; records: Map<string, Record<string, unknown>> }
  >();
  byKey = new Map<string, Record<string, unknown>>();
  mutations: Mutation[] = [];
  reads: Array<{ org: string; path: string }> = [];

  reset() {
    this.orgs.clear();
    this.byKey.clear();
    this.mutations = [];
    this.reads = [];
  }

  org(apiKey: string) {
    let org = this.orgs.get(apiKey);
    if (!org) {
      org = { fields: [], records: new Map() };
      this.orgs.set(apiKey, org);
    }
    return org;
  }

  invoiceCreates(apiKey: string) {
    return this.mutations.filter(
      (m) => m.org === apiKey && m.method === "POST" && m.path === "/invoices"
    );
  }

  handle(apiKey: string, method: string, path: string, init: RequestInit) {
    const org = this.org(apiKey);
    const [, collection, id] = path.split("/");
    if (method === "GET") {
      this.reads.push({ org: apiKey, path });
      if (collection === "fields") return Response.json({ fields: org.fields });
      if (id) {
        const record = org.records.get(`${collection}/${id}`);
        return record
          ? Response.json(record)
          : Response.json({ message: "not found" }, { status: 404 });
      }
      return Response.json({
        [collection!]: [...org.records.entries()]
          .filter(([key]) => key.startsWith(`${collection}/`))
          .map(([, record]) => record)
      });
    }
    const body = init.body ? JSON.parse(String(init.body)) : null;
    this.mutations.push({ org: apiKey, method, path, body });
    const key = new Headers(init.headers).get("Idempotency-Key");
    const replay = key ? this.byKey.get(`${apiKey}:${key}`) : undefined;
    if (replay) return Response.json(replay);
    const record = {
      status: "ACTIVE",
      ...body,
      id: id ?? `${collection}-${crypto.randomUUID()}`
    };
    org.records.set(`${collection}/${record.id}`, record);
    if (key) this.byKey.set(`${apiKey}:${key}`, record);
    return Response.json(record);
  }
}

const rillet = new FakeRillet();
const realFetch = globalThis.fetch;
vi.stubGlobal("fetch", async (input: RequestInfo, init: RequestInit = {}) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (!url.host.endsWith("api.rillet.com")) return realFetch(input, init);
  const apiKey = (new Headers(init.headers).get("Authorization") ?? "").replace(
    "Bearer ",
    ""
  );
  return rillet.handle(apiKey, init.method ?? "GET", url.pathname, init);
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => rillet.reset());

/** Accounting from the start of the month, and invoice numbers. */
async function setUp(f: Company) {
  await stampCutover(f);
  await seed(f, (trx) =>
    trx
      .insertInto("sequence")
      .values({
        table: "salesInvoice",
        name: "Sales invoice",
        prefix: "INV-",
        companyId: f.companyId
      })
      .execute()
  );
}

/** A person of the company, as the employee picker stores them. */
async function person(f: Company, first: string, last: string) {
  const id = crypto.randomUUID();
  await withoutTriggers(f.db, async (trx) => {
    await trx
      .insertInto("user")
      .values({
        id,
        email: `${id}@example.com`,
        firstName: first,
        lastName: last
      })
      .execute();
    await trx
      .insertInto("employeeType")
      .values({ id, name: id, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("employee")
      .values({ id, employeeTypeId: id, companyId: f.companyId, active: true })
      .execute();
  });
  return id;
}

async function rename(f: Company, userId: string, first: string, last: string) {
  await withoutTriggers(f.db, (trx) =>
    trx
      .updateTable("user")
      .set({ firstName: first, lastName: last })
      .where("id", "=", userId)
      .execute()
  );
}

/** A USD order for `quantity` brackets at `price`, sold by `salesPersonId`. */
async function order(
  f: Company,
  key: string,
  salesPersonId: string | null,
  { quantity = 2, price = 100 } = {}
) {
  const salesOrderId = `${f.prefix}-so-${key}`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: `SO-${key}`,
        status: "To Ship and Invoice",
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId: f.locationId,
        salesPersonId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({
        id: salesOrderId,
        locationId: f.locationId,
        companyId: f.companyId
      })
      .execute();
    await trx
      .insertInto("salesOrderPayment")
      .values({
        id: salesOrderId,
        invoiceCustomerId: f.customerId,
        companyId: f.companyId
      })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        id: `${salesOrderId}-line`,
        salesOrderId,
        salesOrderLineType: "Part",
        itemId: f.partId,
        saleQuantity: quantity,
        unitPrice: price,
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        locationId: f.locationId,
        exchangeRate: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return salesOrderId;
}

async function setRep(f: Company, salesOrderId: string, rep: string | null) {
  await seed(f, (trx) =>
    trx
      .updateTable("salesOrder")
      .set({ salesPersonId: rep })
      .where("id", "=", salesOrderId)
      .where("companyId", "=", f.companyId)
      .execute()
  );
}

type Client = Parameters<typeof callersOf>[1];

async function invoiceFromOrder(
  f: Company,
  client: Client,
  salesOrderId: string
) {
  const created = unwrap(
    await createSalesInvoiceFromSalesOrder(callersOf(f, client).system(), {
      salesOrderId
    })
  );
  return created.id!;
}

async function invoiceFromShipment(
  f: Company,
  client: Client,
  salesOrderId: string
) {
  const shipment = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId: f.locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-shipment",
      { type: "post", shipmentId: shipment.id },
      postShipment
    )
  );
  const created = unwrap(
    await createSalesInvoiceFromShipment(callersOf(f, client).system(), {
      shipmentId: shipment.id
    })
  );
  return created.id!;
}

/** Moves every line of `from` onto `into`: one invoice billing several orders. */
async function combine(f: Company, into: string, from: string) {
  await seed(f, (trx) =>
    trx
      .updateTable("salesInvoiceLine")
      .set({ invoiceId: into })
      .where("invoiceId", "=", from)
      .where("companyId", "=", f.companyId)
      .execute()
  );
}

async function post(f: Company, invoiceId: string, userId: string) {
  unwrap(
    await invokePosting(
      handlesOf({ ...f.ctx, userId }),
      "post-sales-invoice",
      { type: "post", invoiceId },
      postSalesInvoice
    )
  );
}

async function lines(f: Company, invoiceId: string) {
  return f.db
    .selectFrom("salesInvoiceLine")
    .select([
      "salesOrderId",
      "salesOrderLineId",
      "salesPersonId",
      "salesPersonName",
      "salesPersonCapturedAt"
    ])
    .where("invoiceId", "=", invoiceId)
    .where("companyId", "=", f.companyId)
    .orderBy("salesOrderId")
    .execute();
}

/** The company's Rillet connection, sync on and invoices in Documents mode,
 *  with the sales account mapped. `salesRepField` is the finance choice. */
async function connectRillet(
  f: Company,
  client: Client,
  apiKey: string,
  salesRepField?: { fieldId: string; fieldName: string }
) {
  const metadata = {
    credentials: { type: "apiKey", apiKey, environment: "sandbox" },
    syncConfig: {
      entities: {
        invoice: {
          enabled: true,
          direction: "push-to-accounting",
          owner: "carbon"
        },
        customer: { enabled: true, direction: "two-way", owner: "carbon" },
        item: {
          enabled: true,
          direction: "push-to-accounting",
          owner: "carbon"
        }
      }
    },
    settings: {
      syncEnabled: true,
      postingSync: { families: { ar: "documents", ap: "documents" } },
      ...(salesRepField
        ? {
            salesRepField: {
              ...salesRepField,
              connection: { environment: "sandbox", subsidiaryId: null },
              selectedBy: USER,
              selectedAt: "2026-12-09T00:00:00.000Z"
            }
          }
        : {})
    }
  };
  await withoutTriggers(f.db, (trx) =>
    trx
      .insertInto("companyIntegration")
      .values({
        id: "rillet",
        companyId: f.companyId,
        active: true,
        metadata: JSON.stringify(metadata)
      })
      .execute()
  );
  // The API key lives in the vault, as the settings form stores it.
  await persistIntegrationSecrets(client, f.companyId, "rillet", metadata);
  const mapped = await upsertAccountMappings(f.db, {
    companyId: f.companyId,
    integration: "rillet",
    userId: USER,
    mappings: [
      {
        accountId: f.account("sales"),
        externalId: "rillet-sales",
        externalCode: "4000",
        externalName: "Sales"
      },
      {
        accountId: f.account("receivables"),
        externalId: "rillet-ar",
        externalCode: "1200",
        externalName: "Receivables"
      }
    ]
  });
  expect(mapped.error).toBeNull();
  return metadata;
}

function provider(f: Company, metadata: { credentials: unknown }) {
  return new RilletProvider({
    companyId: f.companyId,
    credentials: metadata.credentials as never,
    syncConfig: DEFAULT_SYNC_CONFIG
  });
}

/** Ordinary delivery: enqueue the invoice, drain the company's queue. */
async function deliver(
  f: Company,
  client: NonNullable<Parameters<typeof enqueueSyncOperation>[0]>,
  metadata: Awaited<ReturnType<typeof connectRillet>>,
  invoiceId: string
) {
  const enqueued = await enqueueSyncOperation(client, {
    companyId: f.companyId,
    integration: "rillet",
    entityType: "invoice",
    entityId: invoiceId,
    direction: "push-to-accounting",
    trigger: "posting",
    idempotencyKey: `invoice:${invoiceId}:${crypto.randomUUID()}`,
    createdBy: USER
  });
  if (!enqueued.data) throw new Error(enqueued.error ?? "enqueue skipped");
  await drain(f, client, metadata);
  return enqueued.data.id;
}

function drain(
  f: Company,
  client: NonNullable<Parameters<typeof enqueueSyncOperation>[0]>,
  metadata: Awaited<ReturnType<typeof connectRillet>>
) {
  return drainSyncOperations({
    client,
    database: f.db,
    companyId: f.companyId,
    integration: "rillet",
    provider: provider(f, metadata),
    integrationMetadata: metadata
  });
}

async function operation(
  f: Company,
  client: NonNullable<Parameters<typeof enqueueSyncOperation>[0]>,
  id: string
) {
  const { data } = await getSyncOperationsByIds(client, {
    companyId: f.companyId,
    ids: [id]
  });
  return data[0];
}

const STANDALONE = {
  REVENUE: { mandatory: false, display: "STANDALONE" },
  EXPENSES: { mandatory: false, display: "STANDALONE" }
};

/** The `fields` of each merchandise item, keyed by its description order. */
function itemFields(body: unknown) {
  return (
    body as { items: Array<{ description: string; fields?: unknown }> }
  ).items.map((item) => item.fields ?? null);
}

test("a mixed invoice sends each merchandise item the rep its order had when the draft was made", async ({
  company: f,
  client
}) => {
  await setUp(f);
  const avery = await person(f, "Avery", "Sandbox");
  const blake = await person(f, "Blake", "Sample");
  const poster = await person(f, "Pat", "Poster");
  const fromAvery = await order(f, "a", avery, { price: 100 });
  const fromBlake = await order(f, "b", blake, { price: 70 });
  const blank = await order(f, "c", null, { price: 30 });

  // The order-to-invoice and shipment-to-invoice conversions.
  const invoiceId = await invoiceFromOrder(f, client, fromAvery);
  await combine(f, invoiceId, await invoiceFromShipment(f, client, fromBlake));
  await combine(f, invoiceId, await invoiceFromOrder(f, client, blank));

  // After the draft: the orders change hands, and a rep is renamed.
  await setRep(f, fromAvery, blake);
  await setRep(f, fromBlake, null);
  await setRep(f, blank, avery);
  await rename(f, avery, "Avery", "Renamed");
  await post(f, invoiceId, poster);

  expect(
    (await lines(f, invoiceId)).map(({ salesPersonCapturedAt, ...line }) => ({
      ...line,
      captured: salesPersonCapturedAt !== null
    }))
  ).toEqual([
    {
      salesOrderId: fromAvery,
      salesOrderLineId: `${fromAvery}-line`,
      salesPersonId: avery,
      salesPersonName: "Avery Sandbox",
      captured: true
    },
    {
      salesOrderId: fromBlake,
      salesOrderLineId: `${fromBlake}-line`,
      salesPersonId: blake,
      salesPersonName: "Blake Sample",
      captured: true
    },
    {
      salesOrderId: blank,
      salesOrderLineId: `${blank}-line`,
      salesPersonId: null,
      salesPersonName: null,
      captured: true
    }
  ]);

  rillet.org("key-a").fields = [
    {
      id: "field-rep-a",
      name: "Sales Rep",
      settings: STANDALONE,
      values: [
        { id: "value-avery", name: "Avery Sandbox", deactivated: false },
        {
          id: "value-avery-renamed",
          name: "Avery Renamed",
          deactivated: false
        },
        { id: "value-blake", name: "Blake Sample", deactivated: false }
      ]
    }
  ];
  const metadata = await connectRillet(f, client, "key-a", {
    fieldId: "field-rep-a",
    fieldName: "Sales Rep"
  });
  const id = await deliver(f, client!, metadata, invoiceId);
  expect(await operation(f, client!, id)).toMatchObject({
    status: "Completed"
  });

  const [create] = rillet.invoiceCreates("key-a");
  // Items follow the invoice lines (by id), one merchandise item each.
  const byAmount = new Map(
    (
      create!.body as {
        items: Array<{
          total_amount: { amount: string };
          fields?: Array<{ field_id: string; field_value_id: string }>;
        }>;
      }
    ).items.map((item) => [item.total_amount.amount, item.fields ?? null])
  );
  expect(Object.fromEntries(byAmount)).toEqual({
    "200.00": [{ field_id: "field-rep-a", field_value_id: "value-avery" }],
    "140.00": [{ field_id: "field-rep-a", field_value_id: "value-blake" }],
    "60.00": null
  });

  // Read back by the invoice's company-scoped reference and remote id.
  const mapping = await f.db
    .selectFrom("externalIntegrationMapping")
    .select("externalId")
    .where("companyId", "=", f.companyId)
    .where("integration", "=", "rillet")
    .where("entityType", "=", "invoice")
    .where("entityId", "=", invoiceId)
    .executeTakeFirstOrThrow();
  expect(mapping.externalId).toMatch(/^invoices-/);
  const remote = await provider(f, metadata).getInvoice(mapping.externalId!);
  expect(remote).toMatchObject({
    id: mapping.externalId,
    external_references: expect.arrayContaining([
      expect.objectContaining({ id: invoiceId }),
      expect.objectContaining({ id: f.companyId })
    ])
  });
  expect(itemFields(remote)).toEqual(itemFields(create!.body));
  // No Field or value was created in Rillet.
  expect(rillet.mutations.filter((m) => m.path.startsWith("/fields"))).toEqual(
    []
  );
});

test("posting gives an uncaptured legacy line its order's rep once, and leaves a deliberately blank line blank", async ({
  company: f,
  client
}) => {
  await setUp(f);
  const avery = await person(f, "Avery", "Sandbox");
  const blake = await person(f, "Blake", "Sample");
  const legacyOrder = await order(f, "legacy", avery);
  const clearedOrder = await order(f, "cleared", null);
  // A draft from before capture existed: the shipment conversion's line,
  // as the migration leaves it.
  const invoiceId = await invoiceFromShipment(f, client, legacyOrder);
  await seed(f, (trx) =>
    trx
      .updateTable("salesInvoiceLine")
      .set({
        salesPersonId: null,
        salesPersonName: null,
        salesPersonCapturedAt: null
      })
      .where("invoiceId", "=", invoiceId)
      .where("companyId", "=", f.companyId)
      .execute()
  );
  // A new line whose order had no rep: deliberately blank. Its order gets a
  // rep afterwards, which the line must not take.
  await combine(f, invoiceId, await invoiceFromOrder(f, client, clearedOrder));
  await setRep(f, clearedOrder, blake);

  await post(f, invoiceId, USER);
  const posted = await lines(f, invoiceId);
  expect(
    posted.map(({ salesOrderId, salesPersonId, salesPersonName }) => ({
      salesOrderId,
      salesPersonId,
      salesPersonName
    }))
  ).toEqual([
    { salesOrderId: clearedOrder, salesPersonId: null, salesPersonName: null },
    {
      salesOrderId: legacyOrder,
      salesPersonId: avery,
      salesPersonName: "Avery Sandbox"
    }
  ]);
  expect(posted.every((line) => line.salesPersonCapturedAt !== null)).toBe(
    true
  );

  // Replayed later, after the order changed hands, nothing moves.
  await setRep(f, legacyOrder, blake);
  const replayed = await f.db.transaction().execute((trx) =>
    captureUncapturedSalesInvoiceLineSalesPersons(trx, {
      companyId: f.companyId,
      invoiceId,
      capturedAt: "2030-01-01T00:00:00.000Z"
    })
  );
  expect(replayed).toBe(0);
  expect(await lines(f, invoiceId)).toEqual(posted);
});

test("each company's chosen field wins over an Employee dimension mapping, and a held invoice goes out once after finance's fix", async ({
  company,
  otherCompany,
  client
}) => {
  for (const [f, key, fieldId] of [
    [company, "key-1", "field-1"],
    [otherCompany, "key-2", "field-2"]
  ] as const) {
    await setUp(f);
    const avery = await person(f, "Avery", "Sandbox");
    const invoiceId = await invoiceFromOrder(
      f,
      client,
      await order(f, "x", avery)
    );
    await post(f, invoiceId, USER);

    rillet.org(key).fields = [
      {
        id: "field-employee",
        name: "Employee",
        settings: STANDALONE,
        values: [
          {
            id: "value-employee-avery",
            name: "Avery Sandbox",
            deactivated: false
          }
        ]
      },
      {
        id: fieldId,
        name: "Sales Rep",
        settings: STANDALONE,
        values: [
          { id: `${fieldId}-avery`, name: "Avery Sandbox", deactivated: true }
        ]
      }
    ];
    const metadata = await connectRillet(f, client, key, {
      fieldId,
      fieldName: "Sales Rep"
    });
    // A competing Employee dimension already mapped to another Field.
    const dimensionId = `${f.prefix}-employee-dimension`;
    await seed(f, (trx) =>
      trx
        .insertInto("dimension")
        .values({
          id: dimensionId,
          name: `${f.prefix} Employee`,
          entityType: "Employee",
          companyGroupId: f.groupId,
          createdBy: USER
        })
        .execute()
    );
    const competing = await upsertDimensionMapping(f.db, {
      companyId: f.companyId,
      integration: "rillet",
      dimensionId,
      externalId: "field-employee",
      externalName: "Employee"
    });
    expect(competing.error).toBeNull();

    // The rep's only value is deactivated: held before anything is written.
    const held = await deliver(f, client!, metadata, invoiceId);
    expect(await operation(f, client!, held)).toMatchObject({
      status: "Warning",
      errorCode: "SALES_REP_FIELD_UNRESOLVED"
    });
    expect(rillet.mutations.filter((m) => m.org === key)).toEqual([]);

    // Finance reactivates the value in Rillet and retries.
    rillet.org(key).fields[1]!.values[0]!.deactivated = false;
    const retried = await transitionOperation(client!, {
      id: held,
      companyId: f.companyId,
      to: "Pending",
      userId: USER
    });
    expect(retried.error).toBeNull();
    await drain(f, client!, metadata);
    await drain(f, client!, metadata);
    expect(await operation(f, client!, held)).toMatchObject({
      status: "Completed"
    });
    const creates = rillet.invoiceCreates(key);
    expect(creates).toHaveLength(1);
    expect(itemFields(creates[0]!.body)).toEqual([
      [{ field_id: fieldId, field_value_id: `${fieldId}-avery` }]
    ]);
    // The dimension mapping is untouched.
    const dimensionMappings = await f.db
      .selectFrom("externalIntegrationMapping")
      .select(["entityId", "externalId"])
      .where("companyId", "=", f.companyId)
      .where("integration", "=", "rillet")
      .where("entityType", "=", "dimension")
      .execute();
    expect(dimensionMappings).toEqual([
      { entityId: dimensionId, externalId: "field-employee" }
    ]);
  }
});

test("a company that has not chosen a field sends invoices without a rep and never reads Rillet's fields", async ({
  company: f,
  client
}) => {
  await setUp(f);
  const avery = await person(f, "Avery", "Sandbox");
  const invoiceId = await invoiceFromOrder(
    f,
    client,
    await order(f, "n", avery)
  );
  await post(f, invoiceId, USER);
  const metadata = await connectRillet(f, client, "key-n");
  const id = await deliver(f, client!, metadata, invoiceId);
  expect(await operation(f, client!, id)).toMatchObject({
    status: "Completed"
  });
  const [create] = rillet.invoiceCreates("key-n");
  expect(itemFields(create!.body)).toEqual([null]);
  expect(rillet.reads.filter((read) => read.path === "/fields")).toEqual([]);
});

test("finance can choose only a revenue pick list of the connected Rillet organization, and clearing it keeps the other settings", async ({
  company: f,
  client
}) => {
  rillet.org("key-s").fields = [
    {
      id: "field-expense",
      name: "Department",
      settings: { EXPENSES: { mandatory: false, display: "STANDALONE" } },
      values: []
    },
    {
      id: "field-tag",
      name: "Tags",
      settings: { REVENUE: { mandatory: false, display: "FREE_TAG" } },
      values: []
    },
    {
      id: "field-rep",
      name: "Sales Rep",
      settings: STANDALONE,
      values: [{ id: "value-avery", name: "Avery Sandbox", deactivated: false }]
    }
  ];
  await connectRillet(f, client, "key-s");
  const finance = callersOf(f, client).system();
  const settings = async () =>
    (
      await f.db
        .selectFrom("companyIntegration")
        .select("metadata")
        .where("id", "=", "rillet")
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow()
    ).metadata as { settings: Record<string, unknown> };

  const offered = unwrap(await getSalesRepFieldSettings(finance, {}));
  expect(offered.fields.map(({ id, issues }) => ({ id, issues }))).toEqual([
    { id: "field-expense", issues: ["FIELD_NOT_REVENUE"] },
    { id: "field-tag", issues: ["FIELD_NOT_PICK_LIST"] },
    { id: "field-rep", issues: [] }
  ]);
  expect(offered.selection).toBeNull();

  for (const fieldId of ["field-expense", "field-tag", "field-gone"]) {
    const refused = await updateSalesRepField(finance, {
      integrationId: "rillet",
      fieldId
    });
    expect(refused).toBeRefused({ category: "rule" });
  }
  expect((await settings()).settings.salesRepField).toBeUndefined();

  unwrap(
    await updateSalesRepField(finance, {
      integrationId: "rillet",
      fieldId: "field-rep"
    })
  );
  const chosen = (await settings()).settings;
  expect(chosen).toMatchObject({
    syncEnabled: true,
    postingSync: { families: { ar: "documents", ap: "documents" } },
    salesRepField: {
      fieldId: "field-rep",
      fieldName: "Sales Rep",
      connection: { environment: "sandbox", subsidiaryId: null }
    }
  });

  unwrap(
    await updateSalesRepField(finance, {
      integrationId: "rillet",
      fieldId: null
    })
  );
  const { salesRepField: _cleared, ...rest } = chosen;
  expect((await settings()).settings).toEqual(rest);
  // Choosing reads Rillet and writes nothing to it.
  expect(rillet.mutations).toEqual([]);
});

/** Holds the next GET /fields until `release` resolves; `entered` resolves
 *  when it arrives. Later reads pass. Restores fetch when done. */
function pauseFieldsRead() {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const stubbed = globalThis.fetch;
  let paused = false;
  globalThis.fetch = async (input, init) => {
    if (!paused && String(input).endsWith("/fields")) {
      paused = true;
      entered.resolve();
      await release.promise;
    }
    return stubbed(input, init);
  };
  return {
    entered: entered.promise,
    release: () => release.resolve(),
    restore: () => {
      release.resolve();
      globalThis.fetch = stubbed;
    }
  };
}

test("a field choice keeps a setting another operator changed while Rillet was read, and is refused if the connection changed", async ({
  company: f,
  client
}) => {
  rillet.org("key-c").fields = [
    {
      id: "field-rep",
      name: "Sales Rep",
      settings: STANDALONE,
      values: [{ id: "value-avery", name: "Avery Sandbox", deactivated: false }]
    }
  ];
  await connectRillet(f, client, "key-c");
  const finance = callersOf(f, client).system();
  const stored = async () =>
    (
      await f.db
        .selectFrom("companyIntegration")
        .select("metadata")
        .where("id", "=", "rillet")
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow()
    ).metadata as {
      credentials: Record<string, unknown>;
      settings: Record<string, unknown>;
    };

  // Sync is turned off while the save waits on Rillet's field list.
  const first = pauseFieldsRead();
  try {
    const saving = updateSalesRepField(finance, {
      integrationId: "rillet",
      fieldId: "field-rep"
    });
    await first.entered;
    unwrap(
      await setIntegrationSyncEnabled(finance, {
        integrationId: "rillet",
        syncEnabled: false
      })
    );
    first.release();
    unwrap(await saving);
  } finally {
    first.restore();
  }
  expect((await stored()).settings).toMatchObject({
    syncEnabled: false,
    postingSync: { families: { ar: "documents", ap: "documents" } },
    salesRepField: {
      fieldId: "field-rep",
      connection: { environment: "sandbox", subsidiaryId: null }
    }
  });

  // The connection moves to production while a new choice is checked
  // against the sandbox organization: the sandbox choice is not saved.
  const second = pauseFieldsRead();
  try {
    const saving = updateSalesRepField(finance, {
      integrationId: "rillet",
      fieldId: "field-rep"
    });
    await second.entered;
    await seed(f, (trx) =>
      trx
        .updateTable("companyIntegration")
        .set({
          metadata: sql`jsonb_set(metadata::jsonb, '{credentials,environment}', '"production"')::json`
        })
        .where("id", "=", "rillet")
        .where("companyId", "=", f.companyId)
        .execute()
    );
    second.release();
    const refused = await saving;
    expect(refused).toBeRefused({ category: "conflict" });
  } finally {
    second.restore();
  }
  const after = await stored();
  expect(after.credentials.environment).toBe("production");
  expect(after.settings.salesRepField).toMatchObject({
    connection: { environment: "sandbox" }
  });
  expect(after.settings.syncEnabled).toBe(false);
});

test("a value finance deactivates during one ordinary drain holds the invoices not yet sent, and the retry sends each invoice once", async ({
  company: f,
  client
}) => {
  await setUp(f);
  const avery = await person(f, "Avery", "Sandbox");
  rillet.org("key-d").fields = [
    {
      id: "field-rep",
      name: "Sales Rep",
      settings: STANDALONE,
      values: [{ id: "value-avery", name: "Avery Sandbox", deactivated: false }]
    }
  ];
  const metadata = await connectRillet(f, client, "key-d", {
    fieldId: "field-rep",
    fieldName: "Sales Rep"
  });
  const invoiceIds: string[] = [];
  for (const key of ["one", "two"]) {
    const invoiceId = await invoiceFromOrder(
      f,
      client,
      await order(f, key, avery)
    );
    await post(f, invoiceId, USER);
    invoiceIds.push(invoiceId);
  }
  // The ordinary reconciler enqueues both posted invoices.
  const reconciled = await reconcileEntities({
    topology: await loadIntegrationTopology(client!, f.companyId),
    client: client!,
    database: f.db,
    companyId: f.companyId,
    providerId: "rillet",
    integrationMetadata: metadata,
    createdBy: USER,
    scope: "sales-rep-drain",
    refs: invoiceIds.map((entityId) => ({
      entityId,
      entityType: "invoice" as const
    }))
  });
  expect(reconciled.enqueued).toBe(2);

  // Finance deactivates the value right after the first invoice is created.
  const handle = rillet.handle.bind(rillet);
  rillet.handle = (key, method, path, init) => {
    const response = handle(key, method, path, init);
    if (method === "POST" && path === "/invoices")
      rillet.org(key).fields[0]!.values[0]!.deactivated = true;
    return response;
  };
  try {
    await drain(f, client!, metadata);
  } finally {
    rillet.handle = handle;
  }
  const operations = () =>
    f.db
      .selectFrom("accountingSyncOperation")
      .select(["id", "entityId", "status", "errorCode"])
      .where("companyId", "=", f.companyId)
      .where("entityType", "=", "invoice")
      .execute();
  const afterDrain = await operations();
  expect(afterDrain.map((op) => op.status).sort()).toEqual([
    "Completed",
    "Warning"
  ]);
  const held = afterDrain.find((op) => op.status === "Warning")!;
  expect(held.errorCode).toBe("SALES_REP_FIELD_UNRESOLVED");
  expect(rillet.invoiceCreates("key-d")).toHaveLength(1);
  // The field list was read for each invoice, not once for the drain.
  expect(rillet.reads.filter((r) => r.path === "/fields")).toHaveLength(2);

  // Finance reactivates the value and retries; two drains send it once.
  rillet.org("key-d").fields[0]!.values[0]!.deactivated = false;
  const retried = await transitionOperation(client!, {
    id: held.id,
    companyId: f.companyId,
    to: "Pending",
    userId: USER
  });
  expect(retried.error).toBeNull();
  await drain(f, client!, metadata);
  await drain(f, client!, metadata);
  expect((await operations()).map((op) => op.status)).toEqual([
    "Completed",
    "Completed"
  ]);
  const creates = rillet.invoiceCreates("key-d");
  expect(creates).toHaveLength(2);
  const remote = [...rillet.org("key-d").records.keys()].filter((key) =>
    key.startsWith("invoices/")
  );
  expect(remote).toHaveLength(2);
  for (const invoiceId of invoiceIds) {
    const mappings = await f.db
      .selectFrom("externalIntegrationMapping")
      .select("externalId")
      .where("companyId", "=", f.companyId)
      .where("integration", "=", "rillet")
      .where("entityType", "=", "invoice")
      .where("entityId", "=", invoiceId)
      .execute();
    expect(mappings).toHaveLength(1);
  }
  for (const create of creates)
    expect(itemFields(create.body)).toEqual([
      [{ field_id: "field-rep", field_value_id: "value-avery" }]
    ]);
});

test("a legacy line linked only by its source order line takes that order's rep once; a captured blank stays blank", async ({
  company: f,
  client
}) => {
  await setUp(f);
  const avery = await person(f, "Avery", "Sandbox");
  const blake = await person(f, "Blake", "Sample");
  const legacyOrder = await order(f, "line-only", avery);
  const clearedOrder = await order(f, "line-cleared", null);
  const invoiceId = await invoiceFromOrder(f, client, legacyOrder);
  // A pre-deployment line that kept its source order line but not the
  // order id.
  await seed(f, (trx) =>
    trx
      .updateTable("salesInvoiceLine")
      .set({
        salesPersonId: null,
        salesPersonName: null,
        salesPersonCapturedAt: null,
        salesOrderId: null
      })
      .where("invoiceId", "=", invoiceId)
      .where("companyId", "=", f.companyId)
      .execute()
  );
  await combine(f, invoiceId, await invoiceFromOrder(f, client, clearedOrder));
  await setRep(f, clearedOrder, blake);

  await post(f, invoiceId, USER);
  const bySourceLine = async () =>
    Object.fromEntries(
      (await lines(f, invoiceId)).map((line) => [
        line.salesOrderLineId,
        {
          salesPersonId: line.salesPersonId,
          salesPersonName: line.salesPersonName,
          capturedAt: line.salesPersonCapturedAt
        }
      ])
    );
  const posted = await bySourceLine();
  expect(posted).toEqual({
    [`${legacyOrder}-line`]: {
      salesPersonId: avery,
      salesPersonName: "Avery Sandbox",
      capturedAt: expect.anything()
    },
    [`${clearedOrder}-line`]: {
      salesPersonId: null,
      salesPersonName: null,
      capturedAt: expect.anything()
    }
  });

  await setRep(f, legacyOrder, blake);
  const replayed = await f.db.transaction().execute((trx) =>
    captureUncapturedSalesInvoiceLineSalesPersons(trx, {
      companyId: f.companyId,
      invoiceId,
      capturedAt: "2030-01-01T00:00:00.000Z"
    })
  );
  expect(replayed).toBe(0);
  expect(await bySourceLine()).toEqual(posted);
});

test("only lines that send a merchandise item decide the rep: a $0 line with no value is ignored, a billable one holds the invoice", async ({
  company: f,
  client
}) => {
  await setUp(f);
  const avery = await person(f, "Avery", "Sandbox");
  const unlisted = await person(f, "Unlisted", "Rep");
  rillet.org("key-z").fields = [
    {
      id: "field-rep",
      name: "Sales Rep",
      settings: STANDALONE,
      values: [{ id: "value-avery", name: "Avery Sandbox", deactivated: false }]
    }
  ];
  const metadata = await connectRillet(f, client, "key-z", {
    fieldId: "field-rep",
    fieldName: "Sales Rep"
  });

  // $200 sold by Avery, plus a $0 line by a rep Rillet has no value for.
  const withFreeLine = await invoiceFromOrder(
    f,
    client,
    await order(f, "billed", avery)
  );
  await combine(
    f,
    withFreeLine,
    await invoiceFromOrder(
      f,
      client,
      await order(f, "free", unlisted, { price: 0 })
    )
  );
  await post(f, withFreeLine, USER);
  const sent = await deliver(f, client!, metadata, withFreeLine);
  expect(await operation(f, client!, sent)).toMatchObject({
    status: "Completed"
  });
  const [create] = rillet.invoiceCreates("key-z");
  expect(
    (
      create!.body as {
        items: Array<{ total_amount: { amount: string }; fields?: unknown }>;
      }
    ).items.map((item) => [item.total_amount.amount, item.fields ?? null])
  ).toEqual([
    ["200.00", [{ field_id: "field-rep", field_value_id: "value-avery" }]]
  ]);

  // The same rep on a billable line: its missing value holds the invoice.
  const withBilledLine = await invoiceFromOrder(
    f,
    client,
    await order(f, "billed-2", avery)
  );
  await combine(
    f,
    withBilledLine,
    await invoiceFromOrder(
      f,
      client,
      await order(f, "paid", unlisted, { price: 50 })
    )
  );
  await post(f, withBilledLine, USER);
  const writes = rillet.mutations.length;
  const heldId = await deliver(f, client!, metadata, withBilledLine);
  expect(await operation(f, client!, heldId)).toMatchObject({
    status: "Warning",
    errorCode: "SALES_REP_FIELD_UNRESOLVED"
  });
  expect(rillet.mutations).toHaveLength(writes);
});

/** The Rillet integration's stored settings. */
async function storedSettings(f: Company) {
  const row = await f.db
    .selectFrom("companyIntegration")
    .select("metadata")
    .where("id", "=", "rillet")
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return (row.metadata as { settings: Record<string, unknown> }).settings;
}

/** A Dimensions save whose metadata write waits for `meanwhile`: it read the
 *  settings before `meanwhile` ran, and writes after. */
async function dimensionsSaveAround(
  f: Company,
  onUnmappedDimensionValue: "warn" | "drop",
  meanwhile: () => Promise<void>
) {
  let ran = false;
  const client = clientRefusing(async (request) => {
    if (
      !ran &&
      request.path === "companyIntegration" &&
      request.method === "POST"
    ) {
      ran = true;
      await meanwhile();
    }
    return false;
  });
  unwrap(
    await updateDimensionSync(callersOf(f, client).system(), {
      integrationId: "rillet",
      slots: [],
      onUnmappedDimensionValue
    })
  );
  expect(ran).toBe(true);
}

/** The delivered invoice, read back by its mapping's remote id. */
async function readBack(
  f: Company,
  metadata: Awaited<ReturnType<typeof connectRillet>>,
  invoiceId: string
) {
  const mapping = await f.db
    .selectFrom("externalIntegrationMapping")
    .select("externalId")
    .where("companyId", "=", f.companyId)
    .where("integration", "=", "rillet")
    .where("entityType", "=", "invoice")
    .where("entityId", "=", invoiceId)
    .executeTakeFirstOrThrow();
  return provider(f, metadata).getInvoice(mapping.externalId!);
}

test("a Dimensions save racing finance's field choice keeps both, in either order, and the invoice carries the chosen IDs", async ({
  company: f,
  client
}) => {
  await setUp(f);
  const avery = await person(f, "Avery", "Sandbox");
  const invoiceId = await invoiceFromOrder(
    f,
    client,
    await order(f, "race", avery)
  );
  await post(f, invoiceId, USER);
  rillet.org("key-r").fields = ["1", "2"].map((n) => ({
    id: `field-rep-${n}`,
    name: `Sales Rep ${n}`,
    settings: STANDALONE,
    values: [
      { id: `value-avery-${n}`, name: "Avery Sandbox", deactivated: false }
    ]
  }));
  const metadata = await connectRillet(f, client, "key-r");
  const finance = callersOf(f, client).system();

  // Finance chooses while a Dimensions save is between its read and write.
  await dimensionsSaveAround(f, "warn", async () => {
    unwrap(
      await updateSalesRepField(finance, {
        integrationId: "rillet",
        fieldId: "field-rep-1"
      })
    );
    expect(
      unwrap(await getSalesRepFieldSettings(finance, {})).selection?.fieldId
    ).toBe("field-rep-1");
  });
  expect(await storedSettings(f)).toMatchObject({
    postingSync: { dimensionSlots: [], onUnmappedDimensionValue: "warn" },
    salesRepField: { fieldId: "field-rep-1" }
  });

  // A Dimensions save runs whole while finance's choice waits on Rillet.
  const paused = pauseFieldsRead();
  try {
    const saving = updateSalesRepField(finance, {
      integrationId: "rillet",
      fieldId: "field-rep-2"
    });
    await paused.entered;
    unwrap(
      await updateDimensionSync(finance, {
        integrationId: "rillet",
        slots: [],
        onUnmappedDimensionValue: "drop"
      })
    );
    paused.release();
    unwrap(await saving);
  } finally {
    paused.restore();
  }
  expect(await storedSettings(f)).toMatchObject({
    postingSync: { dimensionSlots: [], onUnmappedDimensionValue: "drop" },
    salesRepField: { fieldId: "field-rep-2" }
  });

  const sent = await deliver(f, client!, metadata, invoiceId);
  expect(await operation(f, client!, sent)).toMatchObject({
    status: "Completed"
  });
  expect(rillet.invoiceCreates("key-r")).toHaveLength(1);
  expect(itemFields(await readBack(f, metadata, invoiceId))).toEqual([
    [{ field_id: "field-rep-2", field_value_id: "value-avery-2" }]
  ]);
});

test("a Dimensions save that read finance's choice before it was cleared does not bring it back", async ({
  company: f,
  client
}) => {
  await setUp(f);
  const avery = await person(f, "Avery", "Sandbox");
  const invoiceId = await invoiceFromOrder(
    f,
    client,
    await order(f, "cleared-race", avery)
  );
  await post(f, invoiceId, USER);
  rillet.org("key-x").fields = [
    {
      id: "field-rep",
      name: "Sales Rep",
      settings: STANDALONE,
      values: [{ id: "value-avery", name: "Avery Sandbox", deactivated: false }]
    }
  ];
  const metadata = await connectRillet(f, client, "key-x", {
    fieldId: "field-rep",
    fieldName: "Sales Rep"
  });
  const finance = callersOf(f, client).system();

  await dimensionsSaveAround(f, "warn", async () => {
    unwrap(
      await updateSalesRepField(finance, {
        integrationId: "rillet",
        fieldId: null
      })
    );
  });
  const settings = await storedSettings(f);
  expect(settings).toMatchObject({
    postingSync: { onUnmappedDimensionValue: "warn" }
  });
  expect(settings).not.toHaveProperty("salesRepField");

  // Opted out: the invoice goes without a rep and delivery reads no Fields.
  const readsBefore = rillet.reads.length;
  const sent = await deliver(f, client!, metadata, invoiceId);
  expect(await operation(f, client!, sent)).toMatchObject({
    status: "Completed"
  });
  expect(itemFields(await readBack(f, metadata, invoiceId))).toEqual([null]);
  expect(
    rillet.reads.slice(readsBefore).filter((r) => r.path === "/fields")
  ).toEqual([]);
});
