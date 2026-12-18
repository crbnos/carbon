// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Leaving hands the browser to the station account, so only it, pinned in itself, may leave;
// entering needs its own PIN, or the terminal locks itself. Real tokens via `AS_A_USER`.
import { authorize } from "@carbon/auth/auth.server";
import { setConsolePinIn } from "@carbon/auth/console-pin.server";
import { setConsoleDevice } from "@carbon/auth/session.server";
import { setEmployeePin } from "@carbon/ee/console.server";
import { userMiddleware } from "@mes/middleware/user";
import { action as logoutAction } from "@mes/routes/_public+/logout";
import { action as pinInAction } from "@mes/routes/x+/console.pin-in";
import { action } from "@mes/routes/x+/console.toggle";
import { forgetTerminal, leaveAfterPinIn } from "@mes/services/console-toggle";
import type { Company } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { describe, vi } from "vitest";

const DEVICE = "carbon-console-device";
const PEOPLE_EDIT = [
  { module: "Settings", page: "settings.people", level: "Edit" }
] as const;

async function consoleModeOn(db: Db, company: Company) {
  await db
    .updateTable("companySettings")
    .set({ consoleEnabled: true })
    .where("id", "=", company.companyId)
    .execute();
}

/** The station account's session, signed in on a terminal of the company or not. */
async function station(
  db: Db,
  company: Company,
  { terminal, pin }: { terminal: boolean; pin: boolean }
) {
  const session = await employeeSession(company, [...PEOPLE_EDIT], {
    consoleTerminal: terminal
  });
  if (pin) {
    await setEmployeePin(db, {
      employeeId: session.userId,
      companyId: company.companyId,
      pin: "4821",
      updatedBy: session.userId
    });
  }
  return session;
}

/** The pin cookie of `userId`, pinned in at the station's terminal. */
async function pinnedIn(company: Company, stationId: string, userId: string) {
  const cookie = await setConsolePinIn(company.companyId, stationId, {
    userId,
    name: "Pinned Person",
    avatarUrl: null,
    pinnedAt: Date.now()
  });
  return cookie.split(";")[0]!;
}

/** Posts the switch; resolves to what the route returned or threw. */
function toggle(cookie: string, consoleMode: boolean) {
  const url = new URL("/x/console/toggle", "http://mes.test");
  const body = new FormData();
  body.set("consoleMode", consoleMode ? "true" : "false");
  return action({
    params: {},
    url,
    pattern: "/x/console/toggle",
    context: {},
    request: new Request(url, {
      method: "POST",
      headers: { Cookie: cookie },
      body
    })
  } as never).catch((thrown: unknown) => thrown);
}

/** Posts a PIN for the station account itself, as the picker's "Exit console mode" does first. */
function pinInAsStation(cookie: string, stationId: string, pin: string) {
  const url = new URL("/x/console/pin-in", "http://mes.test");
  const body = new FormData();
  body.set("userId", stationId);
  body.set("pin", pin);
  body.set(leaveAfterPinIn.name, leaveAfterPinIn.value);
  return pinInAction({
    params: {},
    url,
    pattern: "/x/console/pin-in",
    // What `userMiddleware` leaves for a terminal whose company has console mode on.
    context: { get: () => ({ consoleEnabled: true }) },
    request: new Request(url, {
      method: "POST",
      headers: { Cookie: cookie },
      body
    })
  } as never).catch((thrown: unknown) => thrown);
}

/** The pin cookie a pin-in set, as the browser sends it back; `null` when it set none. */
function pinCookieOf(result: unknown) {
  const { init } = result as { init?: { headers?: HeadersInit } };
  const setCookie = new Headers(init?.headers).get("Set-Cookie");
  return setCookie ? setCookie.split(";")[0]! : null;
}

type Outcome = {
  status: number;
  /** The PIN pad's refusal: nobody is pinned in. */
  pinPad: boolean;
  deviceCookie: "set" | "cleared" | "untouched";
};

/** The code a refusal returns for the switch to word; a thrown refusal would replace the shell. */
const refusalOf = (result: unknown) =>
  (result as { data?: { refusal?: string } }).data?.refusal;

/** The status, whether it is the PIN pad, and what it did to the device cookie. */
function outcome(result: unknown): Outcome {
  if (result instanceof Response) {
    return { status: result.status, pinPad: false, deviceCookie: "untouched" };
  }
  const { data, init } = result as {
    data?: { reason?: { code?: string } };
    init?: { status?: number; headers?: Headers };
  };
  const device = new Headers(init?.headers)
    .getSetCookie()
    .find((cookie) => cookie.startsWith(`${DEVICE}=`));
  return {
    status: init?.status ?? 200,
    pinPad: data?.reason?.code === "consoleUnpinned",
    deviceCookie: !device
      ? "untouched"
      : /Max-Age=0/i.test(device)
        ? "cleared"
        : "set"
  };
}

