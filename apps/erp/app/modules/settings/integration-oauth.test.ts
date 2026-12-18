// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  buildIntegrationOAuthUrl,
  installsOnlyThroughConsent,
  pickXeroConnection,
  planIntegrationConnect,
  planIntegrationConnectApp,
  takesRoleSlot,
  xeroAuthEventId
} from "./settings.service";

describe("integration OAuth URL", () => {
  it("requires a server-issued state", async () => {
    expect(
      buildIntegrationOAuthUrl(
        {
          authUrl: "https://provider.example.com/authorize",
          clientId: "client-1",
          redirectUri: "/api/integrations/ramp/oauth",
          scopes: ["accounting:read"]
        },
        undefined,
        "https://erp.example.com"
      )
    ).toBeNull();
  });

  it("includes the issued state and canonical callback parameters", async () => {
    const result = buildIntegrationOAuthUrl(
      {
        authUrl: "https://provider.example.com/authorize",
        clientId: "client-1",
        redirectUri: "/api/integrations/ramp/oauth",
        scopes: ["accounting:read", "offline_access"]
      },
      "server-state",
      "https://erp.example.com"
    );
    const url = new URL(result!);

    expect(url.searchParams.get("client_id")).toBe("client-1");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://erp.example.com/api/integrations/ramp/oauth"
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("server-state");
    expect(url.searchParams.get("scope")).toBe(
      "accounting:read offline_access"
    );
  });
});

describe("planIntegrationConnect", () => {
  const plan = (
    overrides: Partial<Parameters<typeof planIntegrationConnect>[0]> = {}
  ) =>
    planIntegrationConnect({
      integrationId: "ramp",
      scopes: ["accounting:write"],
      modes: [
        { id: "provider", scopes: ["accounting:write"] },
        { id: "push-only", scopes: ["bills:write"] }
      ],
      requestedMode: "push-only",
      roleIds: ["ramp", "brex"],
      activeIds: [],
      ...overrides
    });

  it("asks for the integration's own scopes when it has no modes", () => {
    expect(plan({ modes: [], requestedMode: "provider" })).toEqual({
      mode: undefined,
      scopes: ["accounting:write"]
    });
  });

  it.each(["nonsense", "", null])("refuses the mode %j", (requestedMode) => {
    expect(plan({ requestedMode })).toEqual({ error: "invalid-mode" });
  });

  it("refuses while another integration holds the role", () => {
    expect(plan({ activeIds: ["xero", "brex"] })).toEqual({
      error: "role-conflict",
      conflictsWith: "brex"
    });
  });

  it("lets the integration that holds the role reconnect, beside other roles'", () => {
    expect(plan({ activeIds: ["ramp", "xero", null] })).toMatchObject({
      mode: "push-only"
    });
  });

  // A setting's scopes wait for the setting: a company app set up without
  // them would otherwise be refused at consent.
  describe("a mode's setting scopes", () => {
    const modes = [
      { id: "provider", scopes: ["accounting:write"] },
      {
        id: "push-only",
        scopes: ["bills:write"],
        settingScopes: { pullReceipts: ["receipts:read"] }
      }
    ];

    it.each([
      ["no install", undefined],
      ["the setting not stored", { syncMode: "push-only" }],
      ["the setting off", { pullReceipts: "false" }]
    ])("are not asked for with %s", (_, stored) => {
      expect(plan({ modes, stored })).toEqual({
        mode: "push-only",
        scopes: ["bills:write"]
      });
    });

    it.each([["true"], [true]])(
      "are asked for once the setting is stored on (%j)",
      (value) => {
        expect(plan({ modes, stored: { pullReceipts: value } })).toEqual({
          mode: "push-only",
          scopes: ["bills:write", "receipts:read"]
        });
      }
    );

    it("belong only to their own mode", () => {
      expect(
        plan({
          modes,
          requestedMode: "provider",
          stored: { pullReceipts: "true" }
        })
      ).toEqual({ mode: "provider", scopes: ["accounting:write"] });
    });
  });

  it("gives OEE providers no slot to take", () => {
    expect(
      (["accounting", "spend", "oee", undefined] as const).map(takesRoleSlot)
    ).toEqual([true, true, false, false]);
  });
});

