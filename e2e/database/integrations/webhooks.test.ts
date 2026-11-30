// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Inbound webhooks: who may wake a company's sync, and what they wake. The
// integration rows and their vaulted secrets are the database's; the providers
// are the only thing answered here.
import { createHmac } from "node:crypto";
import { persistIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import {
  recordedLogs,
  recordLogs
} from "@packages/logger/src/log-test-fixture";
import { afterEach, describe, vi } from "vitest";
import {
  createCompany,
  type Company,
  createWorkCenter
} from "../../helpers/company";
import type { Db } from "../../helpers/database";
import { receivedEvents, refusingEvents } from "../../helpers/inngest-receiver";
import { localServiceRoleClient } from "../../helpers/supabase";
import { expect, test } from "../../helpers/test";

// `@carbon/env` reads it as it loads.
vi.hoisted(() => vi.stubEnv("XERO_WEBHOOK_SECRET", "xero-webhook-key"));

const { action: jira } = await import("~/routes/api+/webhook.jira.$companyId");
const { action: linear } =
  await import("~/routes/api+/webhook.linear.$companyId");
const { action: paperless } =
  await import("~/routes/api+/webhook.paperless-parts.$companyId");
const { action: quickbooks } =
  await import("~/routes/api+/webhook.quickbooks.$companyId");
const { action: ramp } = await import("~/routes/api+/webhook.ramp.$companyId");
const { action: sense } =
  await import("~/routes/api+/webhook.sense.$companyId");
const { action: xero } = await import("~/routes/api+/webhook.xero");

/** Any webhook route's action: each answers its own body. */
type Action = (args: never) => Promise<unknown>;
type Headers = Record<string, string | undefined>;

const SECRET = "00112233445566778899aabbccddeeff";
const REFUSED = { init: { status: 401 } };

/** Installs `integration` afresh for the company. */
async function install(
  company: Company,
  integration: string,
  metadata: Record<string, unknown>
) {
  await company.db
    .deleteFrom("companyIntegration")
    .where("id", "=", integration)
    .where("companyId", "=", company.companyId)
    .execute();
  await company.db
    .insertInto("companyIntegration")
    .values({
      id: integration,
      companyId: company.companyId,
      metadata: JSON.stringify({}),
      active: true
    })
    .execute();
  await persistIntegrationSecrets(
    localServiceRoleClient(),
    company.companyId,
    integration,
    metadata
  );
}

/** A company with an integration installed, and the secrets it holds. */
async function createInstalled(
  db: Db,
  integration: string,
  metadata: (company: Company) => Record<string, unknown>
) {
  const company = await createCompany(db);
  await install(company, integration, metadata(company));
  return company;
}

const setIntegration = (
  company: Company,
  integration: string,
  set: { active?: boolean; secretRef?: string | null }
) =>
  company.db
    .updateTable("companyIntegration")
    .set(set)
    .where("id", "=", integration)
    .where("companyId", "=", company.companyId)
    .execute();

const deliver = async (
  action: Action,
  company: Company,
  body: string,
  headers: Headers = {},
  query = ""
) =>
  action({
    request: new Request(
      `http://localhost/api/webhook/${company.companyId}${query}`,
      {
        method: "POST",
        body,
        headers: Object.fromEntries(
          Object.entries(headers).filter(([, value]) => value !== undefined)
        ) as Record<string, string>
      }
    ),
    params: { companyId: company.companyId },
    context: {}
  } as unknown as Parameters<Action>[0]);

const hmac = (
  body: string,
  encoding: "hex" | "base64",
  secret: string | Buffer = SECRET
) => createHmac("sha256", secret).update(body).digest(encoding);

/** What the deliveries queued for the company, without their event names. */
const queued = async (company: Company) =>
  (await receivedEvents({ companyId: company.companyId })).map(
    ({ name, data }) => ({
      name,
      ...data
    })
  );

/** Answers a provider's API; everything else is the local stack's. */
function answering(
  host: string,
  answer: (path: string, init?: RequestInit) => unknown
) {
  const real = globalThis.fetch;
  const calls: { path: string; body: unknown }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (["localhost", "127.0.0.1"].includes(url.hostname))
      return real(input, init);
    if (url.hostname !== host) throw new Error(`Unexpected call to ${url}`);
    calls.push({
      path: url.pathname,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined
    });
    return Response.json(answer(url.pathname, init));
  });
  return calls;
}
afterEach(() => {
  vi.restoreAllMocks();
});

