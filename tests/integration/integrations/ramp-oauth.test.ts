// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"RAMP_CLIENT_ID":"client","RAMP_CLIENT_SECRET":"secret"}

// The Ramp connect start and OAuth callback, end to end but for Ramp's own API.
import { issueOAuthState } from "@carbon/auth/oauth-state.server";
import { discardAbandonedPendingOAuthApps } from "@carbon/ee/integrations/pending-app";
import { resolveIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import { rampOnUninstall } from "@carbon/ee/ramp/hooks.server";
import { type Company, USER } from "@tests/helpers/company";
import { type Db, testId } from "@tests/helpers/database";
import { employeeSession } from "@tests/helpers/session";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test as base } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterEach, beforeEach, vi } from "vitest";
import { startIntegrationConnect } from "~/modules/settings/settings.service";
import {
  action as connectAction,
  loader as connectLoader
} from "~/routes/api+/integrations.$id.connect";
import { loader } from "~/routes/api+/integrations.ramp.oauth";

type Answer = (path: string, method: string) => Response | undefined;

/** The calls made to Ramp, as `METHOD path`. */
let calls: string[];
/** The same calls, with the host and the credentials they carried. */
let rampRequests: { host: string; path: string; authorization?: string }[];
/** Ramp's answer, or undefined for a healthy one. */
let ramp: Answer;

/** What the database answers instead of saving the credentials, if anything. */
let saveError: { status: number; code: string } | null;
const refusedSave = (path: string) =>
  saveError && path.endsWith("/rpc/upsert_company_integration_patch")
    ? Response.json(
        { message: "refused", code: saveError.code },
        { status: saveError.status }
      )
    : undefined;

beforeEach(() => {
  saveError = null;
  calls = [];
  rampRequests = [];
  ramp = () => undefined;
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (["localhost", "127.0.0.1"].includes(url.hostname))
      return refusedSave(url.pathname) ?? real(input, init);
    if (!["api.ramp.com", "demo-api.ramp.com"].includes(url.hostname))
      throw new Error(`Unexpected call to ${url}`);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}`);
    rampRequests.push({
      host: url.hostname,
      path: url.pathname,
      authorization: (init?.headers as Record<string, string> | undefined)
        ?.Authorization
    });
    return ramp(url.pathname, method) ?? healthy(url.pathname, method);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const isToken = (path: string) => path.endsWith("/token");
const isConnections = (path: string, method: string) =>
  method === "GET" &&
  path.includes("/accounting/") &&
  path.includes("connection");

function healthy(path: string, method: string) {
  if (isToken(path))
    return Response.json({
      access_token: "new-access",
      refresh_token: "new-refresh",
      expires_in: 3600,
      // Granted, not requested: RFC 6749 §3.3 allows a narrower grant.
      scope: "accounting:read bills:write"
    });
  if (isConnections(path, method)) return Response.json({ connections: [] });
  if (method === "POST" && path.includes("connection"))
    return Response.json({ id: "conn-1", remote_provider_name: "Carbon" });
  if (method === "POST" && path.includes("webhooks"))
    return Response.json({ id: "webhook-1", secret: "webhook-secret" });
  return Response.json({ data: [], page: {} });
}

const connectedTo = (remote_provider_name: string) => ({
  connections: [{ id: "peer", remote_provider_name, status: "linked" }]
});

const INTEGRATIONS = "/x/settings/integrations";

type Callback = (options?: {
  mode?: string;
  state?: string;
  query?: Record<string, string>;
  replay?: string;
  /** A state the connect route issued, instead of one issued here. */
  started?: Started;
}) => Promise<{ location: string; cookie: string; state: string }>;

/** What the connect route answered: where it sent the browser, and the state. */
type Started = { location: URL; cookie: string; state: string };

type Connect = (
  form: Record<string, string>,
  options?: { integrationId?: string }
) => Promise<Started>;

const connectRequest = (
  form: Record<string, string>,
  cookie: string,
  integrationId = "ramp"
) => ({
  request: new Request(
    `http://localhost/api/integrations/${integrationId}/connect`,
    {
      method: "POST",
      headers: { Cookie: cookie },
      body: new URLSearchParams({ mode: "provider", ...form })
    }
  ),
  params: { id: integrationId }
});

