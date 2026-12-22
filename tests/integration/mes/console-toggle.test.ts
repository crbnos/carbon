// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Leaving hands the browser to the station account, so only it may leave:
// pinned in itself, or by its own PIN. A station with no PIN may enter, and
// gets out by signing out of the terminal. Real tokens via `AS_A_USER`.
import { authorize } from "@carbon/auth/auth.server";
import { setConsolePinIn } from "@carbon/auth/console-pin.server";
import {
  getAuthSession,
  setAuthSession,
  setConsoleDevice
} from "@carbon/auth/session.server";
import { setEmployeePin } from "@carbon/ee/console.server";
import { AccountLockout, Ratelimit } from "@carbon/kv";
import { userMiddleware } from "@mes/middleware/user";
import { action as logoutAction } from "@mes/routes/_public+/logout";
import { loader as displayLoader } from "@mes/routes/display+/_layout";
import { action } from "@mes/routes/x+/console.toggle";
import {
  browserSession,
  verifyConsolePin
} from "@mes/services/console-pin.server";
import {
  CONSOLE_TOGGLE_REFUSALS,
  forgetTerminal
} from "@mes/services/console-toggle";
import type { Company } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { callRoute } from "@tests/helpers/route";
import { employeeSession } from "@tests/helpers/session";
import { getTestUserClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe, vi } from "vitest";

const DEVICE = "carbon-console-device";
const PIN = "4821";
const PEOPLE_EDIT = [
  { module: "Settings", page: "settings.people", level: "Edit" }
] as const;

/**
 * The station account's session, signed in on a terminal of the company or
 * not. The company's console mode is turned on first unless `consoleMode` is false.
 */
async function station(
  db: Db,
  company: Company,
  {
    terminal,
    pin,
    consoleMode = true
  }: { terminal: boolean; pin: boolean; consoleMode?: boolean }
) {
  if (consoleMode) {
    await db
      .updateTable("companySettings")
      .set({ consoleEnabled: true })
      .where("id", "=", company.companyId)
      .execute();
  }
  const session = await employeeSession(company, [...PEOPLE_EDIT], {
    consoleTerminal: terminal
  });
  if (pin) {
    await setEmployeePin(db, {
      employeeId: session.userId,
      companyId: company.companyId,
      pin: PIN,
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

/**
 * Posts the switch; `pin` is the station's, as the picker's "Exit console
 * mode" sends it. Resolves to what the route returned or threw.
 */
function toggle(cookie: string, consoleMode: boolean, pin?: string) {
  const url = new URL("/x/console/toggle", "http://mes.test");
  const body = new FormData();
  body.set("consoleMode", consoleMode ? "true" : "false");
  if (pin !== undefined) body.set("pin", pin);
  return callRoute(
    action,
    new Request(url, { method: "POST", headers: { Cookie: cookie }, body })
  ).catch((thrown: unknown) => thrown);
}

type Outcome = {
  status: number;
  /** The PIN pad's refusal: nobody is pinned in. */
  pinPad: boolean;
  deviceCookie: "set" | "cleared" | "untouched";
  /** What a returned refusal says; a thrown one would replace the shell. */
  error: string | null;
};

type Answer = {
  reason?: { code?: string };
  error?: string;
};

/** What a route answered, returned or thrown: its status, refusal or error, and what it did to the device cookie. */
function outcome(result: unknown): Outcome {
  let status = 200;
  let headers = new Headers();
  let answer: Answer = {};
  if (result instanceof Response) {
    status = result.status;
    headers = result.headers;
  } else {
    const { data, init } = result as {
      data?: Answer;
      init?: { status?: number; headers?: HeadersInit };
    };
    status = init?.status ?? 200;
    headers = new Headers(init?.headers);
    answer = data ?? {};
  }
  const device = headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith(`${DEVICE}=`));
  return {
    status,
    pinPad: answer.reason?.code === "consoleUnpinned",
    deviceCookie: !device
      ? "untouched"
      : /Max-Age=0/i.test(device)
        ? "cleared"
        : "set",
    error: answer.error ?? null
  };
}

const UNCHANGED = {
  pinPad: false,
  deviceCookie: "untouched",
  error: null
} as const;

describe("leaving console mode", () => {
  test("refuses another operator who holds People Edit", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });
    const operator = await employeeSession(company, [...PEOPLE_EDIT]);
    const pin = await pinnedIn(company, terminal.userId, operator.userId);

    const result = await toggle(`${terminal.headers.Cookie}; ${pin}`, false);
    expect(outcome(result)).toEqual({
      ...UNCHANGED,
      status: 403,
      error: CONSOLE_TOGGLE_REFUSALS.notStation
    });
  });

  test("lets the station account pinned in itself leave, and forgets the terminal", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });
    const pin = await pinnedIn(company, terminal.userId, terminal.userId);

    const result = await toggle(`${terminal.headers.Cookie}; ${pin}`, false);
    expect(outcome(result)).toEqual({
      ...UNCHANGED,
      status: 200,
      deviceCookie: "cleared"
    });
  });

  test("refuses a terminal nobody is pinned in at without the station's PIN", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });

    const result = await toggle(terminal.headers.Cookie, false);
    expect(outcome(result)).toEqual({
      ...UNCHANGED,
      status: 403,
      error: CONSOLE_TOGGLE_REFUSALS.notStation
    });
  });
});

