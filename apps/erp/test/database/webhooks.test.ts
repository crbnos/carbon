// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Inbound webhooks: who may wake a company's sync, and what they wake. The
// integration rows and their vaulted secrets are the database's; the providers
// are the only thing answered here.
import { createHmac } from "node:crypto";
import { persistIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import { afterEach, describe, expect, vi } from "vitest";
import {
  recordedLogs,
  recordLogs
} from "@packages/logger/src/log-test-fixture";
import { receivedEvents, refusingEvents } from "../inngest-receiver";
import {
  alwaysPostFixture,
  type Fixture,
  workCenterFixture
} from "./fixtures/always-post";
import {
  localServiceRoleClient,
  postgrestTest
} from "./fixtures/local-supabase";

// `@carbon/env` reads it as it loads.
vi.hoisted(() => vi.stubEnv("XERO_WEBHOOK_SECRET", "xero-webhook-key"));

const { action: jira } =
  await import("~/routes/api+/webhook.jira.$companyId");
const { action: linear } =
  await import("~/routes/api+/webhook.linear.$companyId");
const { action: paperless } =
  await import("~/routes/api+/webhook.paperless-parts.$companyId");
const { action: quickbooks } =
  await import("~/routes/api+/webhook.quickbooks.$companyId");
const { action: ramp } =
  await import("~/routes/api+/webhook.ramp.$companyId");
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
  f: Fixture,
  integration: string,
  metadata: Record<string, unknown>
) {
  await f.db
    .deleteFrom("companyIntegration")
    .where("id", "=", integration)
    .where("companyId", "=", f.companyId)
    .execute();
  await f.db
    .insertInto("companyIntegration")
    .values({
      id: integration,
      companyId: f.companyId,
      metadata: JSON.stringify({}),
      active: true
    })
    .execute();
  await persistIntegrationSecrets(
    localServiceRoleClient()!,
    f.companyId,
    integration,
    metadata
  );
}

/** Our company and another, each with `integration` installed. */
const webhookTest = (
  name: string,
  integration: string,
  run: (f: Fixture, other: Fixture) => Promise<void>,
  metadata: (f: Fixture) => Record<string, unknown>
) =>
  postgrestTest(name, async () => {
    const fixtures = [await alwaysPostFixture(), await alwaysPostFixture()];
    try {
      for (const f of fixtures) await install(f, integration, metadata(f));
      await run(fixtures[0]!, fixtures[1]!);
    } finally {
      for (const f of fixtures) await f.cleanup();
    }
  });

const setIntegration = (
  f: Fixture,
  integration: string,
  set: { active?: boolean; secretRef?: string | null }
) =>
  f.db
    .updateTable("companyIntegration")
    .set(set)
    .where("id", "=", integration)
    .where("companyId", "=", f.companyId)
    .execute();

const deliver = async (
  action: Action,
  f: Fixture,
  body: string,
  headers: Headers = {},
  query = ""
) =>
  action({
    request: new Request(
      `http://localhost/api/webhook/${f.companyId}${query}`,
      {
        method: "POST",
        body,
        headers: Object.fromEntries(
          Object.entries(headers).filter(([, value]) => value !== undefined)
        ) as Record<string, string>
      }
    ),
    params: { companyId: f.companyId },
    context: {}
  } as unknown as Parameters<Action>[0]);

const hmac = (
  body: string,
  encoding: "hex" | "base64",
  secret: string | Buffer = SECRET
) => createHmac("sha256", secret).update(body).digest(encoding);