/** A session that may edit integrations. */
const test = base
  .extend("session", async ({ company }) =>
    employeeSession(company, [
      { module: "Settings", page: "settings.integrations", level: "Edit" }
    ])
  )
  /** The provider's redirect back. */
  .extend("callback", async ({ company, session }): Promise<Callback> => {
    return async ({
      mode,
      state,
      query = {},
      replay,
      started
    }: NonNullable<Parameters<Callback>[0]> = {}) => {
      const issued =
        started ??
        (await issueOAuthState({
          integrationId: "ramp",
          userId: session.userId,
          companyId: company.companyId,
          mode
        }));
      const url = new URL("http://localhost/api/integrations/ramp/oauth");
      url.search = `${new URLSearchParams({
        code: "code-1",
        state: state ?? issued.state,
        ...query
      })}`;
      const response = (await loader({
        request: new Request(url, {
          headers: {
            Cookie: [session.headers.Cookie, replay ?? issued.cookie]
              .map((cookie) => cookie.split(";")[0])
              .join("; ")
          }
        }),
        params: {}
      } as never)) as Response;
      const location = new URL(response.headers.get("Location")!);
      return {
        location: location.pathname + location.search,
        cookie: response.headers.get("Set-Cookie") ?? "",
        state: issued.state
      };
    };
  })
  /** The connect step's form, posted to the connect route. */
  .extend("startConnect", async ({ session }): Promise<Connect> => {
    return async (form, { integrationId }: { integrationId?: string } = {}) => {
      const response = (await connectAction(
        connectRequest(form, session.headers.Cookie, integrationId) as never
      )) as Response;
      const location = new URL(response.headers.get("Location")!);
      return {
        location,
        cookie: response.headers.get("Set-Cookie") ?? "",
        state: location.searchParams.get("state") ?? ""
      };
    };
  })
  /** Uninstalls as the route does: the row is inactive when the hook runs. */
  .extend("uninstall", async ({ company }) => {
    return async () => {
      await company.db
        .updateTable("companyIntegration")
        .set({ active: false })
        .where("id", "=", "ramp")
        .where("companyId", "=", company.companyId)
        .execute();
      await rampOnUninstall(company.companyId);
    };
  });

/** What was stored, secrets and all. */
async function stored(company: Company) {
  const row = await company.db
    .selectFrom("companyIntegration")
    .select(["metadata", "secretRef", "active"])
    .where("id", "=", "ramp")
    .where("companyId", "=", company.companyId)
    .executeTakeFirst();
  if (!row) return undefined;
  // A row whose last secret was removed has no vault entry left to read.
  const metadata = (
    row.secretRef
      ? await resolveIntegrationSecrets(
          getTestServiceRoleClient(),
          company.companyId,
          "ramp",
          row.metadata as never,
          row.secretRef
        )
      : row.metadata
  ) as Record<string, unknown>;
  return { active: row.active, metadata, column: JSON.stringify(row.metadata) };
}

test("stores what Ramp granted, its tokens in the vault, and only once", async ({
  company,
  callback
}) => {
  const forged = await callback({ state: "forged" });
  expect(forged.location).toBe(
    `${INTEGRATIONS}?integration=ramp&error=invalid-state`
  );
  expect(forged.cookie).toContain("carbon-oauth-state=");
  expect(calls).toEqual([]);
  expect(await stored(company)).toBeUndefined();

  const first = await callback();
  expect(first.location).toBe(INTEGRATIONS);
  const row = await stored(company);
  expect(row).toMatchObject({
    active: true,
    metadata: {
      credentials: {
        type: "oauth2",
        accessToken: "new-access",
        refreshToken: "new-refresh"
      },
      grantedScopes: ["accounting:read", "bills:write"]
    }
  });
  expect(row!.metadata).not.toHaveProperty("syncMode");
  expect(row!.metadata).not.toHaveProperty("accountingConnectionProvider");
  expect(row!.column).not.toMatch(/new-access|new-refresh/);

  const replay = await callback({ state: first.state, replay: first.cookie });
  expect(replay.location).toContain("error=invalid-state");
  expect(calls.filter((call) => call.endsWith("/token"))).toHaveLength(1);
});