// The picker's "Exit console mode": nobody is pinned in, so the switch takes
// the station's own PIN and leaves in the same response.
describe("leaving console mode from the operator picker", () => {
  test("leaves with the station account's PIN, and forgets the terminal", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });

    const result = await toggle(terminal.headers.Cookie, false, PIN);
    expect(outcome(result)).toEqual({
      ...UNCHANGED,
      status: 200,
      deviceCookie: "cleared"
    });
  });

  test("does not leave after a wrong PIN", async ({ db, company }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });

    const result = await toggle(terminal.headers.Cookie, false, "0000");
    expect(outcome(result)).toEqual({
      ...UNCHANGED,
      status: 400,
      error: "Incorrect PIN"
    });
  });

  // A station with no PIN gets out only by signing out, which ends its session:
  // no guessed PIN leaves and hands the browser to the station account.
  test("does not leave for a station account with no console PIN", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: false });

    const result = await toggle(terminal.headers.Cookie, false, PIN);
    expect(outcome(result)).toEqual({
      ...UNCHANGED,
      status: 400,
      error: "No PIN set. Ask an admin to set a console PIN for you."
    });
  });
});

describe("entering console mode", () => {
  // It leaves by "Sign out of this terminal", which ends its session.
  test("marks the browser a terminal for a station account with no console PIN", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, {
      terminal: false,
      pin: false
    });

    const result = await toggle(terminal.headers.Cookie, true);
    expect(outcome(result)).toEqual({
      ...UNCHANGED,
      status: 200,
      deviceCookie: "set"
    });
  });

  test("marks the browser a terminal for a station account with a PIN", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: false, pin: true });

    const result = await toggle(terminal.headers.Cookie, true);
    expect(outcome(result)).toEqual({
      ...UNCHANGED,
      status: 200,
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
    const terminal = await station(db, company, {
      terminal: true,
      pin: true,
      consoleMode: false
    });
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
    const terminal = await station(db, company, { terminal: true, pin: true });

    const device = await deviceCookieOn(terminal.headers.Cookie, "GET");
    expect(device).toBeDefined();
    expect(device).not.toMatch(/Max-Age=0/i);
  });

  // Leaving console mode is a write that clears the cookie: a renewal on the
  // same response would set it again.
  test("does not renew it on a write", async ({ db, company }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });

    expect(
      await deviceCookieOn(terminal.headers.Cookie, "POST")
    ).toBeUndefined();
  });

  // A read in flight while the station leaves would otherwise write the
  // cookie back after the leave cleared it.
  test("does not renew a fresh cookie on a read", async ({ db, company }) => {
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

  // A switch away from the terminal's company once kept `console`, and the
  // session then ran as the station account with no one pinned in.
  test("refuses a terminal's session carried into another company, even with a pin", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });
    const operator = await employeeSession(company, [
      { module: "Production", page: null, level: "View" }
    ]);
    const pin = await pinnedIn(company, terminal.userId, operator.userId);
    const signedIn = await getAuthSession(request(terminal.headers.Cookie));
    // Minted with no device cookie, which would set `console` back to this company.
    const stranded = (
      await setAuthSession(new Request("http://mes.test/"), {
        authSession: { ...signedIn!, console: "another-company" }
      })
    ).split(";")[0]!;

    const refused = await authorize(request(`${stranded}; ${pin}`), {}).catch(
      (thrown: unknown) => thrown
    );
    expect(outcome(refused)).toMatchObject({ status: 403, pinPad: true });
  });

  test("refuses a terminal with nobody pinned in", async ({ db, company }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });

    const refused = await authorize(request(terminal.headers.Cookie), {}).catch(
      (thrown: unknown) => thrown
    );
    expect(outcome(refused)).toMatchObject({ status: 403, pinPad: true });
  });
});

