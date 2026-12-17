// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise","QUICKBOOKS_CLIENT_ID":"client","QUICKBOOKS_CLIENT_SECRET":"secret"}

// The QuickBooks Online settings screens, end to end but for Intuit's own API.
import { issueOAuthState } from "@carbon/auth/oauth-state.server";
import { type Company, USER } from "@tests/helpers/company";
import { employeeSession } from "@tests/helpers/session";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test as base } from "@tests/helpers/test";
import { afterEach, beforeEach, describe, vi } from "vitest";
// The callback reads the stored integration through `api`, bound here.
import "~/modules/carbon.server";
import * as settings from "~/modules/settings/settings.server";
import {
  getProviderTaxRateOptions,
  upsertCompanyIntegration
} from "~/modules/settings/settings.service";
import { loader as oauthCallback } from "~/routes/api+/integrations.quickbooks.oauth";

/** Intuit's answer to a read of `/v3/company/<realm>/<path>` or a token call. */
let intuit: (path: string, query: string) => Response | undefined;

beforeEach(() => {
  intuit = () => undefined;
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (["localhost", "127.0.0.1"].includes(url.hostname))
      return real(input, init);
    if (url.hostname.endsWith(".xero.com"))
      return new Response("down", { status: 400 });
    if (!url.hostname.endsWith(".intuit.com"))
      throw new Error(`Unexpected call to ${url}`);
    const path = url.pathname.replace(/^\/v3\/company\/[^/]+/, "");
    return (
      intuit(path, url.searchParams.get("query") ?? "") ??
      Response.json(
        path.endsWith("/tokens/bearer")
          ? { access_token: "access", refresh_token: "refresh", expires_in: 60 }
          : { QueryResponse: {}, Preferences: {} }
      )
    );
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const refused = () =>
  Response.json(
    { Fault: { Error: [{ Message: "refused" }] } },
    { status: 400 }
  );

/** An install as the callback leaves it, its tokens in the vault. */
const connect = async (company: Company, id = "quickbooks") => {
  const saved = await upsertCompanyIntegration(getTestServiceRoleClient(), {
    id,
    active: true,
    metadata: {
      credentials: {
        type: "oauth2",
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: "2999-01-01T00:00:00.000Z",
        providerMetadata: { realmId: "realm-1", tenantId: "tenant-1" }
      },
      settings: { syncEnabled: false }
    },
    companyId: company.companyId,
    updatedBy: USER
  });
  if (saved.error) throw saved.error;
};

const INTEGRATIONS = { "settings.integrations": "all" } as const;

const test = base.extend("session", async ({ company }) =>
  employeeSession(company, [
    { module: "Settings", page: "settings.integrations", level: "Edit" }
  ])
);

describe("the QuickBooks connection", () => {
  /** Where Intuit's redirect back sends the browser. */
  const callback = async (
    company: Company,
    session: { userId: string; headers: { Cookie: string } },
    /** Appended, so its `state` wins over the one issued. */
    query: string
  ) => {
    const issued = await issueOAuthState({
      integrationId: "quickbooks",
      userId: session.userId,
      companyId: company.companyId
    });
    const url = new URL("http://localhost/api/integrations/quickbooks/oauth");
    url.search = `state=${encodeURIComponent(issued.state)}&${query}`;
    const response = (await oauthCallback({
      request: new Request(url, {
        headers: {
          Cookie: [session.headers.Cookie, issued.cookie]
            .map((cookie) => cookie.split(";")[0])
            .join("; ")
        }
      }),
      params: {}
    } as never)) as Response;
    const location = new URL(response.headers.get("Location") ?? "about:blank");
    return {
      location: location.pathname + location.search,
      cookie: response.headers.get("Set-Cookie")
    };
  };

  test.for([
    {
      when: "the person refuses it in QuickBooks",
      query: "error=access_denied",
      reason: "denied"
    },
    {
      when: "the state is not the one issued",
      query: "code=code&realmId=realm-1&state=another",
      reason: "invalid-state"
    },
    {
      when: "QuickBooks names no company",
      query: "code=code",
      reason: "invalid-response"
    },
    {
      when: "QuickBooks refuses the code",
      query: "code=code&realmId=realm-1",
      token: refused,
      reason: "token-exchange"
    },
    {
      // A route's own user client reaches nothing in a test.
      when: "the connection cannot be saved",
      query: "code=code&realmId=realm-1",
      reason: "save-failed"
    }
  ])(
    "returns to the integrations page with the reason when $when",
    async ({ query, token, reason }, { company, session }) => {
      intuit = (path) =>
        path.endsWith("/tokens/bearer") ? token?.() : undefined;

      expect(await callback(company, session, query)).toEqual({
        location: `/x/settings/integrations?integration=quickbooks&error=${reason}`,
        // The state is used up either way.
        cookie: expect.stringContaining("oauth")
      });
    }
  );
});

describe("dimension sync", () => {
  test("names the targets QuickBooks offers when it refuses one", async ({
    as,
    company
  }) => {
    await connect(company);

    const result = await settings.updateDimensionSync(
      as.employee(INTEGRATIONS),
      {
        integrationId: "quickbooks",
        slots: [{ dimensionId: "location", target: "Class" }],
        onUnmappedDimensionValue: "warn"
      }
    );

    expect(result).toBeRefused({
      category: "rule",
      message:
        'Invalid dimension slot configuration. Unknown provider target "Class". The provider offers: class, department.'
    });
  });
});

describe("the tax directions shown after a failed read", () => {
  test.for([
    // A US company maps sales codes only: purchases would show its mapped
    // codes as unmapped.
    { provider: "quickbooks", directions: ["sales"] },
    { provider: "xero", directions: ["sales", "purchase"] }
  ])(
    "are $directions for $provider",
    async ({ provider, directions }, { company }) => {
      await connect(company, provider);
      intuit = refused;

      expect(
        await getProviderTaxRateOptions(
          getTestServiceRoleClient(),
          company.companyId,
          provider
        )
      ).toMatchObject({ optionsError: true, directions });
    }
  );
});
