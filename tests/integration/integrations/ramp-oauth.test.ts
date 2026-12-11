// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"RAMP_CLIENT_ID":"client","RAMP_CLIENT_SECRET":"secret"}

// The Ramp connect start and OAuth callback, end to end but for Ramp's own API.
import { issueOAuthState } from "@carbon/auth/oauth-state.server";
import { resolveIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import { type Company, USER } from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import { employeeSession } from "@tests/helpers/session";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test as base } from "@tests/helpers/test";
import { afterEach, beforeEach, vi } from "vitest";
import { action as connectAction } from "~/routes/api+/integrations.$id.connect";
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

type Connect = (form: Record<string, string>) => Promise<Started>;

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
    return async (form) => {
      const response = (await connectAction({
        request: new Request("http://localhost/api/integrations/ramp/connect", {
          method: "POST",
          headers: { Cookie: session.headers.Cookie },
          body: new URLSearchParams({ mode: "provider", ...form })
        }),
        params: { id: "ramp" }
      } as never)) as Response;
      const location = new URL(response.headers.get("Location")!);
      return {
        location,
        cookie: response.headers.get("Set-Cookie") ?? "",
        state: location.searchParams.get("state") ?? ""
      };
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
  const metadata = (await resolveIntegrationSecrets(
    getTestServiceRoleClient(),
    company.companyId,
    "ramp",
    row.metadata as never,
    row.secretRef
  )) as Record<string, unknown>;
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
  // Another spend integration holds the company's one active slot.
  saveError = { status: 409, code: "23505" };
  await failsWith("role-conflict");
  saveError = { status: 500, code: "XX000" };
  await failsWith("save-failed");
});

const ownApp = { clientId: "own-app", clientSecret: "own-app-secret" };
const sandboxOwnApp = { environment: "sandbox", app: "own", ...ownApp };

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
  expect(await refusal({ environment: "sandbox", app: "carbon" })).toBe(
    "invalid-app"
  );
  expect(await refusal({ ...sandboxOwnApp, clientSecret: "" })).toBe(
    "app-required"
  );
  expect(await refusal({ ...sandboxOwnApp, environment: "staging" })).toBe(
    "invalid-environment"
  );
  expect(await refusal({ ...sandboxOwnApp, mode: "nonsense" })).toBe(
    "invalid-mode"
  );
  expect(await stored(company)).toBeUndefined();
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
  startConnect,
  callback
}) => {
  const first = await startConnect(sandboxOwnApp);
  await startConnect({ ...sandboxOwnApp, clientId: "other-app" });

  expect((await callback({ started: first })).location).toBe(
    `${INTEGRATIONS}?integration=ramp&error=app-missing`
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
    started: await startConnect(sandboxOwnApp)
  });

  expect(location).toBe(
    `${INTEGRATIONS}?integration=ramp&error=token-exchange`
  );
  expect((await stored(company))!.metadata.credentials).toEqual(
    before!.metadata.credentials
  );
});

/** Ramp-side ids of a connected company, and the links of what it imported. */
async function seedRampState(company: Company) {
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
      ["vendor", "account", "charge"].map((entityType) => ({
        entityType,
        entityId: testId(),
        integration: "ramp",
        externalId: testId(),
        companyId
      }))
    )
    .execute();
  await company.db
    .insertInto("accountingSyncOperation")
    .values({
      companyId,
      integration: "ramp",
      entityType: "charge",
      entityId: testId(),
      direction: "pull-from-accounting",
      trigger: "webhook",
      status: "Warning",
      idempotencyKey: testId(),
      createdBy: USER
    })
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
      .orderBy("entityType")
      .execute(),
    company.db
      .selectFrom("accountingSyncOperation")
      .select("id")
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
    mappings: mappings.map((m) => m.entityType),
    inbox: inbox.length
  };
}

// Ramp ids from one environment do not exist in the other. Links of what
// Carbon imported stay: they guard against importing it twice.
test("clears the old environment's ids when the connection moves to the sandbox", async ({
  company,
  startConnect,
  callback
}) => {
  await callback();
  await seedRampState(company);

  await callback({ started: await startConnect(sandboxOwnApp) });

  expect(await rampState(company)).toEqual({
    // Created again in the sandbox by the install that follows.
    connectionId: "conn-1",
    webhookSecret: "webhook-secret",
    entityId: undefined,
    cursors: undefined,
    mappings: ["charge"],
    inbox: 0
  });
});

/** `rampState` of a company seeded by `seedRampState`, untouched. */
const seededRampState = {
  connectionId: "conn-old",
  webhookSecret: "old-webhook-secret",
  entityId: "entity-old",
  cursors: { repaymentsRepaidAt: "2026-09-01T00:00:00Z" },
  mappings: ["account", "charge", "vendor"],
  inbox: 1
};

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