// The token the MES shell hands the browser: never the terminal account's.
describe("the browser's token on a console terminal", () => {
  const claimsOf = (token: string) =>
    token
      ? (JSON.parse(
          Buffer.from(token.split(".")[1]!, "base64url").toString()
        ) as {
          sub: string;
          exp: number;
        })
      : null;
  const sessionOf = async (cookie: string) =>
    (await getAuthSession(
      new Request("http://mes.test/x", { headers: { Cookie: cookie } })
    ))!;

  test("is none with nobody pinned in, and the operator's own once one is", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });
    const operator = await employeeSession(company, [
      { module: "Production", page: null, level: "View" }
    ]);
    const session = await sessionOf(terminal.headers.Cookie);

    const unpinned = await browserSession(session, {
      consoleMode: true,
      pinnedUserId: null
    });
    const pinned = await browserSession(session, {
      consoleMode: true,
      pinnedUserId: operator.userId
    });
    const claims = claimsOf(pinned.accessToken);
    expect({
      unpinned: claimsOf(unpinned.accessToken),
      pinned: claims?.sub,
      within15Minutes:
        pinned.expiresIn <= 15 * 60 &&
        claims!.exp <= Date.now() / 1000 + 15 * 60
    }).toEqual({
      unpinned: null,
      pinned: operator.userId,
      within15Minutes: true
    });
  });

  test("is none on a wall display, even signed in as the station", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });

    const shell = (await callRoute(
      displayLoader,
      new Request("http://mes.test/display", {
        headers: { Cookie: terminal.headers.Cookie }
      })
    )) as { session: { accessToken: string } };

    expect(shell.session.accessToken).toBe("");
  });

  // The PIN was checked at this company's kiosk, which may not be the one
  // that requires MFA of the operator elsewhere.
  test("reaches the terminal's company and none of the operator's others, where their own sign-in reaches both", async ({
    db,
    company,
    otherCompany
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });
    const operator = await employeeSession(company, [
      { module: "Production", page: null, level: "View" }
    ]);
    await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      const companyId = otherCompany.companyId;
      const employeeTypeId = crypto.randomUUID();
      await trx
        .insertInto("employeeType")
        .values({ id: employeeTypeId, name: employeeTypeId, companyId })
        .execute();
      await trx
        .insertInto("employee")
        .values({
          id: operator.userId,
          employeeTypeId,
          companyId,
          active: true
        })
        .execute();
      await trx
        .insertInto("userToCompany")
        .values({ userId: operator.userId, companyId, role: "employee" })
        .execute();
    });
    const pinned = await browserSession(
      await sessionOf(terminal.headers.Cookie),
      { consoleMode: true, pinnedUserId: operator.userId }
    );
    const companiesOf = async (client: typeof operator.client) =>
      ((await client.rpc("get_companies_with_employee_role")).data ?? [])
        .slice()
        .sort();

    expect({
      pinned: await companiesOf(getTestUserClient(pinned.accessToken)),
      ownSignIn: await companiesOf(operator.client)
    }).toEqual({
      pinned: [company.companyId],
      ownSignIn: [company.companyId, otherCompany.companyId].sort()
    });
  });

  test("is the session's own off a terminal", async ({ db, company }) => {
    const person = await station(db, company, { terminal: false, pin: false });
    const session = await sessionOf(person.headers.Cookie);

    const browser = await browserSession(session, {
      consoleMode: false,
      pinnedUserId: null
    });
    expect(browser.accessToken).toBe(session.accessToken);
  });
});

// Without Redis no wrong PIN is counted, so no PIN is checked: four digits
// fall to an uncounted script in minutes.
describe("a console PIN check while Redis does not answer", () => {
  const check = (company: Company, stationId: string) =>
    verifyConsolePin(new Request("http://mes.test/x/console/pin-in"), {
      companyId: company.companyId,
      sessionUserId: stationId,
      userId: stationId,
      pin: PIN
    });
  const refused = {
    ok: false,
    error: "PIN checks are unavailable. Try again shortly.",
    status: 503
  };

  test("refuses even the right PIN when the terminal's limit is not counted", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });
    const down = vi.spyOn(Ratelimit.prototype, "limit").mockResolvedValue({
      success: true,
      limit: 0,
      remaining: 0,
      reset: 0,
      pending: Promise.resolve(),
      unavailable: true
    });
    try {
      expect(await check(company, terminal.userId)).toEqual(refused);
    } finally {
      down.mockRestore();
    }
  });

  test("refuses even the right PIN when the operator's attempt is not counted", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });
    const down = vi
      .spyOn(AccountLockout.prototype, "recordFailure")
      .mockResolvedValue({
        locked: false,
        retryAfterSeconds: 0,
        unavailable: true
      });
    try {
      expect(await check(company, terminal.userId)).toEqual(refused);
    } finally {
      down.mockRestore();
    }
  });
});

/** Signs out, from the picker (`forget`) or not; resolves to the response. */
function signOut(cookie: string, forget: boolean) {
  const url = new URL("/logout", "http://mes.test");
  const body = new FormData();
  if (forget) body.set(forgetTerminal.name, forgetTerminal.value);
  return callRoute(
    logoutAction,
    new Request(url, { method: "POST", headers: { Cookie: cookie }, body })
  );
}

describe("signing out at a terminal", () => {
  test("from the picker forgets the terminal, so a station with no PIN is not stuck", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: false });

    const response = await signOut(terminal.headers.Cookie, true);
    expect(outcome(response).deviceCookie).toBe("cleared");
  });

  test("a plain sign-out keeps the terminal, so the next sign-in starts in console mode", async ({
    db,
    company
  }) => {
    const terminal = await station(db, company, { terminal: true, pin: true });

    const response = await signOut(terminal.headers.Cookie, false);
    expect(outcome(response).deviceCookie).toBe("untouched");
  });
});
