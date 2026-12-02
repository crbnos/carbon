// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { UNSAFE_ErrorResponseImpl as ErrorResponse } from "react-router";
import { describe, expect, it } from "vitest";
import {
  consoleUnpinnedBody,
  isConsoleUnpinnedRefusal
} from "./console-unpinned";

// What the MES shell's error boundary gets from `useRouteError` for a thrown `data(body, { status })`.
const routeError = (status: number, body: unknown) =>
  new ErrorResponse(status, "", body);

describe("isConsoleUnpinnedRefusal", () => {
  it("knows the unpinned refusal by its marker", () => {
    expect(
      isConsoleUnpinnedRefusal(routeError(403, consoleUnpinnedBody()))
    ).toBe(true);
  });

  it("keeps the forbidden message and reason other 403s carry", () => {
    expect(consoleUnpinnedBody()).toMatchObject({
      message: expect.any(String),
      reason: { code: "forbidden", values: {} }
    });
  });

  it("leaves a page refusal with the same reason to the error screen", () => {
    const { refusal: _marker, ...pageRefusal } = consoleUnpinnedBody();
    expect(isConsoleUnpinnedRefusal(routeError(403, pageRefusal))).toBe(false);
  });

  it("needs the 403 status", () => {
    expect(
      isConsoleUnpinnedRefusal(routeError(500, consoleUnpinnedBody()))
    ).toBe(false);
  });

  it("ignores errors that are not route responses", () => {
    expect(isConsoleUnpinnedRefusal(null)).toBe(false);
    expect(isConsoleUnpinnedRefusal("consoleUnpinned")).toBe(false);
    expect(isConsoleUnpinnedRefusal(new Error("consoleUnpinned"))).toBe(false);
    expect(isConsoleUnpinnedRefusal(routeError(403, "consoleUnpinned"))).toBe(
      false
    );
  });
});
