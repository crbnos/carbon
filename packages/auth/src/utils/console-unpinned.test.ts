// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { UNSAFE_ErrorResponseImpl as ErrorResponse } from "react-router";
import { describe, expect, it } from "vitest";
import { consoleUnpinnedBody, isConsoleUnpinned } from "./console-unpinned";

// What the MES shell's error boundary gets from `useRouteError` for a thrown `data(body, { status })`.
const routeError = (status: number, body: unknown) =>
  new ErrorResponse(status, "", body);

describe("isConsoleUnpinned", () => {
  it("knows the unpinned refusal by its reason code", () => {
    expect(isConsoleUnpinned(routeError(403, consoleUnpinnedBody()))).toBe(
      true
    );
  });

  it("leaves a page refusal to the error screen", () => {
    expect(
      isConsoleUnpinned(
        routeError(403, { message: "x", reason: { code: "forbidden" } })
      )
    ).toBe(false);
  });

  it("needs the 403 status", () => {
    expect(isConsoleUnpinned(routeError(500, consoleUnpinnedBody()))).toBe(
      false
    );
  });

  it("ignores errors that are not route responses", () => {
    expect(isConsoleUnpinned(null)).toBe(false);
    expect(isConsoleUnpinned("consoleUnpinned")).toBe(false);
    expect(isConsoleUnpinned(new Error("consoleUnpinned"))).toBe(false);
    expect(isConsoleUnpinned(routeError(403, "consoleUnpinned"))).toBe(false);
  });
});
