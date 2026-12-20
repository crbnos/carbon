// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterAll, describe, expect, it, vi } from "vitest";
import type { AuthSession } from "../types";
import {
  clearAuthCookies,
  clearConsoleDevice,
  consoleDeviceNeedsRenewal,
  destroyAuthSession,
  getAuthSession,
  setAuthSession,
  setConsoleDevice,
  updateCompanySession
} from "./session.server";

// The module reads its configuration once, at import.
vi.hoisted(() => {
  vi.stubEnv("DOMAIN", "localhost");
  vi.stubEnv("CARBON_EDITION", "");
  vi.stubEnv("AUTH_COOKIE_SUFFIX", "");
  vi.stubEnv("CONTROLLED_ENVIRONMENT", "");
  vi.stubEnv("SESSION_SECRET", "test-session-secret");
});

afterAll(() => vi.unstubAllEnvs());

const DEVICE = "carbon-console-device";

const signIn = (companyId: string): AuthSession => ({
  accessToken: "access",
  refreshToken: "refresh",
  userId: "station-user",
  companyId,
  companyGroupId: "group-1",
  email: "station@example.com",
  expiresIn: 3600,
  expiresAt: 4102444800
});

/** The `name=value` part of each Set-Cookie. */
const pairs = (...setCookies: string[]) =>
  setCookies.map((cookie) => cookie.split(";")[0]!).join("; ");

const requestWith = (cookie?: string) =>
  new Request("http://localhost/login", {
    headers: cookie ? { Cookie: cookie } : {}
  });

async function sessionAfterSignIn(
  cookie: string | undefined,
  companyId: string
) {
  const setCookie = await setAuthSession(requestWith(cookie), {
    authSession: signIn(companyId)
  });
  return getAuthSession(requestWith(pairs(setCookie)));
}

describe("a sign-in on a console terminal", () => {
  it("starts in console mode when the browser is a terminal of the session's company", async () => {
    const device = pairs(await setConsoleDevice("company-1"));
    const session = await sessionAfterSignIn(device, "company-1");
    expect(session?.console).toBe("company-1");
  });

  it("stays out of console mode in another company", async () => {
    const device = pairs(await setConsoleDevice("company-1"));
    const session = await sessionAfterSignIn(device, "company-2");
    expect(session?.console).toBeUndefined();
  });

  it("ignores a device cookie we did not sign", async () => {
    const unsigned = `${DEVICE}=${Buffer.from(JSON.stringify("company-1")).toString("base64")}`;
    const session = await sessionAfterSignIn(unsigned, "company-1");
    expect(session?.console).toBeUndefined();
  });

  it("ignores a signed device cookie whose company was rewritten", async () => {
    const signed = pairs(await setConsoleDevice("company-2"));
    const signature = signed.slice(signed.lastIndexOf("."));
    const forged = `${DEVICE}=${Buffer.from(JSON.stringify("company-1")).toString("base64")}${signature}`;
    const session = await sessionAfterSignIn(forged, "company-1");
    expect(session?.console).toBeUndefined();
  });

  it("stays out of console mode once the device cookie is cleared", async () => {
    const cleared = pairs(await clearConsoleDevice());
    const session = await sessionAfterSignIn(cleared, "company-1");
    expect(session?.console).toBeUndefined();
  });

  it("enters console mode on a switch into the terminal's company", async () => {
    const device = pairs(await setConsoleDevice("company-1"));
    const signedIn = pairs(
      await setAuthSession(requestWith(device), {
        authSession: signIn("company-2")
      })
    );
    const switched = await updateCompanySession(
      requestWith(`${device}; ${signedIn}`),
      "company-1",
      "group-1"
    );
    const session = await getAuthSession(requestWith(pairs(switched)));
    expect(session?.console).toBe("company-1");
  });

  // Leaving console mode takes the station's PIN; a switch away would not.
  it("keeps a console terminal in its company on a switch away", async () => {
    const device = pairs(await setConsoleDevice("company-1"));
    const terminal = pairs(
      await setAuthSession(requestWith(device), {
        authSession: { ...signIn("company-1"), console: "company-1" }
      })
    );
    const switched = await updateCompanySession(
      requestWith(`${device}; ${terminal}`),
      "company-2",
      "group-2"
    );
    const session = await getAuthSession(requestWith(pairs(switched)));
    expect(session).toMatchObject({
      companyId: "company-1",
      console: "company-1"
    });
  });
});

describe("signing out of a console terminal", () => {
  const terminal = async () => {
    const device = pairs(await setConsoleDevice("company-1"));
    const signedIn = pairs(
      await setAuthSession(requestWith(device), {
        authSession: signIn("company-1")
      })
    );
    return requestWith(`${device}; ${signedIn}`);
  };

  it("leaves the device cookie alone in clearAuthCookies", async () => {
    const headers = await clearAuthCookies(await terminal());
    const names = headers.map(([, value]) => value.split("=")[0]);
    expect(names).not.toContain(DEVICE);
  });

  it("leaves the device cookie alone in destroyAuthSession", async () => {
    const response = await destroyAuthSession(await terminal());
    const names = response.headers
      .getSetCookie()
      .map((value) => value.split("=")[0]);
    expect(names).toContain("carbon");
    expect(names).not.toContain(DEVICE);
  });
});

// A read in flight while the station leaves console mode must not write the
// cookie back, so a working terminal renews only when the cookie is due.
describe("renewing the device cookie", () => {
  it("leaves a fresh cookie of this company alone", async () => {
    const device = pairs(await setConsoleDevice("company-1"));
    expect(
      await consoleDeviceNeedsRenewal(requestWith(device), "company-1")
    ).toBe(false);
  });

  it("renews a missing cookie or one of another company", async () => {
    const device = pairs(await setConsoleDevice("company-2"));
    expect(await consoleDeviceNeedsRenewal(requestWith(), "company-1")).toBe(
      true
    );
    expect(
      await consoleDeviceNeedsRenewal(requestWith(device), "company-1")
    ).toBe(true);
  });

  it("renews a cookie older than its renewal period", async () => {
    vi.useFakeTimers({ now: 0 });
    const device = pairs(await setConsoleDevice("company-1"));
    vi.setSystemTime(1000 * 60 * 60 * 24 * 31);
    expect(
      await consoleDeviceNeedsRenewal(requestWith(device), "company-1")
    ).toBe(true);
    vi.useRealTimers();
  });
});