describe("planIntegrationConnectApp", () => {
  const step = {
    environments: [
      { id: "production", authUrl: "https://app.provider.example/authorize" },
      {
        id: "sandbox",
        authUrl: "https://demo.provider.example/authorize",
        testData: true
      }
    ],
    carbonAppEnvironment: "production"
  };
  const plan = (
    overrides: Partial<Parameters<typeof planIntegrationConnectApp>[0]> = {}
  ) =>
    planIntegrationConnectApp({
      step,
      carbonClientId: "carbon-app",
      environment: "sandbox",
      app: "own",
      clientId: " own-app ",
      clientSecret: "own-secret",
      testCompany: true,
      ...overrides
    });

  it("sends the company's own app to the chosen environment's consent", () => {
    expect(plan()).toEqual({
      environment: "sandbox",
      authorize: {
        authUrl: "https://demo.provider.example/authorize",
        clientId: "own-app"
      },
      ownApp: { clientId: "own-app", clientSecret: "own-secret" }
    });
  });

  it("uses the deployment's app in the environment it is registered in", () => {
    expect(plan({ environment: "production", app: "carbon" })).toEqual({
      environment: "production",
      authorize: {
        authUrl: "https://app.provider.example/authorize",
        clientId: "carbon-app"
      }
    });
  });

  it.each(["staging", "", undefined])(
    "refuses the environment %j",
    (environment) => {
      expect(plan({ environment })).toEqual({ error: "invalid-environment" });
    }
  );

  // The deployment's app is refused in any other environment, and only after
  // the customer has been sent there.
  it.each([
    ["in the sandbox", { app: "carbon" }],
    [
      "on a deployment without one",
      { environment: "production", app: "carbon", carbonClientId: "" }
    ],
    ["named by an unknown choice", { app: "theirs" }]
  ])("refuses the deployment's app %s", (_label, overrides) => {
    expect(plan(overrides)).toEqual({ error: "invalid-app" });
  });

  it.each([
    ["without its client id", { clientId: "  " }],
    ["without its client secret", { clientSecret: undefined }],
    // The client id rides the state cookie, which a browser drops past 4 KB.
    ["with a client id past 256 characters", { clientId: "a".repeat(257) }],
    [
      "with a client secret past 256 characters",
      { clientSecret: "s".repeat(257) }
    ]
  ])("refuses an own app %s", (_label, overrides) => {
    expect(plan(overrides)).toEqual({ error: "app-required" });
  });

  it("takes a client id of 256 characters", () => {
    expect(plan({ clientId: "a".repeat(256) })).toMatchObject({
      ownApp: { clientId: "a".repeat(256) }
    });
  });

  // Moving a live install would forget its connection and webhook at the
  // provider instead of removing them; only an uninstall does that.
  it("refuses to move a live install to another environment", () => {
    expect(
      plan({ installed: { active: true, environment: "production" } })
    ).toEqual({ error: "environment-locked" });
  });

  // Its documents would sit in the books beside the other environment's.
  it("refuses to move a company whose documents synced", () => {
    expect(
      plan({
        installed: { active: false, environment: "production", synced: true }
      })
    ).toEqual({ error: "environment-synced" });
  });

  it.each([
    ["an uninstalled one", { active: false, environment: "production" }],
    [
      "an uninstalled one with nothing synced",
      { active: false, environment: "production", synced: false }
    ],
    [
      "a live install there that synced",
      { active: true, environment: "sandbox", synced: true }
    ],
    ["no install", undefined]
  ])("connects in the sandbox with %s", (_label, installed) => {
    expect(plan({ installed })).toMatchObject({ environment: "sandbox" });
  });

  // The provider's demo data posts to the company's books like real data.
  it.each([false, undefined])(
    "refuses the sandbox when the company is not confirmed a test company (%j)",
    (testCompany) => {
      expect(plan({ testCompany })).toEqual({
        error: "test-company-required"
      });
    }
  );

  it("connects production without the confirmation", () => {
    expect(
      plan({ environment: "production", app: "carbon", testCompany: false })
    ).toMatchObject({ environment: "production" });
  });
});

describe("installsOnlyThroughConsent", () => {
  const oauth = { clientId: "", redirectUri: "/callback" };

  it.each([
    ["an OAuth install with modes", { oauth, modes: [{}] }, false, true],
    [
      "an OAuth install with a connect step",
      { oauth, connectStep: {} },
      false,
      true
    ],
    [
      "an installed one, saving its settings",
      { oauth, connectStep: {} },
      true,
      false
    ],
    ["a plain OAuth install", { oauth }, false, false],
    ["an OAuth install with no modes", { oauth, modes: [] }, false, false],
    ["an install without OAuth", { connectStep: {} }, false, false]
  ])("%s: %s", (_label, integration, active, expected) => {
    expect(installsOnlyThroughConsent(integration, active)).toBe(expected);
  });
});

describe("pickXeroConnection", () => {
  const jwt = (claims: object) =>
    `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
  const connections = [
    { id: "c-old", authEventId: "evt-1", tenantId: "t-us", tenantName: "US" },
    { id: "c-new", authEventId: "evt-2", tenantId: "t-uk", tenantName: "UK" }
  ];

  it("reads the auth event id from the access token", () => {
    expect(xeroAuthEventId(jwt({ authentication_event_id: "evt-2" }))).toBe(
      "evt-2"
    );
    expect(xeroAuthEventId("not-a-jwt")).toBeNull();
  });

  it("takes the organisation picked in this authorisation, not the first listed", () => {
    expect(pickXeroConnection(connections, "evt-2")?.tenantId).toBe("t-uk");
  });

  it("falls back to the first connection when the event is unknown", () => {
    expect(pickXeroConnection(connections, null)?.tenantId).toBe("t-us");
    expect(pickXeroConnection([], "evt-2")).toBeNull();
  });
});
