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
  clearConsolePinIns,
  pinEligibilityOf,
  readConsolePinInCookieUnverified,
  setConsolePinActivity,
  setConsolePinIn
} from "./console-pin.server";

// The module reads its configuration once, at import, and builds a Supabase
// client there.
vi.hoisted(() => {
  vi.stubEnv("DOMAIN", "localhost");
  vi.stubEnv("CARBON_EDITION", "");
  vi.stubEnv("AUTH_COOKIE_SUFFIX", "");
  vi.stubEnv("CONTROLLED_ENVIRONMENT", "");
  vi.stubEnv("SESSION_SECRET", "test-session-secret");
  vi.stubEnv("SUPABASE_URL", "http://supabase.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "anon-key");
});

afterAll(() => vi.unstubAllEnvs());

const companyId = "company-1";
const terminal = "terminal-user";
const operator = {
  userId: "operator-1",
  name: "Op One",
  avatarUrl: null,
  pinnedAt: 0
};

function cookieValue(setCookie: string) {
  return setCookie.split(";")[0]!;
}

function requestWithCookie(cookie: string) {
  return new Request("http://localhost/x/operations", {
    headers: { Cookie: cookie }
  });
}

describe("console pin-in cookie", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-26T12:00:00Z"));
    operator.pinnedAt = Date.now();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("rejects a hand-crafted unsigned (legacy) cookie", async () => {
    const forged = encodeURIComponent(
      JSON.stringify({ ...operator, userId: "someone-else" })
    );
    const read = await readConsolePinInCookieUnverified(
      requestWithCookie(`console-pin-${companyId}=${forged}`),
      companyId,
      terminal
    );
    expect(read).toBeNull();
  });

  // The two tests around this one send values react-router cannot decode, so
  // they read as null with or without a signature. This one is exactly what an
  // UNSIGNED cookie would serialize to — correct shape, company, terminal and
  // a fresh pinnedAt — so only the missing signature can reject it.
  it("is bound to the company and the terminal session user", async () => {
    const cookie = cookieValue(
      await setConsolePinIn(companyId, terminal, operator)
    );
    // Renamed to another company's cookie name: the signature still verifies
    // (it covers the value only), the embedded companyId does not.
    const renamed = cookie.replace(
      `console-pin-${companyId}`,
      "console-pin-company-2"
    );
    expect(
      await readConsolePinInCookieUnverified(
        requestWithCookie(renamed),
        "company-2",
        terminal
      )
    ).toBeNull();
    expect(
      await readConsolePinInCookieUnverified(
        requestWithCookie(cookie),
        companyId,
        "another-terminal"
      )
    ).toBeNull();
  });

  it("expires after the idle window", async () => {
    const cookie = cookieValue(
      await setConsolePinIn(companyId, terminal, operator)
    );
    vi.setSystemTime(Date.now() + 61 * 60 * 1000);
    expect(
      await readConsolePinInCookieUnverified(
        requestWithCookie(cookie),
        companyId,
        terminal
      )
    ).toBeNull();
  });

  it("renews activity without reissuing the operator identity", async () => {
    const identity = cookieValue(
      await setConsolePinIn(companyId, terminal, operator)
    );
    const initial = await readConsolePinInCookieUnverified(
      requestWithCookie(identity),
      companyId,
      terminal
    );
    expect(initial).toMatchObject(operator);

    vi.setSystemTime(Date.now() + 50 * 60 * 1000);
    const activity = cookieValue(
      await setConsolePinActivity(companyId, terminal, initial!.pinId)
    );
    vi.setSystemTime(Date.now() + 20 * 60 * 1000);
    const renewed = await readConsolePinInCookieUnverified(
      requestWithCookie(`${identity}; ${activity}`),
      companyId,
      terminal
    );
    expect(renewed).toMatchObject({
      userId: operator.userId,
      pinnedAt: operator.pinnedAt + 50 * 60 * 1000
    });
  });
});

describe("pinEligibilityOf", () => {
  it("names the operator from their user row", () => {
    expect(
      pinEligibilityOf({
        data: {
          userToCompany: [{ user: { fullName: null, avatarUrl: "a.png" } }]
        },
        error: null
      })
    ).toEqual({ name: "", avatarUrl: "a.png" });
  });

  it("reads a failed read as not eligible", () => {
    expect(
      pinEligibilityOf({
        data: {
          userToCompany: [{ user: { fullName: "Ada", avatarUrl: null } }]
        },
        error: new Error("down")
      })
    ).toBeNull();
  });
});

describe("sign-out", () => {
  // A pin-in outlives the session otherwise: signing in again and turning
  // console mode on would bring the same operator back without a PIN.
  async function pinnedBrowser() {
    const pinIn = cookieValue(
      await setConsolePinIn(companyId, terminal, operator)
    );
    const otherCompany = cookieValue(
      await setConsolePinIn("company-2", terminal, operator)
    );
    const activity = cookieValue(
      await setConsolePinActivity(companyId, terminal, "pin-1")
    );
    return requestWithCookie(
      [pinIn, otherCompany, activity, "carbon-theme=dark"].join("; ")
    );
  }

  it("clears the pin-in of every company, and no other cookie", async () => {
    const cleared = await clearConsolePinIns(await pinnedBrowser());
    expect(cleared.map((cookie) => cookie.split("=")[0]).sort()).toEqual([
      `console-pin-${companyId}`,
      "console-pin-company-2"
    ]);
    for (const cookie of cleared) expect(cookie).toMatch(/Max-Age=0/i);
  });

  // A browser sends every name in its jar, and a Set-Cookie cannot carry some
  // of them. Sign-out is how a stuck station gets out: it must not fail there.
  it.each(["console-pin-a b", "console-pin-é"])(
    "clears the other pin-ins past a cookie named %j, which cannot be set",
    async (name) => {
      const browser = await pinnedBrowser();
      const cleared = await clearConsolePinIns(
        requestWithCookie(`${name}=1; ${browser.headers.get("Cookie")}`)
      );
      expect(cleared.map((cookie) => cookie.split("=")[0]).sort()).toEqual([
        `console-pin-${companyId}`,
        "console-pin-company-2"
      ]);
    }
  );

  it("ends the pin-in together with the session", async () => {
    const { destroyAuthSession } = await import("./session.server");
    const response = await destroyAuthSession(await pinnedBrowser());
    const cleared = response.headers
      .getSetCookie()
      .filter((cookie) => cookie.startsWith("console-pin-"))
      .map((cookie) => cookie.split("=")[0])
      .sort();
    expect(cleared).toEqual([
      `console-pin-${companyId}`,
      "console-pin-company-2"
    ]);
  });
});
