// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  hasOnshapeIntegration,
  isOnshapeCustomerAppIntegrationId,
  isOnshapeIntegrationId,
  normalizeOnshapeUrl
} from "./connection";
import { isOnshapePanelIntegrationId } from "./integration-id";

const SYNC_APP = {
  ONSHAPE_CLIENT_ID: "public-client",
  ONSHAPE_CLIENT_SECRET: "public-secret"
};
const PANEL_APP = {
  ONSHAPE_V2_CLIENT_ID: "panel-client",
  ONSHAPE_V2_CLIENT_SECRET: "panel-secret"
};

/** The module as an instance with these apps loads it: `@carbon/env` reads
 *  the environment once. Both apps unless told otherwise. */
async function oauthWith(
  apps: Record<string, string> = { ...SYNC_APP, ...PANEL_APP }
) {
  vi.resetModules();
  const unset = Object.keys({ ...SYNC_APP, ...PANEL_APP }).map(
    (name): [string, string | undefined] => [name, undefined]
  );
  const env: Record<string, string | undefined> = {
    ERP_URL: "https://itar.carbon.ms",
    ONSHAPE_OAUTH_REDIRECT_URL:
      "https://app.carbon.ms/api/integrations/onshape/oauth",
    ONSHAPE_V2_OAUTH_REDIRECT_URL:
      "https://app.carbon.ms/api/integrations/onshape-v2/oauth",
    ...Object.fromEntries(unset),
    ...apps
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  return import("./oauth");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const government = {
  baseUrl: "https://acme.onshape.example",
  clientId: "gov-client",
  clientSecret: "gov-secret"
};

describe("normalizeOnshapeUrl", () => {
  it("reduces a typed tenant address to its https origin", () => {
    expect(normalizeOnshapeUrl("acme.onshape.example")).toBe(
      "https://acme.onshape.example"
    );
    expect(
      normalizeOnshapeUrl("  https://acme.onshape.example/documents?x=1 ")
    ).toBe("https://acme.onshape.example");
  });

  it("refuses anything that would send tokens without TLS", () => {
    expect(normalizeOnshapeUrl("http://acme.onshape.example")).toBeNull();
    expect(normalizeOnshapeUrl("")).toBeNull();
    expect(normalizeOnshapeUrl(undefined)).toBeNull();
  });
});

describe("getOnshapeOAuthConfig", () => {
  it("uses this instance's public app for the standard integration", async () => {
    const { getOnshapeOAuthConfig } = await oauthWith();
    expect(getOnshapeOAuthConfig("onshape", {})).toEqual({
      clientId: "public-client",
      clientSecret: "public-secret",
      redirectUri: "https://app.carbon.ms/api/integrations/onshape/oauth",
      baseUrl: "https://cad.onshape.com",
      authorizeUrl: "https://oauth.onshape.com/oauth/authorize",
      tokenUrl: "https://oauth.onshape.com/oauth/token"
    });
  });

  it("uses the panel's own app for Onshape V2", async () => {
    const { getOnshapeOAuthConfig } = await oauthWith();
    expect(getOnshapeOAuthConfig("onshape-v2", {})).toEqual({
      clientId: "panel-client",
      clientSecret: "panel-secret",
      redirectUri: "https://app.carbon.ms/api/integrations/onshape-v2/oauth",
      baseUrl: "https://cad.onshape.com",
      authorizeUrl: "https://oauth.onshape.com/oauth/authorize",
      tokenUrl: "https://oauth.onshape.com/oauth/token"
    });
  });

  it("never lends the sync app's client to the panel", async () => {
    const { getOnshapeOAuthConfig } = await oauthWith(SYNC_APP);
    expect(getOnshapeOAuthConfig("onshape-v2", {})).toBeNull();
    expect(getOnshapeOAuthConfig("onshape", {})?.clientId).toBe(
      "public-client"
    );
  });

  it("never lends the panel's client to the sync integration", async () => {
    const { getOnshapeOAuthConfig } = await oauthWith(PANEL_APP);
    expect(getOnshapeOAuthConfig("onshape", {})).toBeNull();
    expect(getOnshapeOAuthConfig("onshape-v2", {})?.clientId).toBe(
      "panel-client"
    );
  });

  it("uses the customer's private app and tenant for Government", async () => {
    const { getOnshapeOAuthConfig } = await oauthWith();
    expect(getOnshapeOAuthConfig("onshape-government", government)).toEqual({
      clientId: "gov-client",
      clientSecret: "gov-secret",
      redirectUri:
        "https://itar.carbon.ms/api/integrations/onshape-government/oauth",
      baseUrl: "https://acme.onshape.example",
      authorizeUrl: "https://acme.onshape.example/oauth/authorize",
      tokenUrl: "https://acme.onshape.example/oauth/token"
    });
  });

  it("gives the Government panel its own private app and callback", async () => {
    const { getOnshapeOAuthConfig } = await oauthWith();
    expect(getOnshapeOAuthConfig("onshape-v2-government", government)).toEqual({
      clientId: "gov-client",
      clientSecret: "gov-secret",
      redirectUri:
        "https://itar.carbon.ms/api/integrations/onshape-v2-government/oauth",
      baseUrl: "https://acme.onshape.example",
      authorizeUrl: "https://acme.onshape.example/oauth/authorize",
      tokenUrl: "https://acme.onshape.example/oauth/token"
    });
  });

  it("never lends the panel's environment client to the Government panel", async () => {
    const { getOnshapeOAuthConfig } = await oauthWith();
    expect(getOnshapeOAuthConfig("onshape-v2-government", {})).toBeNull();
  });

  it("is unconfigured until every Government field is present", async () => {
    const { getOnshapeOAuthConfig } = await oauthWith();
    for (const key of Object.keys(government)) {
      expect(
        getOnshapeOAuthConfig("onshape-government", {
          ...government,
          [key]: ""
        })
      ).toBeNull();
    }
  });
});

describe("getOnshapeAuthorizeUrl", () => {
  it("targets the Government tenant's own address with space-delimited scopes", async () => {
    const { getOnshapeAuthorizeUrl, getOnshapeOAuthConfig } = await oauthWith();
    const config = getOnshapeOAuthConfig("onshape-government", government)!;
    const url = new URL(getOnshapeAuthorizeUrl(config, "state-123"));
    expect(url.origin + url.pathname).toBe(
      "https://acme.onshape.example/oauth/authorize"
    );
    expect(url.searchParams.get("client_id")).toBe("gov-client");
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.search).toContain("scope=OAuth2Read%20OAuth2Write");
  });
});

describe("integration identity", () => {
  it("recognises both Onshape integrations and nothing else", () => {
    expect(isOnshapeIntegrationId("onshape")).toBe(true);
    expect(isOnshapeIntegrationId("onshape-government")).toBe(true);
    expect(isOnshapeIntegrationId("jira")).toBe(false);
    expect(hasOnshapeIntegration(new Set(["onshape-government"]))).toBe(true);
    expect(hasOnshapeIntegration(new Set(["jira"]))).toBe(false);
  });

  it("keeps the panel grants out of the sync connections", () => {
    expect(isOnshapeIntegrationId("onshape-v2")).toBe(false);
    expect(isOnshapeIntegrationId("onshape-v2-government")).toBe(false);
    expect(isOnshapePanelIntegrationId("onshape-v2")).toBe(true);
    expect(isOnshapePanelIntegrationId("onshape-v2-government")).toBe(true);
    expect(isOnshapePanelIntegrationId("onshape-government")).toBe(false);
  });

  it("treats only the Government ids as customer-owned apps", () => {
    expect(isOnshapeCustomerAppIntegrationId("onshape-government")).toBe(true);
    expect(isOnshapeCustomerAppIntegrationId("onshape-v2-government")).toBe(
      true
    );
    expect(isOnshapeCustomerAppIntegrationId("onshape")).toBe(false);
    expect(isOnshapeCustomerAppIntegrationId("onshape-v2")).toBe(false);
  });
});