/** What the deliveries queued for the company, without their event names. */
const queued = async (f: Fixture) =>
  (await receivedEvents({ companyId: f.companyId })).map(({ name, data }) => ({
    name,
    ...data
  }));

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

  webhookTest(
    "syncs a signed delivery for the company it names, and refuses any other",
    "jira",
    async (f, other) => {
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
          await deliver(jira, f, body, { "x-hub-signature": signature })
        ).toMatchObject(REFUSED);
      }
      expect(await queued(f)).toEqual([]);

      expect(
        await deliver(jira, f, body, { "x-hub-signature": sign(body) })
      ).toEqual({ success: true });
      expect(await queued(f)).toMatchObject([
        { name: "carbon/jira-sync", companyId: f.companyId }
      ]);
      expect(await queued(other)).toEqual([]);
    },
    signed
  );

  webhookTest(
    "fails closed when the vault cannot be read, and refuses an inactive integration",
    "jira",
    async (f) => {
      const headers = { "x-hub-signature": sign(body) };
      await setIntegration(f, "jira", { secretRef: null });
      expect(await deliver(jira, f, body, headers)).toMatchObject({
        init: { status: 500 }
      });
      await setIntegration(f, "jira", { active: false });
      expect(await deliver(jira, f, body, headers)).toMatchObject({
        init: { status: 400 }
      });
      expect(await queued(f)).toEqual([]);
    },
    signed
  );

  // Existing installs have no signing secret.
  webhookTest(
    "syncs an unsigned delivery when no secret is stored",
    "jira",
    async (f) => {
      expect(await deliver(jira, f, body)).toEqual({ success: true });
      expect(await queued(f)).toHaveLength(1);
    },
    () => ({ credentials: { accessToken: "at", refreshToken: "rt" } })
  );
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
  const post = (f: Fixture, body: string, signature = hmac(body, "hex")) =>
    deliver(linear, f, body, { "linear-signature": signature });

  webhookTest(
    "syncs a fresh signed delivery for the company it names, and refuses any other",
    "linear",
    async (f, other) => {
      const body = payload();
      for (const signature of [
        hmac(body, "hex", "wrong-secret"),
        "not-a-signature",
        `${hmac(body, "hex")}zz`,
        hmac(body, "hex").slice(0, 32),
        hmac(body.replace("issue-1", "issue-2"), "hex")
      ]) {
        expect(await post(f, body, signature)).toMatchObject(REFUSED);
      }
      expect(await deliver(linear, f, body)).toMatchObject(REFUSED);
      // A replay, and a delivery that cannot say when it was sent.
      for (const webhookTimestamp of [
        Date.now() - 120_000,
        Date.now() + 120_000,
        undefined
      ]) {
        expect(await post(f, payload({ webhookTimestamp }))).toMatchObject(
          REFUSED
        );
      }
      expect(await queued(f)).toEqual([]);

      expect(await post(f, body)).toEqual({ success: true });
      expect(await queued(f)).toEqual([
        {
          name: "carbon/linear-sync",
          companyId: f.companyId,
          event: {
            type: "Issue",
            action: "update",
            data: { id: "issue-1", assigneeId: "user-1" }
          }
        }
      ]);
      expect(await queued(other)).toEqual([]);
    },
    signed
  );

  webhookTest(
    "fails closed when the vault cannot be read",
    "linear",
    async (f) => {
      await setIntegration(f, "linear", { secretRef: null });
      expect(await post(f, payload())).toMatchObject({ init: { status: 500 } });
      expect(await queued(f)).toEqual([]);
    },
    signed
  );

  webhookTest(
    "with no stored secret, syncs an issue update and ignores other events",
    "linear",
    async (f) => {
      for (const event of [
        { type: "Comment", action: "create", data: { id: "c-1" } },
        { type: "Attachment", action: "create", data: { id: "a-1" } },
        { type: "Issue", action: "create", data: { id: "issue-1" } }
      ]) {
        expect(await deliver(linear, f, payload(event))).toEqual({
          success: true,
          ignored: true
        });
      }
      expect(await queued(f)).toEqual([]);
      for (const overrides of [
        // Unsigned deliveries have no replay window.
        { webhookTimestamp: Date.now() - 3_600_000 },
        // Linear's unassigned issue.
        { data: { id: "issue-1", assigneeId: null } }
      ]) {
        expect(await deliver(linear, f, payload(overrides))).toEqual({
          success: true
        });
      }
      expect(await queued(f)).toHaveLength(2);
    },
    () => ({ apiKey: "lin_api_key" })
  );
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
  const post = (f: Fixture, body: string, signature = sign(body)) =>
    deliver(sense, f, body, { "sense-signature": signature });
  const signed = () => ({ apiKey: "sense-key", webhookSigningSecret: SECRET });
  const mapStation = async (f: Fixture) => {
    await f.db
      .insertInto("workCenterDevice")
      .values({
        workCenterId: await workCenterFixture(f),
        integration: "sense",
        externalDeviceId: STATION,
        deviceName: "Station",
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
  };

  webhookTest(
    "wakes the sync of a station the company maps, and no other",
    "sense",
    async (f, other) => {
      await mapStation(other);
      expect(await post(f, statusChanged())).toEqual({ success: true });
      expect(await queued(f)).toEqual([]);

      await mapStation(f);
      for (const body of [
        statusChanged({ test: true }),
        statusChanged({ data: { device_id: "another", status: "Idle" } }),
        JSON.stringify({ type: "site.updated", data: { site_id: "site-1" } })
      ]) {
        expect(await post(f, body)).toEqual({ success: true });
      }
      expect(await post(f, "not json")).toMatchObject({
        init: { status: 400 }
      });
      expect(await queued(f)).toEqual([]);

      // Sense retries a 500, so a change that was not queued is not lost.
      const unqueued = await refusingEvents({ companyId: f.companyId }, () =>
        post(f, statusChanged())
      );
      expect(unqueued).toMatchObject({ init: { status: 500 } });

      expect(await post(f, statusChanged())).toEqual({ success: true });
      expect(await queued(f)).toEqual([
        {
          name: "carbon/oee-device-sync",
          companyId: f.companyId,
          integrationId: "sense",
          externalDeviceId: STATION
        }
      ]);
      expect(await queued(other)).toEqual([]);
    },
    signed
  );

  webhookTest(
    "refuses a delivery it cannot verify, and answers 410 once uninstalled",
    "sense",
    async (f) => {
      await mapStation(f);
      const body = statusChanged();
      expect(await deliver(sense, f, body)).toMatchObject(REFUSED);
      expect(await post(f, body, `t=1,v1=${"a".repeat(64)}`)).toMatchObject(
        REFUSED
      );
      await install(f, "sense", { apiKey: "sense-key" });
      expect(await post(f, body)).toMatchObject(REFUSED);
      await setIntegration(f, "sense", { active: false });
      expect(await post(f, body)).toMatchObject({ init: { status: 410 } });
      await f.db
        .deleteFrom("companyIntegration")
        .where("companyId", "=", f.companyId)
        .execute();
      expect(await post(f, body)).toMatchObject({ init: { status: 410 } });
      expect(await queued(f)).toEqual([]);
    },
    signed
  );
});