describe("Jira", () => {
  const body = JSON.stringify({
    timestamp: 1_790_000_000_000,
    webhookEvent: "jira:issue_updated",
    issue: { id: "10001", key: "QA-1", fields: { summary: "Fix the fixture" } }
  });
  const sign = (payload: string, secret = SECRET) =>
    `sha256=${hmac(payload, "hex", secret)}`;
  const signed = () => ({
    credentials: { accessToken: "at", refreshToken: "rt" },
    webhookSigningSecret: SECRET
  });

  test("syncs a signed delivery for the company it names, and refuses any other", async ({
    db
  }) => {
    const company = await createInstalled(db, "jira", signed);
    const other = await createInstalled(db, "jira", signed);
    for (const signature of [
      undefined,
      sign(body, "wrong-secret"),
      sign(body).slice("sha256=".length),
      sign(body).replace("sha256=", "sha1="),
      "sha256=",
      `${sign(body)}zz`,
      sign(body.replace("QA-1", "QA-2"))
    ]) {
      expect(
        await deliver(jira, company, body, { "x-hub-signature": signature })
      ).toMatchObject(REFUSED);
    }
    expect(await queued(company)).toEqual([]);

    expect(
      await deliver(jira, company, body, { "x-hub-signature": sign(body) })
    ).toEqual({ success: true });
    expect(await queued(company)).toMatchObject([
      { name: "carbon/jira-sync", companyId: company.companyId }
    ]);
    expect(await queued(other)).toEqual([]);
  });

  test("fails closed when the vault cannot be read, and refuses an inactive integration", async ({
    db
  }) => {
    const company = await createInstalled(db, "jira", signed);
    const headers = { "x-hub-signature": sign(body) };
    await setIntegration(company, "jira", { secretRef: null });
    expect(await deliver(jira, company, body, headers)).toMatchObject({
      init: { status: 500 }
    });
    await setIntegration(company, "jira", { active: false });
    expect(await deliver(jira, company, body, headers)).toMatchObject({
      init: { status: 400 }
    });
    expect(await queued(company)).toEqual([]);
  });

  // Existing installs have no signing secret.
  test("syncs an unsigned delivery when no secret is stored", async ({
    db
  }) => {
    const company = await createInstalled(db, "jira", () => ({
      credentials: { accessToken: "at", refreshToken: "rt" }
    }));
    expect(await deliver(jira, company, body)).toEqual({ success: true });
    expect(await queued(company)).toHaveLength(1);
  });
});

describe("Linear", () => {
  const payload = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
      type: "Issue",
      action: "update",
      data: { id: "issue-1", assigneeId: "user-1" },
      webhookTimestamp: Date.now(),
      ...overrides
    });
  const signed = () => ({
    apiKey: "lin_api_key",
    webhookSigningSecret: SECRET
  });
  const post = (
    company: Company,
    body: string,
    signature = hmac(body, "hex")
  ) => deliver(linear, company, body, { "linear-signature": signature });

  test("syncs a fresh signed delivery for the company it names, and refuses any other", async ({
    db
  }) => {
    const company = await createInstalled(db, "linear", signed);
    const other = await createInstalled(db, "linear", signed);
    const body = payload();
    for (const signature of [
      hmac(body, "hex", "wrong-secret"),
      "not-a-signature",
      `${hmac(body, "hex")}zz`,
      hmac(body, "hex").slice(0, 32),
      hmac(body.replace("issue-1", "issue-2"), "hex")
    ]) {
      expect(await post(company, body, signature)).toMatchObject(REFUSED);
    }
    expect(await deliver(linear, company, body)).toMatchObject(REFUSED);
    // A replay, and a delivery that cannot say when it was sent.
    for (const webhookTimestamp of [
      Date.now() - 120_000,
      Date.now() + 120_000,
      undefined
    ]) {
      expect(await post(company, payload({ webhookTimestamp }))).toMatchObject(
        REFUSED
      );
    }
    expect(await queued(company)).toEqual([]);

    expect(await post(company, body)).toEqual({ success: true });
    expect(await queued(company)).toEqual([
      {
        name: "carbon/linear-sync",
        companyId: company.companyId,
        event: {
          type: "Issue",
          action: "update",
          data: { id: "issue-1", assigneeId: "user-1" }
        }
      }
    ]);
    expect(await queued(other)).toEqual([]);
  });

  test("fails closed when the vault cannot be read", async ({ db }) => {
    const company = await createInstalled(db, "linear", signed);
    await setIntegration(company, "linear", { secretRef: null });
    expect(await post(company, payload())).toMatchObject({
      init: { status: 500 }
    });
    expect(await queued(company)).toEqual([]);
  });

  test("with no stored secret, syncs an issue update and ignores other events", async ({
    db
  }) => {
    const company = await createInstalled(db, "linear", () => ({
      apiKey: "lin_api_key"
    }));
    for (const event of [
      { type: "Comment", action: "create", data: { id: "c-1" } },
      { type: "Attachment", action: "create", data: { id: "a-1" } },
      { type: "Issue", action: "create", data: { id: "issue-1" } }
    ]) {
      expect(await deliver(linear, company, payload(event))).toEqual({
        success: true,
        ignored: true
      });
    }
    expect(await queued(company)).toEqual([]);
    for (const overrides of [
      // Unsigned deliveries have no replay window.
      { webhookTimestamp: Date.now() - 3_600_000 },
      // Linear's unassigned issue.
      { data: { id: "issue-1", assigneeId: null } }
    ]) {
      expect(await deliver(linear, company, payload(overrides))).toEqual({
        success: true
      });
    }
    expect(await queued(company)).toHaveLength(2);
  });
});