// RFC 6749 §3.3: no scope in the answer means all that was requested, and a
// switch's scopes are requested only while it is on.
test("takes a grant that names no scopes as what the connect asked for", async ({
  company,
  startConnect,
  callback
}) => {
  ramp = (path) =>
    isToken(path)
      ? Response.json({ access_token: "a", refresh_token: "r" })
      : undefined;
  const connect = async () => {
    const started = await startConnect({
      ...sandboxOwnApp,
      mode: "push-only"
    });
    await callback({ started });
    const asked = started.location.searchParams.get("scope")!.split(" ");
    const granted = (await stored(company))!.metadata.grantedScopes;
    expect(granted).toEqual(asked);
    return asked;
  };

  const asked = await connect();
  expect(asked).toContain("purchase_orders:write");
  expect(asked).not.toContain("unified_requests:write");
  expect(asked).not.toContain("accounting:write");

  const turnedOn = await getTestServiceRoleClient().rpc(
    "upsert_company_integration_patch",
    {
      p_company_id: company.companyId,
      p_integration_id: "ramp",
      p_metadata_patch: { pushPurchaseOrderFiles: "true" },
      p_secret_patch: {}
    }
  );
  if (turnedOn.error) throw turnedOn.error;
  expect(await connect()).toContain("unified_requests:write");
});

// A state issued before the scopes were signed into it.
test("keeps the recorded scopes when neither the grant nor the state names any", async ({
  company,
  callback
}) => {
  await callback();
  ramp = (path) =>
    isToken(path)
      ? Response.json({ access_token: "a", refresh_token: "r" })
      : undefined;
  await callback();
  expect((await stored(company))!.metadata.grantedScopes).toEqual([
    "accounting:read",
    "bills:write"
  ]);
});

test("names the missing scope when the Ramp app lacks one", async ({
  callback
}) => {
  const { location } = await callback({ query: { error: "invalid_scope" } });
  expect(location).toContain("error=missing-scope");
});

// A mode the user could edit would let push-only's narrow consent record a
// provider install.
test("takes the mode from the signed state and never from the query", async ({
  company,
  callback
}) => {
  await callback({ query: { mode: "push-only" } });
  expect((await stored(company))!.metadata).not.toHaveProperty("syncMode");
  ramp = (path, method) =>
    isConnections(path, method)
      ? Response.json(connectedTo("Rillet"))
      : undefined;
  await callback({ mode: "push-only", query: { mode: "provider" } });
  expect((await stored(company))!.metadata).toMatchObject({
    syncMode: "push-only",
    accountingConnectionProvider: "Rillet"
  });
});

// The grant is already valid here: an informational read must not strand it.
test("completes the install when Ramp's connections cannot be read", async ({
  company,
  callback
}) => {
  ramp = (path, method) =>
    isConnections(path, method)
      ? Response.json({ error: "DEVELOPER_7100" }, { status: 403 })
      : undefined;
  const { location } = await callback({ mode: "push-only" });
  expect(location).toBe(INTEGRATIONS);
  expect((await stored(company))!.metadata).not.toHaveProperty(
    "accountingConnectionProvider"
  );
});

const refused = () =>
  Response.json({ error: "provider-controlled detail" }, { status: 400 });

// Only a stable code crosses the URL, never Ramp's text.
test("answers each failure with its own code", async ({
  company,
  callback
}) => {
  const failsWith = async (error: string, mode?: string) =>
    expect((await callback({ mode })).location).toBe(
      `${INTEGRATIONS}?integration=ramp&error=${error}`
    );
  expect((await callback({ query: { error: "access_denied" } })).location).toBe(
    `${INTEGRATIONS}?integration=ramp&error=denied`
  );

  ramp = (path) => (isToken(path) ? refused() : undefined);
  await failsWith("token-exchange");
  expect(await stored(company)).toBeUndefined();

  ramp = (path, method) =>
    isConnections(path, method)
      ? Response.json(connectedTo("Rillet"))
      : undefined;
  await failsWith("seat-conflict", "provider");

  ramp = (path, method) =>
    method === "POST" && path.includes("connection") ? refused() : undefined;
  await failsWith("install-failed", "provider");

  ramp = () => undefined;
  await loseVaultEntry(company);
  await failsWith("save-failed");
});

/** Points the row at a vault entry that does not exist: the save fails. */
async function loseVaultEntry(company: Company) {
  await company.db
    .updateTable("companyIntegration")
    .set({ secretRef: crypto.randomUUID() })
    .where("id", "=", "ramp")
    .where("companyId", "=", company.companyId)
    .execute();
}

const ownApp = { clientId: "own-app", clientSecret: "own-app-secret" };
const sandboxOwnApp = {
  environment: "sandbox",
  app: "own",
  ...ownApp,
  testCompany: "on"
};

