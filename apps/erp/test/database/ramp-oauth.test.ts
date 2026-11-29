// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The Ramp OAuth callback, end to end but for Ramp's own API.
import { issueOAuthState } from "@carbon/auth/oauth-state.server";
import { resolveIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { loader } from "~/routes/api+/integrations.ramp.oauth";
import { alwaysPostFixture, type Fixture } from "./fixtures/always-post";
import {
  localServiceRoleClient,
  postgrestTest
} from "./fixtures/local-supabase";
import { employeeSession } from "./fixtures/session";

type Answer = (path: string, method: string) => Response | undefined;

/** The calls made to Ramp, as `METHOD path`. */
let calls: string[];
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
  vi.stubEnv("RAMP_CLIENT_ID", "client");
  vi.stubEnv("RAMP_CLIENT_SECRET", "secret");
  calls = [];
  ramp = () => undefined;
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (["localhost", "127.0.0.1"].includes(url.hostname))
      return refusedSave(url.pathname) ?? real(input, init);
    if (url.hostname !== "api.ramp.com")
      throw new Error(`Unexpected call to ${url}`);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}`);
    return ramp(url.pathname, method) ?? healthy(url.pathname, method);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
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
}) => Promise<{ location: string; cookie: string; state: string }>;

const oauthTest = (
  name: string,
  run: (f: Fixture, callback: Callback) => Promise<void>
) =>
  postgrestTest(name, async () => {
    const f = await alwaysPostFixture();
    try {
      const session = await employeeSession(f, [
        {
          module: "Settings",
          page: "settings.integrations",
          level: "Edit"
        }
      ]);
      const callback: Callback = async ({
        mode,
        state,
        query = {},
        replay
      }: NonNullable<Parameters<Callback>[0]> = {}) => {
        const issued = await issueOAuthState({
          integrationId: "ramp",
          userId: session.userId,
          companyId: f.companyId,
          mode
        });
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
      await run(f, callback);
    } finally {
      await f.cleanup();
    }
  });

/** What was stored, secrets and all. */
async function stored(f: Fixture) {
  const row = await f.db
    .selectFrom("companyIntegration")
    .select(["metadata", "secretRef", "active"])
    .where("id", "=", "ramp")
    .where("companyId", "=", f.companyId)
    .executeTakeFirst();
  if (!row) return undefined;
  const metadata = (await resolveIntegrationSecrets(
    localServiceRoleClient()!,
    f.companyId,
    "ramp",
    row.metadata as never,
    row.secretRef
  )) as Record<string, unknown>;
  return { active: row.active, metadata, column: JSON.stringify(row.metadata) };
}

oauthTest(
  "stores what Ramp granted, its tokens in the vault, and only once",
  async (f, callback) => {
    const forged = await callback({ state: "forged" });
    expect(forged.location).toBe(
      `${INTEGRATIONS}?integration=ramp&error=invalid-state`
    );
    expect(forged.cookie).toContain("carbon-oauth-state=");
    expect(calls).toEqual([]);
    expect(await stored(f)).toBeUndefined();

    const first = await callback();
    expect(first.location).toBe(INTEGRATIONS);
    const row = await stored(f);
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
  }
);

// A mode the user could edit would let push-only's narrow consent record a
// provider install.
oauthTest(
  "takes the mode from the signed state and never from the query",
  async (f, callback) => {
    await callback({ query: { mode: "push-only" } });
    expect((await stored(f))!.metadata).not.toHaveProperty("syncMode");
    ramp = (path, method) =>
      isConnections(path, method)
        ? Response.json(connectedTo("Rillet"))
        : undefined;
    await callback({ mode: "push-only", query: { mode: "provider" } });
    expect((await stored(f))!.metadata).toMatchObject({
      syncMode: "push-only",
      accountingConnectionProvider: "Rillet"
    });
  }
);

// The grant is already valid here: an informational read must not strand it.
oauthTest(
  "completes the install when Ramp's connections cannot be read",
  async (f, callback) => {
    ramp = (path, method) =>
      isConnections(path, method)
        ? Response.json({ error: "DEVELOPER_7100" }, { status: 403 })
        : undefined;
    const { location } = await callback({ mode: "push-only" });
    expect(location).toBe(INTEGRATIONS);
    expect((await stored(f))!.metadata).not.toHaveProperty(
      "accountingConnectionProvider"
    );
  }
);

const refused = () =>
  Response.json({ error: "provider-controlled detail" }, { status: 400 });

// Only a stable code crosses the URL, never Ramp's text.
oauthTest("answers each failure with its own code", async (f, callback) => {
  const failsWith = async (error: string, mode?: string) =>
    expect((await callback({ mode })).location).toBe(
      `${INTEGRATIONS}?integration=ramp&error=${error}`
    );
  expect((await callback({ query: { error: "access_denied" } })).location).toBe(
    `${INTEGRATIONS}?integration=ramp&error=denied`
  );

  ramp = (path) => (isToken(path) ? refused() : undefined);
  await failsWith("token-exchange");
  expect(await stored(f)).toBeUndefined();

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