describe("Sense", () => {
  const STATION = crypto.randomUUID();
  const statusChanged = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
      id: crypto.randomUUID(),
      type: "station.status_changed",
      data: { id: "event-1", device_id: STATION, status: "Idle" },
      ...overrides
    });
  const sign = (body: string) => `t=1,v1=${hmac(`1.${body}`, "hex")}`;
  const post = (company: Company, body: string, signature = sign(body)) =>
    deliver(sense, company, body, { "sense-signature": signature });
  const signed = () => ({ apiKey: "sense-key", webhookSigningSecret: SECRET });
  const mapStation = async (company: Company) => {
    await company.db
      .insertInto("workCenterDevice")
      .values({
        workCenterId: await createWorkCenter(company),
        integration: "sense",
        externalDeviceId: STATION,
        deviceName: "Station",
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
  };

  test("wakes the sync of a station the company maps, and no other", async ({
    db
  }) => {
    const company = await createInstalled(db, "sense", signed);
    const other = await createInstalled(db, "sense", signed);
    await mapStation(other);
    expect(await post(company, statusChanged())).toEqual({ success: true });
    expect(await queued(company)).toEqual([]);

    await mapStation(company);
    for (const body of [
      statusChanged({ test: true }),
      statusChanged({ data: { device_id: "another", status: "Idle" } }),
      JSON.stringify({ type: "site.updated", data: { site_id: "site-1" } })
    ]) {
      expect(await post(company, body)).toEqual({ success: true });
    }
    expect(await post(company, "not json")).toMatchObject({
      init: { status: 400 }
    });
    expect(await queued(company)).toEqual([]);

    // Sense retries a 500, so a change that was not queued is not lost.
    const unqueued = await refusingEvents(
      { companyId: company.companyId },
      () => post(company, statusChanged())
    );
    expect(unqueued).toMatchObject({ init: { status: 500 } });

    expect(await post(company, statusChanged())).toEqual({ success: true });
    expect(await queued(company)).toEqual([
      {
        name: "carbon/oee-device-sync",
        companyId: company.companyId,
        integrationId: "sense",
        externalDeviceId: STATION
      }
    ]);
    expect(await queued(other)).toEqual([]);
  });

  test("refuses a delivery it cannot verify, and answers 410 once uninstalled", async ({
    db
  }) => {
    const company = await createInstalled(db, "sense", signed);
    await mapStation(company);
    const body = statusChanged();
    expect(await deliver(sense, company, body)).toMatchObject(REFUSED);
    expect(await post(company, body, `t=1,v1=${"a".repeat(64)}`)).toMatchObject(
      REFUSED
    );
    await install(company, "sense", { apiKey: "sense-key" });
    expect(await post(company, body)).toMatchObject(REFUSED);
    await setIntegration(company, "sense", { active: false });
    expect(await post(company, body)).toMatchObject({ init: { status: 410 } });
    await company.db
      .deleteFrom("companyIntegration")
      .where("companyId", "=", company.companyId)
      .execute();
    expect(await post(company, body)).toMatchObject({ init: { status: 410 } });
    expect(await queued(company)).toEqual([]);
  });
});