/** The cookie's text and its base64 payload, where a leaked secret would be. */
const cookieText = (cookie: string) => {
  const value = decodeURIComponent(cookie.split(";")[0]!.split("=")[1] ?? "");
  return `${value} ${Buffer.from(value.split(".")[0]!, "base64").toString()}`;
};

// The secret goes to the vault only: never the consent URL, the state cookie
// or the plaintext metadata. An install that does not exist yet stays off.
test("stages an own app's secret in the vault and sends only its id to the sandbox consent", async ({
  company,
  startConnect
}) => {
  const started = await startConnect(sandboxOwnApp);

  expect(started.location.origin + started.location.pathname).toBe(
    "https://demo.ramp.com/v1/authorize"
  );
  expect(started.location.searchParams.get("client_id")).toBe("own-app");
  expect(started.location.toString()).not.toContain(ownApp.clientSecret);
  expect(cookieText(started.cookie)).not.toContain(ownApp.clientSecret);
  const row = await stored(company);
  expect(row).toMatchObject({
    active: false,
    metadata: {
      pendingApp: {
        environment: "sandbox",
        clientId: "own-app",
        clientSecret: ownApp.clientSecret
      }
    }
  });
  expect(row!.column).not.toContain(ownApp.clientSecret);
  expect(calls).toEqual([]);
});

test("refuses a connect step that names no usable environment or app", async ({
  company,
  startConnect
}) => {
  const refusal = async (form: Record<string, string>) =>
    (await startConnect(form)).location.searchParams.get("error");

  // The deployment's app is registered in production only.
  expect(
    await refusal({ environment: "sandbox", app: "carbon", testCompany: "on" })
  ).toBe("invalid-app");
  expect(await refusal({ ...sandboxOwnApp, clientSecret: "" })).toBe(
    "app-required"
  );
  expect(await refusal({ ...sandboxOwnApp, environment: "staging" })).toBe(
    "invalid-environment"
  );
  expect(await refusal({ ...sandboxOwnApp, mode: "nonsense" })).toBe(
    "invalid-mode"
  );
  // The client id rides the state cookie, which a browser drops past 4 KB.
  expect(await refusal({ ...sandboxOwnApp, clientId: "a".repeat(257) })).toBe(
    "app-required"
  );
  // The sandbox's demo data posts to the company's books.
  const { testCompany: _confirmed, ...unconfirmed } = sandboxOwnApp;
  expect(await refusal(unconfirmed)).toBe("test-company-required");
  expect(await stored(company)).toBeUndefined();
});

// The connect step's choice is posted, never read off a link.
test("starts a connect with a connect step only from its form", async ({
  company,
  session
}) => {
  const response = (await connectLoader({
    request: new Request(
      "http://localhost/api/integrations/ramp/connect?mode=provider",
      { headers: { Cookie: session.headers.Cookie } }
    ),
    params: { id: "ramp" }
  } as never)) as Response;

  expect(
    new URL(response.headers.get("Location")!).searchParams.get("error")
  ).toBe("install-required");
  expect(response.headers.get("Set-Cookie")).toBeNull();
  expect(await stored(company)).toBeUndefined();
});

test("refuses a posted connect for an integration without a connect step", async ({
  startConnect
}) => {
  for (const integrationId of ["xero", "paperless-parts"]) {
    const { location, cookie } = await startConnect(sandboxOwnApp, {
      integrationId
    });
    expect(location.searchParams.get("error")).toBe("not-oauth");
    expect(cookie).toBe("");
  }
});

test("refuses a caller who may not edit integrations, staging nothing", async ({
  company
}) => {
  const viewer = await employeeSession(company, [
    { module: "Settings", page: "settings.integrations", level: "View" }
  ]);
  const refused = await connectAction(
    connectRequest(sandboxOwnApp, viewer.headers.Cookie) as never
  ).then(
    () => undefined,
    (thrown: unknown) => thrown as Response
  );

  expect(refused?.status).toBe(302);
  expect(refused?.headers.get("Location")).not.toContain("ramp.com");
  expect(await stored(company)).toBeUndefined();
});

test("sends nobody to consent when the own app could not be staged", async ({
  company,
  startConnect
}) => {
  saveError = { status: 500, code: "XX000" };
  const { location, cookie } = await startConnect(sandboxOwnApp);

  expect(location.searchParams.get("error")).toBe("connect-failed");
  expect(cookie).toBe("");
  expect(await stored(company)).toBeUndefined();
});

