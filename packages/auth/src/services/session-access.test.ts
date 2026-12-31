// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { userActor, Permissions } from "@carbon/database/access";
import { describe, expect, it } from "vitest";
import {
  isConsoleForCompany,
  refusalOutcome,
  routeRefusalReason,
  type SessionClaims,
  sessionAccess,
  refusesUnpinnedConsole
} from "./session-access";

const COMPANY = "cmp_1";
const JOBS_FULL = Permissions.Production.Jobs.Full;

const claims = (
  role: SessionClaims["role"],
  jobs: string[] = []
): SessionClaims => ({
  role,
  permissions: {
    "production.jobs": {
      view: jobs.includes("view") ? [COMPANY] : [],
      create: jobs.includes("create") ? [COMPANY] : [],
      update: jobs.includes("update") ? [COMPANY] : [],
      delete: jobs.includes("delete") ? [COMPANY] : []
    }
  }
});

const manager = claims("employee", ["view", "create", "update", "delete"]);
const operator = claims("employee", ["view", "update"]);

describe("sessionAccess", () => {
  it("checks the session user when no operator is pinned in", () => {
    expect(sessionAccess(COMPANY, JOBS_FULL, {}, manager, null)).toEqual({
      claims: manager,
      refusedBy: null
    });
    expect(sessionAccess(COMPANY, JOBS_FULL, {}, operator, null)).toEqual({
      claims: operator,
      refusedBy: operator
    });
  });

  it("lets the pinned operator's grants decide on a console terminal", () => {
    // A manager's terminal does not lend its grants to the operator.
    expect(sessionAccess(COMPANY, JOBS_FULL, {}, manager, operator)).toEqual({
      claims: operator,
      refusedBy: operator
    });
    // A pinned manager acts with their own grants on an operator's terminal.
    expect(sessionAccess(COMPANY, JOBS_FULL, {}, operator, manager)).toEqual({
      claims: manager,
      refusedBy: null
    });
  });

  it("refuses when the terminal's session user is no longer an employee", () => {
    const gone = claims(null);
    expect(sessionAccess(COMPANY, {}, {}, gone, manager)).toEqual({
      claims: manager,
      refusedBy: gone
    });
  });
});

describe("isConsoleForCompany", () => {
  it("does not treat a new user without a company as a console", () => {
    expect(isConsoleForCompany(undefined, undefined)).toBe(false);
  });

  it("recognizes a console only in its own company", () => {
    expect(isConsoleForCompany(COMPANY, COMPANY)).toBe(true);
    expect(isConsoleForCompany(COMPANY, "cmp_2")).toBe(false);
  });
});

describe("refusesUnpinnedConsole", () => {
  const base = { consoleMode: true, pinnedIn: false, optedIn: false };

  it("refuses a console terminal with nobody pinned in", () => {
    expect(refusesUnpinnedConsole(base)).toBe(true);
  });

  it("admits the routes that keep the terminal running", () => {
    expect(refusesUnpinnedConsole({ ...base, optedIn: true })).toBe(false);
  });
});

describe("refusalOutcome", () => {
  const page = "https://erp.test/x/part/p_1";
  const request = (method: string, referer?: string) =>
    new Request("https://erp.test/x/part/p_1/details", {
      method,
      headers: referer ? { Referer: referer } : {}
    });

  it("answers an ERP loader with a 403 on the same URL", () => {
    expect(refusalOutcome(request("GET", page), true)).toEqual({
      kind: "in-place-403"
    });
  });

  // A dialog's fetcher posts to another route: going home lost the operator's screen.
  it("sends a save back to the page it came from, whichever route it posted to", () => {
    expect(refusalOutcome(request("POST", page), true)).toEqual({
      kind: "back-to-page",
      page: new URL(page)
    });
  });

  it("redirects a MES loader home", () => {
    expect(refusalOutcome(request("GET", page), false)).toEqual({
      kind: "redirect"
    });
  });
});

describe("routeRefusalReason", () => {
  const nothing = userActor({ role: "employee", permissions: {} });
  const forbidden = { code: "forbidden", values: {} };

  it("names the pages of the gate", () => {
    expect(
      routeRefusalReason(Permissions.Parts.Parts.View, nothing, COMPANY, {
        refusedTerminalAccount: false
      })
    ).toEqual({
      code: "needsAccess",
      values: { pages: [{ page: "parts.parts", level: "View" }], match: "all" }
    });
  });

  it("keeps the plain reason for the terminal account and for {}", () => {
    expect(
      routeRefusalReason(Permissions.Parts.Parts.View, nothing, COMPANY, {
        refusedTerminalAccount: true
      })
    ).toEqual(forbidden);
    expect(
      routeRefusalReason({}, nothing, COMPANY, {
        refusedTerminalAccount: false
      })
    ).toEqual(forbidden);
  });
});
