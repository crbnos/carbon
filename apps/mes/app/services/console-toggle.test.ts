// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  enterConsoleRefusal,
  leaveConsoleRefusal
} from "#/services/console-toggle";

// In console mode the acting user is the person pinned in, or the station once its own PIN checked.
const leave = (
  overrides: Partial<Parameters<typeof leaveConsoleRefusal>[0]> = {}
) =>
  leaveConsoleRefusal({
    consoleMode: true,
    sessionUserId: "station",
    actingUserId: "station",
    ...overrides
  });

const enter = (
  overrides: Partial<Parameters<typeof enterConsoleRefusal>[0]> = {}
) =>
  enterConsoleRefusal({
    companyId: "c1",
    terminalOf: null,
    ...overrides
  });

describe("leaving console mode", () => {
  it("lets the station account leave", () => {
    expect(leave()).toBeNull();
  });

  // Leaving hands the browser to the station account: another operator would become it.
  it("refuses another pinned operator", () => {
    expect(leave({ actingUserId: "supervisor" })).toBe("notStation");
  });

  // Nobody pinned in and no station PIN: nobody vouches for leaving.
  it("refuses a terminal nobody acts at", () => {
    expect(leave({ actingUserId: null })).toBe("notStation");
  });

  // Leaving clears the device cookie, which may name another company's terminal.
  it("refuses a session that is not in console mode", () => {
    expect(leave({ consoleMode: false })).toBe("notStation");
  });
});

describe("entering console mode", () => {
  // A station with no PIN still has a way out: "Sign out of this terminal" ends its session.
  it("lets a browser that is no terminal enter", () => {
    expect(enter()).toBeNull();
  });

  // One browser is one company's terminal: entering for another would unbind it.
  it("refuses a browser that is another company's terminal", () => {
    expect(enter({ terminalOf: "c2" })).toBe("otherTerminal");
    expect(enter({ terminalOf: "c1" })).toBeNull();
  });
});