test("removes the staged app when the connect cannot issue its state", async ({
  company,
  session
}) => {
  const started = await startIntegrationConnect(
    company.db,
    getTestServiceRoleClient(),
    {
      client: getTestServiceRoleClient(),
      companyId: company.companyId,
      userId: session.userId,
      email: "connect@example.com"
    },
    {
      integrationId: "ramp",
      mode: "provider",
      step: { ...sandboxOwnApp, testCompany: true }
    },
    () => Promise.reject(new Error("no session secret"))
  );

  expect(started).toEqual({
    refused: { integrationId: "ramp", error: "connect-failed" }
  });
  expect((await stored(company))!.metadata).not.toHaveProperty("pendingApp");
});

// A connect abandoned at Ramp's consent never comes back to remove its app.
test("discards a staged app once its connect's state has expired", async ({
  company,
  startConnect
}) => {
  await startConnect(sandboxOwnApp);
  await discardAbandonedPendingOAuthApps(company.db, 60 * 60);
  expect((await stored(company))!.metadata.pendingApp).toMatchObject({
    clientId: "own-app"
  });

  const aged = await getTestServiceRoleClient().rpc(
    "upsert_company_integration_patch",
    {
      p_company_id: company.companyId,
      p_integration_id: "ramp",
      p_metadata_patch: { "pendingApp.stagedAt": "2026-01-01T00:00:00Z" },
      p_secret_patch: {}
    }
  );
  if (aged.error) throw aged.error;
  await discardAbandonedPendingOAuthApps(company.db, 60 * 60);

  const row = await stored(company);
  expect(row!.metadata).not.toHaveProperty("pendingApp");
  expect(JSON.stringify(row!.metadata)).not.toContain(ownApp.clientSecret);
});

test("connects through the own app at the sandbox and drops its pending entry", async ({
  company,
  startConnect,
  callback
}) => {
  const { location } = await callback({
    started: await startConnect(sandboxOwnApp)
  });

  expect(location).toBe(INTEGRATIONS);
  expect(rampRequests.map((r) => r.host)).not.toContain("api.ramp.com");
  expect(rampRequests[0]).toEqual({
    host: "demo-api.ramp.com",
    path: "/developer/v1/token",
    authorization: `Basic ${Buffer.from("own-app:own-app-secret").toString("base64")}`
  });
  const row = await stored(company);
  expect(row).toMatchObject({
    active: true,
    metadata: {
      credentials: {
        type: "oauth2",
        environment: "sandbox",
        accessToken: "new-access",
        ...ownApp
      }
    }
  });
  expect(row!.metadata).not.toHaveProperty("pendingApp");
  expect(row!.column).not.toContain(ownApp.clientSecret);
});

// A second connect replaces the pending app; the first callback must not
// exchange its code with an app its consent was not given to.
test("refuses a callback whose pending app was replaced or never staged", async ({
  company,
  startConnect,
  callback
}) => {
  const first = await startConnect(sandboxOwnApp);
  await startConnect({ ...sandboxOwnApp, clientId: "other-app" });

  expect((await callback({ started: first })).location).toBe(
    `${INTEGRATIONS}?integration=ramp&error=app-missing`
  );
  expect(calls).toEqual([]);
  // The later connect can still finish.
  expect((await stored(company))!.metadata.pendingApp).toMatchObject({
    clientId: "other-app"
  });
});

// The state is spent, so its own app can never be used.
test("removes the staged app of a connect that ends without a connection", async ({
  company,
  startConnect,
  callback
}) => {
  await callback({
    started: await startConnect(sandboxOwnApp),
    query: { error: "access_denied" }
  });
  expect((await stored(company))!.metadata).not.toHaveProperty("pendingApp");

  ramp = (path) => (isToken(path) ? refused() : undefined);
  await callback({ started: await startConnect(sandboxOwnApp) });
  const row = await stored(company);
  expect(row!.metadata).not.toHaveProperty("pendingApp");
  expect(row!.active).toBe(false);
});

// A vault that cannot be read is not the same as a replaced app: connecting
// again may well work.
test("says the staged app could not be read when its vault entry is gone", async ({
  company,
  startConnect,
  callback
}) => {
  const started = await startConnect(sandboxOwnApp);
  await loseVaultEntry(company);

  expect((await callback({ started })).location).toBe(
    `${INTEGRATIONS}?integration=ramp&error=app-unreadable`
  );
  expect(calls).toEqual([]);
});

