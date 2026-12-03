// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { consoleToggleRefusal } from "./console-toggle";

// What `authorize` returns to console.toggle (the shell passes the same from its context): in console mode `userId` is the pinned operator.
const caller = (
  overrides: Partial<Parameters<typeof consoleToggleRefusal>[0]> = {}
) => ({
  companyId: "c1",
  userId: "station",
  sessionUserId: "station",
  consoleMode: true,
  ...overrides
});

const LEAVE = { leaving: true } as const;
const enter = (stationHasPin = true, terminalOf: string | null = null) =>
  ({ leaving: false, stationHasPin, terminalOf }) as const;

describe("leaving console mode", () => {
  it("lets the station account, pinned in itself, leave", () => {
    expect(consoleToggleRefusal(caller(), LEAVE)).toBeNull();
  });

  // Leaving hands the browser to the station account: another operator would become it.
  it("refuses another pinned operator", () => {
    expect(consoleToggleRefusal(caller({ userId: "supervisor" }), LEAVE)).toBe(
      "notStation"
    );
  });

  // The shell asks before anyone is pinned in; the action's `authorize` shows the PIN pad then.
  it("refuses a terminal with nobody pinned in", () => {
    expect(consoleToggleRefusal(caller({ userId: null }), LEAVE)).toBe(
      "notStation"
    );
  });

  // Leaving clears the device cookie, which may name another company's terminal.
  it("refuses a session that is not in console mode", () => {
    expect(consoleToggleRefusal(caller({ consoleMode: false }), LEAVE)).toBe(
      "notStation"
    );
  });
});

describe("entering console mode", () => {
  it("lets a station account with a PIN enter", () => {
    expect(
      consoleToggleRefusal(caller({ consoleMode: false }), enter())
    ).toBeNull();
  });

  // The station's own PIN is the only way back out: entering without one would lock the terminal.
  it("refuses a station account with no console PIN", () => {
    expect(
      consoleToggleRefusal(caller({ consoleMode: false }), enter(false))
    ).toBe("noPin");
  });

  // One browser is one company's terminal: entering for another would unbind it.
  it("refuses a browser that is another company's terminal", () => {
    expect(
      consoleToggleRefusal(caller({ consoleMode: false }), enter(true, "c2"))
    ).toBe("otherTerminal");
    expect(
      consoleToggleRefusal(caller({ consoleMode: false }), enter(true, "c1"))
    ).toBeNull();
  });
});