describe("Paperless Parts", () => {
  const post = (f: Fixture, body: string, signedBody = body) =>
    deliver(paperless, f, body, {
      "Paperless-Parts-Signature": `t=1726070400,v1=${hmac(
        `1726070400.${signedBody}`,
        "hex",
        Buffer.from(SECRET, "hex")
      )}`
    });

  webhookTest(
    "queues a delivery signed over its exact body, or over Paperless' normalized one",
    "paperless-parts",
    async (f, other) => {
      const body = '{"type":"quote.sent","data":{"quote_notes":"ASCII"}}';
      expect(await post(f, body, "{}")).toMatchObject(REFUSED);
      expect(
        await deliver(paperless, f, body, {
          "Paperless-Parts-Signature": "t=1726070400"
        })
      ).toMatchObject(REFUSED);
      expect(await deliver(paperless, f, body)).toMatchObject(REFUSED);
      expect(await queued(f)).toEqual([]);

      // Python escapes Unicode: the bytes differ from the parsed JSON's.
      const escaped =
        '{"type": "quote.sent", "data": {"quote_notes": "Caf\\u00e9"}}';
      expect(await post(f, escaped)).toEqual({ success: true });
      expect(
        await post(
          f,
          body,
          '{"type": "quote.sent", "data": {"quote_notes": "ASCII"}}'
        )
      ).toEqual({ success: true });
      const sent = {
        name: "carbon/paperless-parts",
        companyId: f.companyId,
        apiKey: "api-key"
      };
      expect(await queued(f)).toEqual([
        { ...sent, payload: JSON.parse(escaped) },
        { ...sent, payload: JSON.parse(body) }
      ]);
      expect(await queued(other)).toEqual([]);
    },
    () => ({ apiKey: "api-key", secretKey: SECRET })
  );
});