describe("leaving console mode", () => {
  test("refuses another operator who holds People Edit", async ({
    db,
    company
  }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: true, pin: true });
    const operator = await employeeSession(company, [...PEOPLE_EDIT]);
    const pin = await pinnedIn(company, terminal.userId, operator.userId);

    const result = await toggle(`${terminal.headers.Cookie}; ${pin}`, false);
    expect(outcome(result)).toEqual({
      status: 403,
      pinPad: false,
      deviceCookie: "untouched"
    });
    expect(refusalOf(result)).toBe("notStation");
  });

  test("lets the station account pinned in itself leave, and forgets the terminal", async ({
    db,
    company
  }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: true, pin: true });
    const pin = await pinnedIn(company, terminal.userId, terminal.userId);

    const result = await toggle(`${terminal.headers.Cookie}; ${pin}`, false);
    expect(outcome(result)).toEqual({
      status: 200,
      pinPad: false,
      deviceCookie: "cleared"
    });
  });

  test("refuses with the PIN pad when nobody is pinned in", async ({
    db,
    company
  }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: true, pin: true });

    const result = await toggle(terminal.headers.Cookie, false);
    expect(outcome(result)).toEqual({
      status: 403,
      pinPad: true,
      deviceCookie: "untouched"
    });
  });
});

// The picker's "Exit console mode": the station's own PIN pins it in as
// itself, then the switch leaves. Both posts are the routes the picker calls.
describe("leaving console mode from the operator picker", () => {
  test("leaves after the station account's PIN", async ({ db, company }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: true, pin: true });

    const pinIn = await pinInAsStation(
      terminal.headers.Cookie,
      terminal.userId,
      "4821"
    );
    const pin = pinCookieOf(pinIn);
    expect({ status: outcome(pinIn).status, pinned: pin !== null }).toEqual({
      status: 200,
      pinned: true
    });

    const result = await toggle(`${terminal.headers.Cookie}; ${pin}`, false);
    expect(outcome(result)).toEqual({
      status: 200,
      pinPad: false,
      deviceCookie: "cleared"
    });
  });

  test("does not leave after a wrong PIN", async ({ db, company }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: true, pin: true });

    const pinIn = await pinInAsStation(
      terminal.headers.Cookie,
      terminal.userId,
      "0000"
    );
    expect({
      status: outcome(pinIn).status,
      error: (pinIn as { data?: { error?: string } }).data?.error,
      pin: pinCookieOf(pinIn)
    }).toEqual({ status: 400, error: "Incorrect PIN", pin: null });

    // Nobody is pinned in, so the switch still refuses with the PIN pad.
    const result = await toggle(terminal.headers.Cookie, false);
    expect(outcome(result)).toEqual({
      status: 403,
      pinPad: true,
      deviceCookie: "untouched"
    });
  });
});

describe("entering console mode", () => {
  test("refuses a station account with no console PIN", async ({
    db,
    company
  }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, {
      terminal: false,
      pin: false
    });

    const result = await toggle(terminal.headers.Cookie, true);
    expect(outcome(result)).toEqual({
      status: 403,
      pinPad: false,
      deviceCookie: "untouched"
    });
    expect(refusalOf(result)).toBe("noPin");
  });

  test("marks the browser a terminal for a station account with a PIN", async ({
    db,
    company
  }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: false, pin: true });

    const result = await toggle(terminal.headers.Cookie, true);
    expect(outcome(result)).toEqual({
      status: 200,
      pinPad: false,
      deviceCookie: "set"
    });
  });
});

describe("console mode turned off for the company", () => {
  test("signs the terminal out and forgets it is a terminal", async ({
    db,
    company
  }) => {
    // The company's console mode is off: a terminal left over from before.
    const terminal = await station(db, company, { terminal: true, pin: true });
    const url = new URL("/x/operations", "http://mes.test");
    const next = vi.fn();

    const response = (await userMiddleware(
      {
        request: new Request(url, {
          headers: { Cookie: terminal.headers.Cookie }
        }),
        // The off branch answers before it writes the context.
        context: {},
        params: {},
        url,
        pattern: "/x/operations"
      } as never,
      next
    )) as Response;

    const cleared = response.headers
      .getSetCookie()
      .filter((cookie) => /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(cookie))
      .map((cookie) => cookie.split("=")[0]);
    expect({
      status: response.status,
      location: response.headers.get("Location"),
      ranThePage: next.mock.calls.length > 0
    }).toEqual({ status: 302, location: "/login", ranThePage: false });
    expect(cleared).toEqual(expect.arrayContaining(["carbon", DEVICE]));
  });
});