test("leaves the live connection untouched when the code exchange fails", async ({
  company,
  startConnect,
  callback
}) => {
  await callback();
  const before = await stored(company);

  ramp = (path) => (isToken(path) ? refused() : undefined);
  const { location } = await callback({
    started: await startConnect({ ...sandboxOwnApp, environment: "production" })
  });

  expect(location).toBe(
    `${INTEGRATIONS}?integration=ramp&error=token-exchange`
  );
  expect((await stored(company))!.metadata.credentials).toEqual(
    before!.metadata.credentials
  );
});

/** Links of the setup Carbon pushed to Ramp: a move pushes them again. */
const SETUP_LINKS = [
  "account",
  "costCenter",
  "costCenterField",
  "project",
  "projectField",
  "vendor"
];
/** Links of documents: what Carbon sent to Ramp, and what it imported. */
const DOCUMENT_LINKS = [
  "bill",
  "cardBillPayment",
  "charge",
  "merchant",
  "payment",
  "paymentRequest",
  "purchaseOrder",
  "reimbursement"
];

/**
 * Ramp-side ids of a connected company, its links, a warning each way and a
 * push still to send. `documents`: whether documents synced.
 */
async function seedRampState(company: Company, { documents = true } = {}) {
  const { companyId } = company;
  const patched = await getTestServiceRoleClient().rpc(
    "upsert_company_integration_patch",
    {
      p_company_id: companyId,
      p_integration_id: "ramp",
      p_metadata_patch: {
        connectionId: "conn-old",
        webhookId: "webhook-old",
        entityId: "entity-old",
        "cursors.repaymentsRepaidAt": "2026-09-01T00:00:00Z"
      },
      p_secret_patch: { webhookSecret: "old-webhook-secret" }
    }
  );
  if (patched.error) throw patched.error;
  await company.db
    .insertInto("externalIntegrationMapping")
    .values(
      [...SETUP_LINKS, ...(documents ? DOCUMENT_LINKS : [])].map(
        (entityType) => ({
          entityType,
          entityId: testId(),
          integration: "ramp",
          externalId: testId(),
          companyId
        })
      )
    )
    .execute();
  await company.db
    .insertInto("accountingSyncOperation")
    .values(
      (
        [
          ["charge", "pull-from-accounting", "Warning"],
          ["paymentRequest", "push-to-accounting", "Warning"],
          ["vendor", "push-to-accounting", "Pending"]
        ] as const
      ).map(([entityType, direction, status]) => ({
        companyId,
        integration: "ramp",
        entityType,
        entityId: testId(),
        direction,
        trigger: "webhook" as const,
        status,
        idempotencyKey: testId(),
        createdBy: USER
      }))
    )
    .execute();
}

/** What is left of that state. */
async function rampState(company: Company) {
  const [mappings, inbox] = await Promise.all([
    company.db
      .selectFrom("externalIntegrationMapping")
      .select("entityType")
      .where("companyId", "=", company.companyId)
      .where("integration", "=", "ramp")
      .execute(),
    company.db
      .selectFrom("accountingSyncOperation")
      .select(["direction", "status"])
      .where("companyId", "=", company.companyId)
      .where("integration", "=", "ramp")
      .execute()
  ]);
  const { metadata } = (await stored(company))!;
  return {
    connectionId: metadata.connectionId,
    webhookSecret: metadata.webhookSecret,
    entityId: metadata.entityId,
    cursors: metadata.cursors,
    mappings: mappings.map((m) => m.entityType).sort(),
    inbox: inbox.map((row) => `${row.direction} ${row.status}`).sort()
  };
}

/** The inbox `seedRampState` leaves. */
const SEEDED_INBOX = [
  "pull-from-accounting Warning",
  "push-to-accounting Pending",
  "push-to-accounting Warning"
];

// Ramp ids from one environment do not exist in the other. A push still to
// send stays: it is Carbon's work, for whichever environment it reaches.
test("clears the old environment's ids when an uninstalled connection with nothing synced moves to the sandbox", async ({
  company,
  startConnect,
  callback,
  uninstall
}) => {
  await callback();
  await seedRampState(company, { documents: false });
  await uninstall();

  await callback({ started: await startConnect(sandboxOwnApp) });

  expect(await rampState(company)).toEqual({
    // Created again in the sandbox by the install that follows.
    connectionId: "conn-1",
    webhookSecret: "webhook-secret",
    entityId: undefined,
    cursors: undefined,
    mappings: [],
    inbox: ["push-to-accounting Pending"]
  });
});