describe("Paperless Parts", () => {
  const post = (company: Company, body: string, signedBody = body) =>
    deliver(paperless, company, body, {
      "Paperless-Parts-Signature": `t=1726070400,v1=${hmac(
        `1726070400.${signedBody}`,
        "hex",
        Buffer.from(SECRET, "hex")
      )}`
    });

  test("queues a delivery signed over its exact body, or over Paperless' normalized one", async ({
    db
  }) => {
    const company = await createInstalled(db, "paperless-parts", () => ({
      apiKey: "api-key",
      secretKey: SECRET
    }));
    const other = await createInstalled(db, "paperless-parts", () => ({
      apiKey: "api-key",
      secretKey: SECRET
    }));
    const body = '{"type":"quote.sent","data":{"quote_notes":"ASCII"}}';
    expect(await post(company, body, "{}")).toMatchObject(REFUSED);
    expect(
      await deliver(paperless, company, body, {
        "Paperless-Parts-Signature": "t=1726070400"
      })
    ).toMatchObject(REFUSED);
    expect(await deliver(paperless, company, body)).toMatchObject(REFUSED);
    expect(await queued(company)).toEqual([]);

    // Python escapes Unicode: the bytes differ from the parsed JSON's.
    const escaped =
      '{"type": "quote.sent", "data": {"quote_notes": "Caf\\u00e9"}}';
    expect(await post(company, escaped)).toEqual({ success: true });
    expect(
      await post(
        company,
        body,
        '{"type": "quote.sent", "data": {"quote_notes": "ASCII"}}'
      )
    ).toEqual({ success: true });
    const sent = {
      name: "carbon/paperless-parts",
      companyId: company.companyId,
      apiKey: "api-key"
    };
    expect(await queued(company)).toEqual([
      { ...sent, payload: JSON.parse(escaped) },
      { ...sent, payload: JSON.parse(body) }
    ]);
    expect(await queued(other)).toEqual([]);
  });
});

describe("Ramp", () => {
  const challenge = "ownership-challenge";
  const body = JSON.stringify({ challenge });
  const post = (
    company: Company,
    payload: string,
    secret = SECRET,
    query = ""
  ) =>
    deliver(
      ramp,
      company,
      payload,
      { "x-ramp-signature": hmac(payload, "base64", secret) },
      query
    );
  const credentials = {
    type: "oauth2",
    accessToken: "at",
    refreshToken: "rt",
    expiresAt: "2099-01-01T00:00:00Z"
  };
  const connected = () => ({
    credentials,
    webhookId: "webhook-1",
    webhookSecret: SECRET
  });
  const verified = {
    path: "/developer/v1/webhooks/webhook-1/verify",
    body: { challenge }
  };

  test("echoes and confirms a challenge only from a signed body", async ({
    db
  }) => {
    const company = await createInstalled(db, "ramp", connected);
    const calls = answering("api.ramp.com", () => ({}));
    for (const refused of [
      await deliver(ramp, company, body),
      await post(company, body, "wrong-secret")
    ]) {
      expect(refused).toMatchObject(REFUSED);
      expect(refused).not.toHaveProperty("challenge");
    }
    expect(
      await post(company, "{}", SECRET, `?challenge=${challenge}`)
    ).not.toHaveProperty("challenge");
    expect(calls).toEqual([]);

    expect(await post(company, body)).toEqual({ challenge });
    expect(await post(company, body, SECRET, "?challenge=attacker")).toEqual({
      challenge
    });
    expect(calls).toEqual([verified, verified]);
    expect(await queued(company)).toEqual([]);

    await install(company, "ramp", { credentials, webhookId: "webhook-1" });
    expect(await post(company, body)).toMatchObject(REFUSED);
    expect(calls).toHaveLength(2);
  });

  test("nudges the company's sync for a signed event", async ({ db }) => {
    const company = await createInstalled(db, "ramp", connected);
    const other = await createInstalled(db, "ramp", connected);
    const event = JSON.stringify({
      id: "evt-1",
      type: "transactions.cleared"
    });
    expect(await post(company, event, "wrong-secret")).toMatchObject(REFUSED);
    expect(await post(company, event)).toEqual({ success: true });
    expect(await queued(company)).toEqual([
      {
        name: "carbon/ramp-sync",
        companyId: company.companyId,
        reason: "webhook"
      }
    ]);
    await setIntegration(other, "ramp", { active: false });
    expect(await post(other, event)).toMatchObject({ init: { status: 404 } });
    expect(await queued(other)).toEqual([]);
  });

  // The endpoint is public: a caller must not choose what it logs, or how much.
  test("logs nothing the caller controls when it refuses a delivery", async ({
    db
  }) => {
    const company = await createInstalled(db, "ramp", connected);
    const warnings = () =>
      recordedLogs()
        .filter((record) => record.category.join(".").endsWith("webhook.ramp"))
        .map((record) => record.properties);
    recordLogs();
    await deliver(ramp, company, "{}", {
      "x-attacker-chosen": "a".repeat(2048)
    });
    expect(warnings()).toEqual([
      { companyId: company.companyId, reason: "no-signature-header" }
    ]);
    recordLogs();
    await post(company, "{}", "wrong-secret");
    expect(warnings()).toEqual([{ companyId: company.companyId }]);
  });
});

