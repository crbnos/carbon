// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  refusalOutcome,
  routeRefusalReason,
  type SessionClaims,
  sessionAccess,
  staysOnForm,
  unpinnedRefusal
} from "./session-access";

const COMPANY = "cmp_1";
const JOBS_FULL = { "production.jobs": "Full" } as const;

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

describe("unpinnedRefusal", () => {
  const base = { consoleMode: true, pinnedIn: false, optedIn: false };

  it("refuses a console terminal with nobody pinned in", () => {
    expect(unpinnedRefusal(base)).toBe(true);
  });

  it("admits the routes that keep the terminal running", () => {
    expect(unpinnedRefusal({ ...base, optedIn: true })).toBe(false);
  });

  it("admits a terminal with an operator pinned in", () => {
    expect(unpinnedRefusal({ ...base, pinnedIn: true })).toBe(false);
  });

  it("never refuses outside console mode", () => {
    expect(unpinnedRefusal({ ...base, consoleMode: false })).toBe(false);
  });
});

describe("refusalOutcome", () => {
  const base = { method: "GET", staysOnForm: false, inPlace: true };

  it("answers an ERP loader with a 403 on the same URL", () => {
    expect(refusalOutcome(base)).toBe("in-place-403");
  });

  it("sends a save back to the form it came from", () => {
    expect(refusalOutcome({ ...base, method: "POST", staysOnForm: true })).toBe(
      "stay-on-form"
    );
  });

  it("redirects a MES loader home", () => {
    expect(refusalOutcome({ ...base, inPlace: false })).toBe("redirect");
  });

  it("redirects a save posted from another page", () => {
    expect(refusalOutcome({ ...base, method: "POST" })).toBe("redirect");
  });
});

describe("routeRefusalReason", () => {
  const holdsNothing = () => false;
  const forbidden = { code: "forbidden", values: {} };

  it("names the pages of the gate", () => {
    expect(
      routeRefusalReason({ "parts.parts": "View" }, holdsNothing, false)
    ).toEqual({
      code: "needsAccess",
      values: { pages: "parts.parts", level: "View" }
    });
  });

  it("keeps the plain reason for the terminal account and for {}", () => {
    expect(
      routeRefusalReason({ "parts.parts": "View" }, holdsNothing, true)
    ).toEqual(forbidden);
    expect(routeRefusalReason({}, holdsNothing, false)).toEqual(forbidden);
  });
});

const request = (url: string, method: string, referer?: string) =>
  new Request(url, {
    method,
    headers: referer ? { Referer: referer } : undefined
  });

describe("staysOnForm", () => {
  it("stays for a POST from the page that owns the action", () => {
    expect(
      staysOnForm(
        request(
          "https://erp.test/x/part/new",
          "POST",
          "https://erp.test/x/part/new?type=Part"
        )
      )
    ).toBe(true);
  });

  it("stays for a single-fetch data request from that page", () => {
    expect(
      staysOnForm(
        request(
          "https://erp.test/x/part/new.data",
          "POST",
          "https://erp.test/x/part/new"
        )
      )
    ).toBe(true);
  });

  it("goes back for a POST to an action-only route from another page", () => {
    expect(
      staysOnForm(
        request(
          "https://erp.test/x/receipt/new",
          "POST",
          "https://erp.test/x/purchase-order/po_1/details"
        )
      )
    ).toBe(false);
  });

  it("goes back for a loader and when the page is not known", () => {
    expect(
      staysOnForm(
        request(
          "https://erp.test/x/part/new",
          "GET",
          "https://erp.test/x/part/new"
        )
      )
    ).toBe(false);
    expect(staysOnForm(request("https://erp.test/x/part/new", "POST"))).toBe(
      false
    );
  });
});