/** `rampState` of a company seeded by `seedRampState`, untouched. */
const seededRampState = {
  connectionId: "conn-old",
  webhookSecret: "old-webhook-secret",
  entityId: "entity-old",
  cursors: { repaymentsRepaidAt: "2026-09-01T00:00:00Z" },
  mappings: [...SETUP_LINKS, ...DOCUMENT_LINKS].sort(),
  inbox: SEEDED_INBOX
};

// A move would leave one environment's documents in the books beside the
// other's, and strand what Carbon sent there.
test("keeps a company in its environment once documents synced, even after an uninstall", async ({
  company,
  startConnect,
  callback,
  uninstall
}) => {
  await callback();
  await uninstall();
  const startedBeforeTheSync = await startConnect(sandboxOwnApp);
  await seedRampState(company);
  calls = [];

  const refusedBeforeConsent = await startConnect(sandboxOwnApp);
  expect(refusedBeforeConsent.location.searchParams.get("error")).toBe(
    "environment-synced"
  );
  expect(refusedBeforeConsent.cookie).toBe("");
  expect(calls).toEqual([]);

  expect((await callback({ started: startedBeforeTheSync })).location).toBe(
    `${INTEGRATIONS}?integration=ramp&error=environment-synced`
  );
  expect(await rampState(company)).toEqual(seededRampState);
  const row = await stored(company);
  expect(row!.metadata.credentials).toMatchObject({
    environment: "production"
  });
  expect(row!.metadata).not.toHaveProperty("pendingApp");
});

test("keeps every id when the connection is renewed in the same environment", async ({
  company,
  callback
}) => {
  await callback();
  await seedRampState(company);

  await callback();

  expect(await rampState(company)).toEqual(seededRampState);
});

// Connections made before the environment choice store none. Reading one as
// anything but production would clear a live company's links on reconnect.
test("keeps every id when a connection stored without an environment is renewed in production", async ({
  company,
  callback,
  startConnect
}) => {
  await callback();
  await seedRampState(company);
  const unstamped = await getTestServiceRoleClient().rpc(
    "upsert_company_integration_patch",
    {
      p_company_id: company.companyId,
      p_integration_id: "ramp",
      p_metadata_patch: {},
      p_secret_patch: {},
      p_metadata_remove: ["credentials.environment"]
    }
  );
  if (unstamped.error) throw unstamped.error;
  expect((await stored(company))!.metadata.credentials).not.toHaveProperty(
    "environment"
  );

  await callback({
    started: await startConnect({ environment: "production", app: "carbon" })
  });

  expect(await rampState(company)).toEqual(seededRampState);
});

// A connect that moved a live install would forget Carbon's accounting
// connection and webhook at Ramp, which only an uninstall removes.
test("refuses to move a live install to the other environment before consent", async ({
  company,
  startConnect,
  callback
}) => {
  await callback();
  await seedRampState(company);
  calls = [];

  const { location, cookie } = await startConnect(sandboxOwnApp);

  expect(location.searchParams.get("error")).toBe("environment-locked");
  expect(cookie).toBe("");
  expect(calls).toEqual([]);
  expect((await stored(company))!.metadata).not.toHaveProperty("pendingApp");
  expect(await rampState(company)).toEqual(seededRampState);
});

// A connect started before another one installed Ramp elsewhere.
test("refuses to move a live install to the other environment after consent", async ({
  company,
  startConnect,
  callback
}) => {
  const production = await startConnect({
    environment: "production",
    app: "carbon"
  });
  await callback({ started: await startConnect(sandboxOwnApp) });
  await seedRampState(company);

  expect((await callback({ started: production })).location).toBe(
    `${INTEGRATIONS}?integration=ramp&error=environment-locked`
  );
  expect(await rampState(company)).toEqual(seededRampState);
  expect((await stored(company))!.metadata.credentials).toMatchObject({
    environment: "sandbox",
    clientId: "own-app"
  });
});