describe("Ramp", () => {
  const challenge = "ownership-challenge";
  const body = JSON.stringify({ challenge });
  const post = (f: Fixture, payload: string, secret = SECRET, query = "") =>
    deliver(
      ramp,
      f,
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

  webhookTest(
    "echoes and confirms a challenge only from a signed body",
    "ramp",
    async (f) => {
      const calls = answering("api.ramp.com", () => ({}));
      for (const refused of [
        await deliver(ramp, f, body),
        await post(f, body, "wrong-secret")
      ]) {
        expect(refused).toMatchObject(REFUSED);
        expect(refused).not.toHaveProperty("challenge");
      }
      expect(
        await post(f, "{}", SECRET, `?challenge=${challenge}`)
      ).not.toHaveProperty("challenge");
      expect(calls).toEqual([]);

      expect(await post(f, body)).toEqual({ challenge });
      expect(await post(f, body, SECRET, "?challenge=attacker")).toEqual({
        challenge
      });
      expect(calls).toEqual([verified, verified]);
      expect(await queued(f)).toEqual([]);

      await install(f, "ramp", { credentials, webhookId: "webhook-1" });
      expect(await post(f, body)).toMatchObject(REFUSED);
      expect(calls).toHaveLength(2);
    },
    connected
  );

  webhookTest(
    "nudges the company's sync for a signed event",
    "ramp",
    async (f, other) => {
      const event = JSON.stringify({
        id: "evt-1",
        type: "transactions.cleared"
      });
      expect(await post(f, event, "wrong-secret")).toMatchObject(REFUSED);
      expect(await post(f, event)).toEqual({ success: true });
      expect(await queued(f)).toEqual([
        { name: "carbon/ramp-sync", companyId: f.companyId, reason: "webhook" }
      ]);
      await setIntegration(other, "ramp", { active: false });
      expect(await post(other, event)).toMatchObject({ init: { status: 404 } });
      expect(await queued(other)).toEqual([]);
    },
    connected
  );

  // The endpoint is public: a caller must not choose what it logs, or how much.
  webhookTest(
    "logs nothing the caller controls when it refuses a delivery",
    "ramp",
    async (f) => {
      const warnings = () =>
        recordedLogs()
          .filter((record) =>
            record.category.join(".").endsWith("webhook.ramp")
          )
          .map((record) => record.properties);
      recordLogs();
      await deliver(ramp, f, "{}", { "x-attacker-chosen": "a".repeat(2048) });
      expect(warnings()).toEqual([
        { companyId: f.companyId, reason: "no-signature-header" }
      ]);
      recordLogs();
      await post(f, "{}", "wrong-secret");
      expect(warnings()).toEqual([{ companyId: f.companyId }]);
    },
    connected
  );
});

describe("QuickBooks Online", () => {
  const realm = (f: Fixture) => `${f.prefix}-realm`;
  const connected = (f: Fixture, extra: Record<string, unknown> = {}) => ({
    credentials: {
      type: "oauth2",
      accessToken: "at",
      refreshToken: "rt",
      expiresAt: "2099-01-01T00:00:00Z",
      // The integration lookup also matches a stored tenant id.
      providerMetadata: {
        webhookVerifierToken: SECRET,
        realmId: realm(f),
        tenantId: realm(f)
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
  const post = (f: Fixture, body: string, signature = hmac(body, "base64")) =>
    deliver(quickbooks, f, body, { "intuit-signature": signature });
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

  webhookTest(
    "queues the payments of the company's own realm under their settled document",
    "quickbooks",
    async (f, other) => {
      const calls = answering("quickbooks.api.intuit.com", payments);
      const body = notification(realm(f), [
        ["BillPayment", "bp-1"],
        ["Payment", "pay-1"],
        ["Vendor", "v-1"]
      ]);
      expect(await post(f, body)).toEqual({ success: true });
      expect(await queued(f)).toMatchObject([
        {
          name: "carbon/sync-external-accounting",
          companyId: f.companyId,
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
        [realm(f), "billpayment", "bp-1"],
        [realm(f), "payment", "pay-1"]
      ]);

      expect(
        await post(f, notification(realm(f), [["Customer", "c-1"]]))
      ).toEqual(IGNORED);
      // The verifier token can be the whole app's: another realm's
      // notifications arrive validly signed.
      expect(
        await post(f, notification(realm(other), [["Payment", "pay-1"]]))
      ).toEqual(IGNORED);
      expect(await queued(f)).toHaveLength(1);
      expect(await queued(other)).toEqual([]);
      expect(calls).toHaveLength(2);
    },
    connected
  );

  webhookTest(
    "refuses a delivery it cannot verify, and a company named by its realm",
    "quickbooks",
    async (f, other) => {
      const calls = answering("quickbooks.api.intuit.com", payments);
      const body = notification(realm(f), [["Payment", "pay-1"]]);
      for (const signature of [
        "not-a-valid-signature",
        hmac(body, "base64", "x")
      ])
        expect(await post(f, body, signature)).toMatchObject(REFUSED);
      expect(await deliver(quickbooks, f, body)).toMatchObject(REFUSED);

      // The integration lookup also matches a realm id.
      expect(await post({ ...f, companyId: realm(f) }, body)).toMatchObject({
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

      for (const company of [f, other])
        expect(await queued(company)).toEqual([]);
      expect(calls).toEqual([]);
    },
    connected
  );
});

describe("Xero", () => {
  const tenant = (f: Fixture) => `${f.prefix}-tenant`;
  const connected = (f: Fixture) => ({
    credentials: {
      type: "oauth2",
      accessToken: "at",
      refreshToken: "rt",
      expiresAt: "2099-01-01T00:00:00Z",
      providerMetadata: { tenantId: tenant(f) }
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
    f: Fixture,
    body: string,
    signature: string | undefined = hmac(body, "base64", "xero-webhook-key")
  ) => deliver(xero, f, body, { "x-xero-signature": signature });

  webhookTest(
    "queues the invoice and its payments for the company of the tenant",
    "xero",
    async (f, other) => {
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
        expect(await post(f, event(tenant(f)))).toMatchObject({
          success: true,
          jobsTriggered: 1
        });
        expect((await queued(f)).at(-1)).toMatchObject({
          name: "carbon/sync-external-accounting",
          companyId: f.companyId,
          provider: "xero",
          syncDirection: "pull-from-accounting",
          entities
        });
      }
      expect(await queued(other)).toEqual([]);
    },
    connected
  );

  webhookTest(
    "refuses an unsigned delivery, and a tenant id that is only a company's id",
    "xero",
    async (f) => {
      const calls = answering("api.xero.com", () => ({ Invoices: [] }));
      const body = event(tenant(f));
      for (const signature of ["bad", "AAAA", hmac(body, "base64", "x")])
        expect(await post(f, body, signature)).toMatchObject(REFUSED);
      expect(await deliver(xero, f, body)).toMatchObject(REFUSED);

      // The integration lookup matches a company id first.
      expect(await post(f, event(f.companyId))).toMatchObject({
        success: false,
        jobsTriggered: 0
      });
      expect(await post(f, event("no-such-tenant"))).toMatchObject({
        success: false,
        jobsTriggered: 0
      });
      expect(calls).toEqual([]);
      expect(await queued(f)).toEqual([]);
    },
    connected
  );
});
