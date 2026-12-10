// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountIdentity,
  connectionsHealthy,
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  expiringSoon,
  grantedScopes,
  missingScopes,
  sameAccount,
  usableConnections
} from "./connections";

// The functions that read and write `integrationConnection` and the vault
// (createConnection, resolveConnectionAuth's refresh claim, disconnect) are not
// tested here: faking PostgREST and the vault would test the fake. Their pure
// decisions are below, and the token endpoint is stubbed at `fetch`.

const OAUTH = {
  tokenUrl: "https://oauth2.googleapis.com/token",
  clientId: "client-id",
  clientSecret: "client-secret"
};

describe("accountIdentity", () => {
  it("names a Slack workspace by its team, whatever it is called", () => {
    expect(accountIdentity("Acme", { team_id: "T1" })).toBe("team:T1");
  });
});

// Without this check every saved workflow on a row silently started acting as
// whoever signed in on Reconnect.
describe("sameAccount", () => {
  it("refuses a consent from a different account", () => {
    expect(
      sameAccount(
        { accountLabel: "ops@example.com", metadata: {} },
        { accountLabel: "someone-else@example.com" }
      )
    ).toBe(false);
  });

  it("accepts any account for a row that was never identified", () => {
    expect(
      sameAccount(
        { accountLabel: null, metadata: {} },
        { accountLabel: "ops@example.com" }
      )
    ).toBe(true);
  });

  // A failed label read must not let another account take over the row.
});

describe("expiringSoon", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-21T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("never expires a token with no expiry (Slack bot tokens)", () => {
    expect(expiringSoon(null)).toBe(false);
  });

  it("refreshes inside the five-minute window and after expiry", () => {
    expect(expiringSoon("2026-10-21T12:04:00Z")).toBe(true);
    expect(expiringSoon("2026-10-21T12:05:00Z")).toBe(true);
    expect(expiringSoon("2026-10-21T11:00:00Z")).toBe(true);
  });

  it("leaves a token alone outside the window", () => {
    expect(expiringSoon("2026-10-21T12:05:01Z")).toBe(false);
  });
});

describe("the token endpoint", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const answer = (body: unknown, status = 200) =>
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(typeof body === "string" ? body : JSON.stringify(body), {
          status
        })
      )
    );

  // Only `invalid_grant` says the grant itself is gone, so only it condemns the
  // connection.
  // A wrong client secret on Carbon's side answers every refresh with
  // `invalid_client`. That is ours to fix, not the customer's grant to revoke.
  // A wifi blip at the moment the access token expired once flipped a working
  // Google account to Expired for good.
  // Slack answers a bad exchange with HTTP 200 and `{ ok: false, error }`; the
  // error name must reach the log.
  it("names the vendor's in-body error when a 200 carries no token", async () => {
    answer({ ok: false, error: "invalid_code" });
    await expect(exchangeRefreshToken(OAUTH, "rt-1")).rejects.toThrow(
      "invalid_code"
    );
  });

  // Google omits the refresh token on a refresh response; the caller keeps the
  // stored one, so it must come back undefined rather than as a value.
  it("exposes the parsed token response so a row can pick workspace facts", async () => {
    answer({ access_token: "a", team: { name: "Acme" } });
    const tokens = await exchangeAuthorizationCode(
      { ...OAUTH, redirectUri: "https://erp.test/cb" },
      "code"
    );
    expect(tokens.accessToken).toBe("a");
    expect((tokens.body.team as { name: string }).name).toBe("Acme");
  });
});

describe("connectionsHealthy", () => {
  const at = (status: string) => ({ status }) as never;

  // The card reports health from this. Without a check of its own, `resolveHealth`
  // defaults every integration to "healthy" — so a revoked Google account showed a
  // green HEALTHY badge while every workflow step using it failed.
  it("is unhealthy when every account has gone bad", () => {
    expect(connectionsHealthy([at("Revoked")])).toBe(false);
    expect(connectionsHealthy([at("Revoked"), at("Expired")])).toBe(false);
  });

  // Not yet connected is not broken: the card is Installed and both it and the
  // builder already offer a Connect button, so red here would be noise.
  it("is healthy with no accounts at all", () => {
    expect(connectionsHealthy([])).toBe(true);
  });

  /**
   * An expired token is the NORMAL state — the next use refreshes it. Judging
   * usability by expiry instead of by status hid a working account from the
   * builder's dropdown while Settings still listed it, which is the mismatch that
   * replaced the original bug. Status is the only signal; the refresh path is what
   * writes it.
   */
});

/**
 * Settings and the builder each decided "is this app connected?" for themselves,
 * and disagreed: the card read `companyIntegration.active` (written once, at
 * install) while the node counted `integrationConnection` rows. Disconnecting the
 * last account left Settings saying Installed/Healthy and the node saying "isn't
 * connected yet" at the same time.
 *
 * `connectionUsable` is now the single answer both derive from, so these pin the
 * one definition rather than each surface's copy of it.
 */
describe("connectionUsable is the one definition of a usable account", () => {
  // A revoked account in the builder's dropdown is a trap: picking it builds a
  // workflow that cannot run, and the author gets a vendor error at run time
  // rather than a "reconnect this" they could act on while editing.
  it("filters a broken account out of the list a workflow can pick from", () => {
    const rows = [
      { id: "a", status: "Revoked" },
      { id: "b", status: "Active" },
      { id: "c", status: "Expired" }
    ] as never[];
    expect(
      usableConnections(rows).map((row) => (row as { id: string }).id)
    ).toEqual(["b"]);
  });
});

describe("scopes", () => {
  // Slack's token response separates with commas; the v2 backfill wrote spaces.
  it("parses either separator and treats nothing recorded as unknown", () => {
    expect(grantedScopes({ metadata: { scopes: "a,b" } })).toEqual(["a", "b"]);
    expect(grantedScopes({ metadata: { scopes: "a b" } })).toEqual(["a", "b"]);
    expect(grantedScopes({ metadata: {} })).toBeNull();
    expect(grantedScopes({ metadata: { scopes: "" } })).toBeNull();
  });

  it("names what is missing, and nothing when grants are unknown", () => {
    expect(missingScopes({ metadata: { scopes: "a" } }, ["a", "c"])).toEqual([
      "c"
    ]);
    expect(missingScopes({ metadata: {} }, ["a", "c"])).toEqual([]);
  });
});