describe("QuickBooks Online", () => {
  const realm = (company: Company) => `${company.prefix}-realm`;
  const connected = (
    company: Company,
    extra: Record<string, unknown> = {}
  ) => ({
    credentials: {
      type: "oauth2",
      accessToken: "at",
      refreshToken: "rt",
      expiresAt: "2099-01-01T00:00:00Z",
      // The integration lookup also matches a stored tenant id.
      providerMetadata: {
        webhookVerifierToken: SECRET,
        realmId: realm(company),
        tenantId: realm(company)
      }
    },
    ...extra
  });
  const notification = (realmId: string, entities: [string, string][]) =>
    JSON.stringify({
      eventNotifications: [
        {
          realmId,
          dataChangeEvent: {
            entities: entities.map(([name, id]) => ({
              name,
              id,
              operation: "Update"
            }))
          }
        }
      ]
    });
  const post = (
    company: Company,
    body: string,
    signature = hmac(body, "base64")
  ) => deliver(quickbooks, company, body, { "intuit-signature": signature });
  const payments = (path: string) =>
    path.includes("/billpayment/")
      ? {
          BillPayment: {
            Id: "bp-1",
            TotalAmt: 500,
            Line: [
              { Amount: 500, LinkedTxn: [{ TxnId: "bill-9", TxnType: "Bill" }] }
            ]
          }
        }
      : {
          Payment: {
            Id: "pay-1",
            TotalAmt: 125,
            Line: [
              {
                Amount: 125,
                LinkedTxn: [{ TxnId: "inv-7", TxnType: "Invoice" }]
              }
            ]
          }
        };
  const IGNORED = { success: true, ignored: true };

  test("queues the payments of the company's own realm under their settled document", async ({
    db
  }) => {
    const company = await createInstalled(db, "quickbooks", connected);
    const other = await createInstalled(db, "quickbooks", connected);
    const calls = answering("quickbooks.api.intuit.com", payments);
    const body = notification(realm(company), [
      ["BillPayment", "bp-1"],
      ["Payment", "pay-1"],
      ["Vendor", "v-1"]
    ]);
    expect(await post(company, body)).toEqual({ success: true });
    expect(await queued(company)).toMatchObject([
      {
        name: "carbon/sync-external-accounting",
        companyId: company.companyId,
        provider: "quickbooks",
        syncType: "webhook",
        syncDirection: "pull-from-accounting",
        entities: [
          {
            entityType: "payment",
            entityId: "bill:bill-9:bp-1",
            operation: "update"
          },
          {
            entityType: "payment",
            entityId: "inv-7:pay-1",
            operation: "update"
          }
        ]
      }
    ]);
    expect(calls.map(({ path }) => path.split("/").slice(-3))).toEqual([
      [realm(company), "billpayment", "bp-1"],
      [realm(company), "payment", "pay-1"]
    ]);

    expect(
      await post(company, notification(realm(company), [["Customer", "c-1"]]))
    ).toEqual(IGNORED);
    // The verifier token can be the whole app's: another realm's
    // notifications arrive validly signed.
    expect(
      await post(company, notification(realm(other), [["Payment", "pay-1"]]))
    ).toEqual(IGNORED);
    expect(await queued(company)).toHaveLength(1);
    expect(await queued(other)).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  test("refuses a delivery it cannot verify, and a company named by its realm", async ({
    db
  }) => {
    const company = await createInstalled(db, "quickbooks", connected);
    const other = await createInstalled(db, "quickbooks", connected);
    const calls = answering("quickbooks.api.intuit.com", payments);
    const body = notification(realm(company), [["Payment", "pay-1"]]);
    for (const signature of [
      "not-a-valid-signature",
      hmac(body, "base64", "x")
    ])
      expect(await post(company, body, signature)).toMatchObject(REFUSED);
    expect(await deliver(quickbooks, company, body)).toMatchObject(REFUSED);

    // The integration lookup also matches a realm id.
    expect(
      await post({ ...company, companyId: realm(company) }, body)
    ).toMatchObject({
      init: { status: 404 }
    });

    const otherBody = notification(realm(other), [["Payment", "pay-1"]]);
    await install(other, "quickbooks", {
      ...connected(other),
      settings: { syncEnabled: false }
    });
    expect(await post(other, otherBody)).toEqual(IGNORED);
    await install(other, "quickbooks", {
      credentials: {
        ...connected(other).credentials,
        providerMetadata: { realmId: realm(other) }
      }
    });
    expect(await post(other, otherBody)).toMatchObject(REFUSED);
    await setIntegration(other, "quickbooks", { active: false });
    expect(await post(other, otherBody)).toMatchObject({
      init: { status: 404 }
    });

    for (const one of [company, other]) expect(await queued(one)).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe("Xero", () => {
  const tenant = (company: Company) => `${company.prefix}-tenant`;
  const connected = (company: Company) => ({
    credentials: {
      type: "oauth2",
      accessToken: "at",
      refreshToken: "rt",
      expiresAt: "2099-01-01T00:00:00Z",
      providerMetadata: { tenantId: tenant(company) }
    }
  });
  const event = (tenantId: string) =>
    JSON.stringify({
      events: [
        {
          tenantId,
          eventCategory: "INVOICE",
          eventType: "UPDATE",
          resourceId: "inv-remote-1",
          eventDateUtc: "2026-08-01T00:00:00Z"
        }
      ],
      firstEventSequence: 0,
      lastEventSequence: 0
    });
  const post = (
    company: Company,
    body: string,
    signature: string | undefined = hmac(body, "base64", "xero-webhook-key")
  ) => deliver(xero, company, body, { "x-xero-signature": signature });

  test("queues the invoice and its payments for the company of the tenant", async ({
    db
  }) => {
    const company = await createInstalled(db, "xero", connected);
    const other = await createInstalled(db, "xero", connected);
    let invoice: unknown;
    answering("api.xero.com", () => ({ Invoices: [invoice] }));
    const update = { entityId: "inv-remote-1", operation: "update" };
    for (const [remote, entities] of [
      [
        {
          Type: "ACCPAY",
          Payments: [{ PaymentID: "pay-1" }, { PaymentID: "pay-2" }]
        },
        [
          { ...update, entityType: "bill" },
          {
            entityType: "payment",
            entityId: "bill:inv-remote-1:pay-1",
            operation: "update"
          },
          {
            entityType: "payment",
            entityId: "bill:inv-remote-1:pay-2",
            operation: "update"
          }
        ]
      ],
      [
        { Type: "ACCREC", Payments: [{ PaymentID: "pay-9" }] },
        [
          { ...update, entityType: "invoice" },
          {
            entityType: "payment",
            entityId: "inv-remote-1:pay-9",
            operation: "update"
          }
        ]
      ],
      [{ Type: "ACCPAY", Payments: [] }, [{ ...update, entityType: "bill" }]]
    ] as const) {
      invoice = remote;
      expect(await post(company, event(tenant(company)))).toMatchObject({
        success: true,
        jobsTriggered: 1
      });
      expect((await queued(company)).at(-1)).toMatchObject({
        name: "carbon/sync-external-accounting",
        companyId: company.companyId,
        provider: "xero",
        syncDirection: "pull-from-accounting",
        entities
      });
    }
    expect(await queued(other)).toEqual([]);
  });

  test("refuses an unsigned delivery, and a tenant id that is only a company's id", async ({
    db
  }) => {
    const company = await createInstalled(db, "xero", connected);
    const calls = answering("api.xero.com", () => ({ Invoices: [] }));
    const body = event(tenant(company));
    for (const signature of ["bad", "AAAA", hmac(body, "base64", "x")])
      expect(await post(company, body, signature)).toMatchObject(REFUSED);
    expect(await deliver(xero, company, body)).toMatchObject(REFUSED);

    // The integration lookup matches a company id first.
    expect(await post(company, event(company.companyId))).toMatchObject({
      success: false,
      jobsTriggered: 0
    });
    expect(await post(company, event("no-such-tenant"))).toMatchObject({
      success: false,
      jobsTriggered: 0
    });
    expect(calls).toEqual([]);
    expect(await queued(company)).toEqual([]);
  });
});
