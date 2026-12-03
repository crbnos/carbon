// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { UNSAFE_ErrorResponseImpl as ErrorResponse } from "react-router";
import { describe, expect, it } from "vitest";
import { consoleRefusalBody, consoleRefusalOf } from "./console-refusal";

// What the MES shell's error boundary gets from `useRouteError` for a thrown `data(body, { status })`.
const routeError = (status: number, body: unknown) =>
  new ErrorResponse(status, "", body);

describe("consoleRefusalOf", () => {
  it.each(["consoleUnpinned", "consoleUnavailable"] as const)(
    "knows the %s refusal by its reason code",
    (code) => {
      expect(consoleRefusalOf(routeError(403, consoleRefusalBody(code)))).toBe(
        code
      );
    }
  );

  // Clients switch on `reason.code` alone: there is no second marker.
  it("carries the code as the reason, with its text as the message", () => {
    expect(consoleRefusalBody("consoleUnpinned")).toEqual({
      message: "Pin in to continue.",
      reason: { code: "consoleUnpinned", values: {} }
    });
  });

  // An operator must never see deployment internals.
  it("names no environment variable in the unavailable text", () => {
    expect(consoleRefusalBody("consoleUnavailable").message).not.toMatch(
      /SUPABASE|SECRET/
    );
  });

  it("leaves a page refusal to the error screen", () => {
    expect(
      consoleRefusalOf(
        routeError(403, { message: "x", reason: { code: "forbidden" } })
      )
    ).toBeNull();
  });

  it("needs the 403 status", () => {
    expect(
      consoleRefusalOf(routeError(500, consoleRefusalBody("consoleUnpinned")))
    ).toBeNull();
  });

  it("ignores errors that are not route responses", () => {
    expect(consoleRefusalOf(null)).toBeNull();
    expect(consoleRefusalOf("consoleUnpinned")).toBeNull();
    expect(consoleRefusalOf(new Error("consoleUnpinned"))).toBeNull();
    expect(consoleRefusalOf(routeError(403, "consoleUnpinned"))).toBeNull();
  });
});
