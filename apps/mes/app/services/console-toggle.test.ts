// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Permission } from "@carbon/auth";
import { describe, expect, it } from "vitest";
import type { UserContext } from "#/types";
import { consoleToggleActor, consoleToggleRefusal } from "./console-toggle";

const peopleEdit: Record<string, Permission> = {
  "settings.people": {
    view: ["c1"],
    create: ["c1"],
    update: ["c1"],
    delete: []
  }
};

// What `authorize` returns to console.toggle: in console mode `userId` is the pinned operator.
const caller = (
  overrides: Partial<Parameters<typeof consoleToggleActor>[0]> = {}
) =>
  consoleToggleActor({
    companyId: "c1",
    userId: "station",
    sessionUserId: "station",
    consoleMode: true,
    permissions: peopleEdit,
    ...overrides
  });

// What the MES middleware puts in `userContext`, which the shell passes as is.
const shell = (overrides: Partial<UserContext> = {}): UserContext => ({
  locationId: "l1",
  companyId: "c1",
  sessionUserId: "station",
  consoleMode: true,
  consoleEnabled: true,
  effectiveUserId: "station",
  permissions: peopleEdit,
  pinnedInUser: {
    userId: "station",
    name: "Station",
    avatarUrl: null,
    pinnedAt: 0
  },
  ...overrides
});

const LEAVE = { leaving: true } as const;
const ENTER = {
  leaving: false,
  stationHasPin: true,
  terminalOf: null
} as const;

const supervisor = {
  userId: "supervisor",
  name: "Supervisor",
  avatarUrl: null,
  pinnedAt: 0
};

describe("leaving console mode (console.toggle)", () => {
  it("lets the station account, pinned in with People Edit, leave", () => {
    expect(consoleToggleRefusal(caller(), LEAVE)).toBeNull();
  });

  // Leaving hands the browser to the station account: another operator would become it.
  it("refuses another pinned operator who holds People Edit", () => {
    expect(
      consoleToggleRefusal(caller({ userId: "supervisor" }), LEAVE)
    ).not.toBeNull();
  });

  it("refuses the station account without People Edit", () => {
    expect(
      consoleToggleRefusal(caller({ permissions: {} }), LEAVE)
    ).not.toBeNull();
  });

  it("checks People Edit in the caller's company", () => {
    expect(
      consoleToggleRefusal(caller({ companyId: "c2" }), LEAVE)
    ).not.toBeNull();
  });
});

describe("leaving console mode (the shell's switch)", () => {
  it("shows to the station account, pinned in with People Edit", () => {
    expect(consoleToggleRefusal(shell(), LEAVE)).toBeNull();
  });

  it("hides from another pinned operator who holds People Edit", () => {
    expect(
      consoleToggleRefusal(
        shell({ pinnedInUser: supervisor, effectiveUserId: "supervisor" }),
        LEAVE
      )
    ).not.toBeNull();
  });

  // Unpinned, the middleware's permissions are the station account's own.
  it("hides when nobody is pinned in", () => {
    expect(
      consoleToggleRefusal(shell({ pinnedInUser: null }), LEAVE)
    ).not.toBeNull();
  });
});

describe("entering console mode", () => {
  it("lets the session user with People Edit enter", () => {
    expect(
      consoleToggleRefusal(caller({ consoleMode: false }), ENTER)
    ).toBeNull();
    expect(
      consoleToggleRefusal(
        shell({ consoleMode: false, pinnedInUser: null, consoleEnabled: null }),
        ENTER
      )
    ).toBeNull();
  });

  it("refuses the session user without People Edit", () => {
    expect(
      consoleToggleRefusal(
        caller({ consoleMode: false, permissions: {} }),
        ENTER
      )
    ).not.toBeNull();
  });

  // The station's own PIN is the only way back out: entering without one would lock the terminal.
  it("refuses a station account with no console PIN", () => {
    expect(
      consoleToggleRefusal(caller({ consoleMode: false }), {
        leaving: false,
        stationHasPin: false,
        terminalOf: null
      })
    ).not.toBeNull();
    expect(
      consoleToggleRefusal(
        shell({ consoleMode: false, pinnedInUser: null, consoleEnabled: null }),
        { leaving: false, stationHasPin: false, terminalOf: null }
      )
    ).not.toBeNull();
  });

  // One browser is one company's terminal: entering for another would unbind it.
  it("refuses a browser that is another company's terminal", () => {
    expect(
      consoleToggleRefusal(caller({ consoleMode: false }), {
        leaving: false,
        stationHasPin: true,
        terminalOf: "c2"
      })
    ).not.toBeNull();
    expect(
      consoleToggleRefusal(caller({ consoleMode: false }), {
        leaving: false,
        stationHasPin: true,
        terminalOf: "c1"
      })
    ).toBeNull();
  });
});

// Leaving clears the device cookie, which may name another company's terminal.
describe("leaving outside console mode", () => {
  it("refuses a session that is not in console mode", () => {
    expect(
      consoleToggleRefusal(caller({ consoleMode: false }), LEAVE)
    ).not.toBeNull();
  });
});
