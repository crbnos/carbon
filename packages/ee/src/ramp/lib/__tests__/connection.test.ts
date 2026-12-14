// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PendingOAuthApp } from "../../../integrations/pending-app";
import {
  buildRampClient,
  exchangeRampOAuthCode,
  planRampCallbackApp,
  resolveRampOAuthApp
} from "../connection";

const deploymentApp = { clientId: "carbon-app", clientSecret: "carbon-secret" };
const ownApp = { clientId: "own-app", clientSecret: "own-secret" };

const basic = (app: { clientId: string; clientSecret: string }) =>
  `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64")}`;

type Call = { url: URL; authorization?: string; body: string };

/** Stub Ramp: every request is recorded; the token endpoint mints `fresh`. */
function stubRamp(): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({
        url,
        authorization: (init?.headers as Record<string, string> | undefined)
          ?.Authorization,
        body: String(init?.body ?? "")
      });
      const body = url.pathname.endsWith("/token")
        ? { access_token: "fresh", refresh_token: "refresh", expires_in: 3600 }
        : { data: [], page: { next: null } };
      return new Response(JSON.stringify(body), { status: 200 });
    })
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("The Ramp app a connection uses", () => {
  it("uses the company's own app when the credentials carry its client id", () => {
    expect(
      resolveRampOAuthApp(
        {
          type: "oauth2",
          accessToken: "a",
          environment: "sandbox",
          ...ownApp
        },
        deploymentApp
      )
    ).toEqual(ownApp);
  });

  it("uses the deployment's app for a production connection without its own", () => {
    expect(
      resolveRampOAuthApp({ type: "oauth2", accessToken: "a" }, deploymentApp)
    ).toEqual(deploymentApp);
  });

  // The deployment's app is registered in production; its id is refused in
  // the sandbox, and an own app missing its secret must not borrow it.
  it.each([
    [
      "a sandbox connection without its own app",
      { environment: "sandbox" as const }
    ],
    ["an own app whose secret is missing", { clientId: "own-app" }]
  ])("has no app for %s", (_label, stored) => {
    expect(
      resolveRampOAuthApp(
        { type: "oauth2", accessToken: "a", ...stored },
        deploymentApp
      )
    ).toBeUndefined();
  });
});

describe("Ramp token calls follow the stored connection", () => {
  it("refreshes an own-app sandbox token at the sandbox with the own app", async () => {
    const calls = stubRamp();
    const persisted = vi.fn(async () => ({ data: {}, error: null }));
    const client = buildRampClient(
      { rpc: persisted } as unknown as SupabaseClient<Database>,
      "company-1",
      {
        type: "oauth2",
        accessToken: "stale",
        refreshToken: "the-refresh",
        expiresAt: new Date(Date.now() - 1000).toISOString(),
        environment: "sandbox",
        ...ownApp
      }
    );

    for await (const _page of client.listTransactions()) {
      // drain
    }

    expect(
      calls.map((call) => ({
        host: call.url.host,
        path: call.url.pathname,
        authorization: call.authorization
      }))
    ).toEqual([
      {
        host: "demo-api.ramp.com",
        path: "/developer/v1/token",
        authorization: basic(ownApp)
      },
      {
        host: "demo-api.ramp.com",
        path: "/developer/v1/transactions",
        authorization: "Bearer fresh"
      }
    ]);
    expect(calls[0]?.body).toContain("grant_type=refresh_token");
  });

  it("exchanges a code at the chosen environment and keeps the own app on the credentials", async () => {
    const calls = stubRamp();

    const { credentials } = await exchangeRampOAuthCode(
      "the-code",
      "https://erp.example.test/api/integrations/ramp/oauth",
      { environment: "sandbox", ownApp }
    );

    expect(calls.map((call) => [call.url.host, call.authorization])).toEqual([
      ["demo-api.ramp.com", basic(ownApp)]
    ]);
    expect(credentials).toEqual({
      type: "oauth2",
      accessToken: "fresh",
      refreshToken: "refresh",
      expiresAt: expect.any(String),
      environment: "sandbox",
      ...ownApp
    });
  });

  it("refuses a sandbox exchange without the company's own app", async () => {
    const calls = stubRamp();

    await expect(
      exchangeRampOAuthCode("the-code", "https://erp.example.test/cb", {
        environment: "sandbox"
      })
    ).rejects.toThrow(/No Ramp app/);
    expect(calls).toEqual([]);
  });
});

describe("The app a Ramp callback exchanges its code with", () => {
  const pending: PendingOAuthApp = {
    id: "pending-1",
    environment: "sandbox",
    ...ownApp
  };
  const ownAppState = {
    environment: "sandbox",
    clientId: "own-app",
    pendingAppId: "pending-1"
  };

  it("takes the environment and the pending app the signed state names", () => {
    expect(planRampCallbackApp(ownAppState, pending)).toEqual({
      environment: "sandbox",
      ownApp
    });
  });

  it("uses the deployment's app for production", () => {
    expect(planRampCallbackApp({ environment: "production" }, null)).toEqual({
      environment: "production"
    });
  });

  // A connect started before the step existed carried no environment.
  it("reads a state without an environment as production", () => {
    expect(planRampCallbackApp({}, null)).toEqual({
      environment: "production"
    });
  });

  it("refuses an environment Ramp does not have", () => {
    expect(planRampCallbackApp({ environment: "staging" }, null)).toEqual({
      error: "invalid-environment"
    });
  });

  // A later connect may have replaced the pending app; exchanging with it
  // would use an app the consent was not given to.
  it.each([
    ["the deployment's app in the sandbox", { environment: "sandbox" }, null],
    ["a missing pending app", ownAppState, null],
    [
      "another connect's pending app",
      ownAppState,
      { ...pending, id: "pending-2" }
    ],
    [
      "a pending app for another environment",
      ownAppState,
      { ...pending, environment: "production" }
    ],
    [
      "a pending app with another client id",
      ownAppState,
      { ...pending, clientId: "other-app" }
    ],
    [
      "a state that names no pending app",
      { ...ownAppState, pendingAppId: undefined },
      pending
    ]
  ])("refuses %s", (_label, state, stored) => {
    expect(planRampCallbackApp(state, stored)).toEqual({
      error: "app-missing"
    });
  });
});