// Tokens issued to Carbon's app cannot be refreshed with the company's.
test("forgets the company's own app when it reconnects through Carbon's", async ({
  company,
  startConnect,
  callback
}) => {
  const productionOwnApp = { ...sandboxOwnApp, environment: "production" };
  await callback({ started: await startConnect(productionOwnApp) });
  rampRequests = [];

  await callback({
    started: await startConnect({ environment: "production", app: "carbon" })
  });

  expect(rampRequests[0]).toEqual({
    host: "api.ramp.com",
    path: "/developer/v1/token",
    authorization: `Basic ${Buffer.from("client:secret").toString("base64")}`
  });
  const { credentials } = (await stored(company))!.metadata as {
    credentials: Record<string, unknown>;
  };
  expect(credentials).not.toHaveProperty("clientId");
  expect(credentials).not.toHaveProperty("clientSecret");
});

// A company's own Ramp app may be set up without the receipts scope: asking
// for it before the switch is on would refuse that company's reconnect.
test("asks a push-only reconnect for card receipts only once their switch is on", async ({
  company,
  startConnect,
  callback
}) => {
  const pushOnly = {
    mode: "push-only",
    environment: "production",
    app: "carbon"
  };
  const requested = async () =>
    (await startConnect(pushOnly)).location.searchParams
      .get("scope")
      ?.split(" ");
  await callback({ started: await startConnect(pushOnly) });

  expect(await requested()).not.toContain("receipts:read");

  const turnedOn = await getTestServiceRoleClient().rpc(
    "upsert_company_integration_patch",
    {
      p_company_id: company.companyId,
      p_integration_id: "ramp",
      p_metadata_patch: { pullOrderCardReceipts: "true" },
      p_secret_patch: {}
    }
  );
  if (turnedOn.error) throw turnedOn.error;

  expect(await requested()).toContain("receipts:read");
});

// The removal and the save commit together: a save the database refuses
// leaves every id of the old environment in place.
test("keeps the old environment's ids when the move's save fails", async ({
  company,
  startConnect,
  callback,
  uninstall
}) => {
  await callback({ started: await startConnect(sandboxOwnApp) });
  await seedRampState(company, { documents: false });
  await uninstall();
  const before = await rampState(company);
  await loseVaultEntry(company);

  expect(
    (
      await callback({
        started: await startConnect({
          environment: "production",
          app: "carbon"
        })
      })
    ).location
  ).toBe(`${INTEGRATIONS}?integration=ramp&error=save-failed`);
  expect(
    await company.db
      .selectFrom("externalIntegrationMapping")
      .select("entityType")
      .where("companyId", "=", company.companyId)
      .where("integration", "=", "ramp")
      .execute()
      .then((rows) => rows.map((row) => row.entityType).sort())
  ).toEqual(before.mappings);
});

// Two connects in different environments finish at once: the second reads
// what the first saved, so it is refused instead of saving production
// credentials over the sandbox's ids.
test("serializes two connects that finish at once in different environments", async ({
  company,
  startConnect,
  callback,
  uninstall,
  connect
}) => {
  await callback();
  await seedRampState(company, { documents: false });
  await uninstall();
  const sandbox = await startConnect(sandboxOwnApp);
  const production = await startConnect({
    environment: "production",
    app: "carbon"
  });

  const holder = await connect();
  const { rows } = await sql<{
    pid: number;
  }>`SELECT pg_backend_pid() AS pid`.execute(holder);
  const blocker = rows[0]!.pid;
  const finished = await holder.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${company.companyId}\x1framp`}, 0))`.execute(
      trx
    );
    const first = callback({ started: sandbox });
    await vi.waitUntil(async () => (await waiting(company.db, blocker)) === 1, {
      timeout: 15_000,
      interval: 20
    });
    const second = callback({ started: production });
    await vi.waitUntil(async () => (await waiting(company.db, blocker)) === 2, {
      timeout: 15_000,
      interval: 20
    });
    return [first, second] as const;
  });

  expect(
    (await Promise.all(finished)).map((result) => result.location)
  ).toEqual([
    INTEGRATIONS,
    `${INTEGRATIONS}?integration=ramp&error=environment-locked`
  ]);
  expect((await stored(company))!.metadata.credentials).toMatchObject({
    environment: "sandbox"
  });
  expect((await rampState(company)).mappings).toEqual([]);
});

/** How many connections wait on a lock `blocker` holds. */
async function waiting(monitor: Db, blocker: number) {
  const { rows } = await sql<{ count: number }>`
    SELECT count(*)::int AS count FROM pg_stat_activity
    WHERE ${blocker} = ANY(pg_blocking_pids(pid))
  `.execute(monitor);
  return rows[0]!.count;
}