describe("console mode on for the company", () => {
  /** The device cookie the MES shell's middleware sets on a terminal's request. */
  async function deviceCookieOn(cookie: string, method: "GET" | "POST") {
    const url = new URL("/x/operations", "http://mes.test");
    const response = (await userMiddleware(
      {
        request: new Request(url, { method, headers: { Cookie: cookie } }),
        // The middleware only writes the context.
        context: { set: vi.fn() },
        params: {},
        url,
        pattern: "/x/operations"
      } as never,
      async () => new Response(null, { status: 204 })
    )) as Response;
    return response.headers
      .getSetCookie()
      .find((setCookie) => setCookie.startsWith(`${DEVICE}=`));
  }

  // A terminal that entered before the device cookie existed has only the
  // session flag; the next sign-out would leave console mode without it.
  test("binds the browser to the terminal on every page read", async ({
    db,
    company
  }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: true, pin: true });

    const device = await deviceCookieOn(terminal.headers.Cookie, "GET");
    expect(device).toBeDefined();
    expect(device).not.toMatch(/Max-Age=0/i);
  });

  // Leaving console mode is a write that clears the cookie: a renewal on the
  // same response would set it again.
  test("does not renew it on a write", async ({ db, company }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: true, pin: true });

    expect(
      await deviceCookieOn(terminal.headers.Cookie, "POST")
    ).toBeUndefined();
  });

  // A read in flight while the station leaves would otherwise write the
  // cookie back after the leave cleared it.
  test("does not renew a fresh cookie on a read", async ({ db, company }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: true, pin: true });
    const device = (await setConsoleDevice(company.companyId)).split(";")[0]!;

    expect(
      await deviceCookieOn(`${terminal.headers.Cookie}; ${device}`, "GET")
    ).toBeUndefined();
  });
});

describe("a request on a console terminal", () => {
  const request = (cookie: string) =>
    new Request("http://mes.test/x/material-request/new", {
      headers: { Cookie: cookie }
    });

  // The operator's own RLS client: a write only the operator may make lands.
  test("acts as the pinned operator, with the operator's client", async ({
    db,
    company
  }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: true, pin: true });
    const operator = await employeeSession(company, [
      { module: "Production", page: null, level: "View" }
    ]);
    const pin = await pinnedIn(company, terminal.userId, operator.userId);

    const auth = await authorize(
      request(`${terminal.headers.Cookie}; ${pin}`),
      {}
    );
    // `materialRequest` lets a person create only their own request.
    const own = await auth.client
      .from("materialRequest")
      .insert({
        companyId: company.companyId,
        locationId: company.locationId,
        createdBy: operator.userId
      })
      .select("createdBy")
      .single();
    expect({
      userId: auth.userId,
      sessionUserId: auth.sessionUserId,
      consoleMode: auth.consoleMode,
      error: own.error,
      createdBy: own.data?.createdBy
    }).toEqual({
      userId: operator.userId,
      sessionUserId: terminal.userId,
      consoleMode: true,
      error: null,
      createdBy: operator.userId
    });
  });

  test("refuses a terminal with nobody pinned in", async ({ db, company }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: true, pin: true });

    const refused = await authorize(request(terminal.headers.Cookie), {}).catch(
      (thrown: unknown) => thrown
    );
    expect(outcome(refused)).toMatchObject({ status: 403, pinPad: true });
  });
});

/** Signs out, from the picker (`forget`) or not; resolves to the response. */
function signOut(cookie: string, forget: boolean) {
  const url = new URL("/logout", "http://mes.test");
  const body = new FormData();
  if (forget) body.set(forgetTerminal.name, forgetTerminal.value);
  return logoutAction({
    params: {},
    url,
    pattern: "/logout",
    context: {},
    request: new Request(url, {
      method: "POST",
      headers: { Cookie: cookie },
      body
    })
  } as never);
}

/** What a sign-out did to the device cookie. */
function deviceCookieOf(response: Response) {
  const device = response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith(`${DEVICE}=`));
  if (!device) return "untouched";
  return /Max-Age=0/i.test(device) ? "cleared" : "set";
}

describe("signing out at a terminal", () => {
  test("from the picker forgets the terminal, so a station with no PIN is not stuck", async ({
    db,
    company
  }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: true, pin: false });

    const response = await signOut(terminal.headers.Cookie, true);
    expect(deviceCookieOf(response)).toBe("cleared");
  });

  test("a plain sign-out keeps the terminal, so the next sign-in starts in console mode", async ({
    db,
    company
  }) => {
    await consoleModeOn(db, company);
    const terminal = await station(db, company, { terminal: true, pin: true });

    const response = await signOut(terminal.headers.Cookie, false);
    expect(deviceCookieOf(response)).toBe("untouched");
  });
});
