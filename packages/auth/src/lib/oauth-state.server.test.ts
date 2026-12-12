// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";
import {
  consumeOAuthState,
  consumeOAuthStateByValue,
  issueOAuthState
} from "./oauth-state.server";

// The module reads its configuration once, at import.
vi.hoisted(() => {
  vi.stubEnv("DOMAIN", "localhost");
  vi.stubEnv("CARBON_EDITION", "");
  vi.stubEnv("AUTH_COOKIE_SUFFIX", "");
  vi.stubEnv("SESSION_SECRET", "test-session-secret");
});

afterAll(() => vi.unstubAllEnvs());

/** The cookie value (name=value) from a Set-Cookie header, as a browser sends it. */
function cookieHeader(setCookie: string) {
  return setCookie.split(";")[0]!;
}

function requestWithCookie(cookie: string) {
  return new Request("http://localhost/api/integrations/ramp/oauth", {
    headers: { Cookie: cookie }
  });
}

const expected = {
  integrationId: "ramp",
  userId: "user-1",
  companyId: "company-1"
};

describe("OAuth state session", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-11T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["nonce", { state: "wrong-state", expected }],
    [
      "integration",
      { state: null, expected: { ...expected, integrationId: "xero" } }
    ],
    ["user", { state: null, expected: { ...expected, userId: "user-2" } }],
    [
      "company",
      { state: null, expected: { ...expected, companyId: "company-2" } }
    ]
  ])("rejects a mismatched %s", async (_label, mismatch) => {
    const issued = await issueOAuthState(expected);
    const consumed = await consumeOAuthState(
      requestWithCookie(issued.cookie),
      mismatch.state ?? issued.state,
      mismatch.expected
    );

    expect(consumed.valid).toBe(false);
  });

  it("reuses a still-fresh state so a second page load does not invalidate the first", async () => {
    const first = await issueOAuthState(expected);
    vi.advanceTimersByTime(60 * 1000);
    const second = await issueOAuthState(
      expected,
      requestWithCookie(cookieHeader(first.cookie))
    );

    expect(second.state).toBe(first.state);
  });

  // The callback stores the environment and app it reads here, so a state
  // issued for production must never serve a sandbox connect.
  it("issues a new state for another environment or app and returns it to the callback", async () => {
    const production = { ...expected, environment: "production" };
    const first = await issueOAuthState(production);
    const sandbox = {
      ...expected,
      environment: "sandbox",
      clientId: "own-app",
      pendingAppId: "pending-1"
    };
    const second = await issueOAuthState(
      sandbox,
      requestWithCookie(cookieHeader(first.cookie))
    );

    expect(second.state).not.toBe(first.state);
    const consumed = await consumeOAuthState(
      requestWithCookie(cookieHeader(second.cookie)),
      second.state,
      expected
    );
    expect(consumed.payload).toEqual({
      environment: "sandbox",
      clientId: "own-app",
      pendingAppId: "pending-1"
    });
  });
});

// One redirect URI serves every workflow piece, so their callback finds the
// state by its value instead of by an integration it cannot know yet.
describe("OAuth state found by value", () => {
  const piece = {
    integrationId: "google-calendar",
    userId: "user-1",
    companyId: "company-1",
    name: "Ops calendar",
    connectionId: "icn_1"
  };
  const owner = { userId: piece.userId, companyId: piece.companyId };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-11T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the entry holding the value, with the integration and its extras", async () => {
    const issued = await issueOAuthState(piece);
    const consumed = await consumeOAuthStateByValue(
      requestWithCookie(cookieHeader(issued.cookie)),
      issued.state,
      owner
    );

    expect(consumed.valid).toBe(true);
    expect(consumed.payload).toMatchObject({
      integrationId: "google-calendar",
      name: "Ops calendar",
      connectionId: "icn_1"
    });
  });

  it("refuses an expired state", async () => {
    const issued = await issueOAuthState(piece);
    vi.advanceTimersByTime(60 * 60 * 1000 + 1);

    const consumed = await consumeOAuthStateByValue(
      requestWithCookie(cookieHeader(issued.cookie)),
      issued.state,
      owner
    );

    expect(consumed.valid).toBe(false);
  });

  it("leaves other integrations' pending states in place", async () => {
    const ramp = await issueOAuthState(expected);
    const both = await issueOAuthState(
      piece,
      requestWithCookie(cookieHeader(ramp.cookie))
    );

    const pieceConsumed = await consumeOAuthStateByValue(
      requestWithCookie(cookieHeader(both.cookie)),
      both.state,
      owner
    );
    const rampConsumed = await consumeOAuthState(
      requestWithCookie(cookieHeader(pieceConsumed.cookie)),
      ramp.state,
      expected
    );

    expect(pieceConsumed.valid).toBe(true);
    expect(rampConsumed.valid).toBe(true);
  });

  // The account name rides the cookie into the saved connection, so a state
  // issued for one account must never serve a connect for another.
  it("issues a new state for another account instead of reusing one", async () => {
    const first = await issueOAuthState(piece);
    const second = await issueOAuthState(
      { ...piece, name: "Sales calendar", connectionId: undefined },
      requestWithCookie(cookieHeader(first.cookie))
    );

    expect(second.state).not.toBe(first.state);
    const consumed = await consumeOAuthStateByValue(
      requestWithCookie(cookieHeader(second.cookie)),
      second.state,
      owner
    );
    expect(consumed.payload?.name).toBe("Sales calendar");
    expect(consumed.payload?.connectionId).toBeUndefined();
  });
});
