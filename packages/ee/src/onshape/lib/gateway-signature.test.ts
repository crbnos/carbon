// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  signGatewayRequest,
  verifyGatewaySignature
} from "./gateway-signature";

const secret = "test-secret";
const timestamp = "1700000000";
const now = 1_700_000_000;
const request = {
  method: "GET",
  pathname: "/api/integrations/onshape-v2/lookup",
  rawQuery: "onshapeCompanyId=abc123"
};

// The vector the Go gateway asserts too: HMAC-SHA256 with `test-secret` over
// "1700000000\nGET\n/api/integrations/onshape-v2/lookup\nonshapeCompanyId=abc123".
const VECTOR =
  "v1=4a45f8164242c4b84bd124c2163de62148580c92064a2350540144afccb3fe8d";

describe("signGatewayRequest", () => {
  it("signs the shared test vector", () => {
    expect(signGatewayRequest(secret, timestamp, request)).toBe(VECTOR);
  });

  it("signs the method in upper case", () => {
    expect(
      signGatewayRequest(secret, timestamp, { ...request, method: "get" })
    ).toBe(VECTOR);
  });
});

describe("verifyGatewaySignature", () => {
  const verify = (
    overrides: Partial<Parameters<typeof verifyGatewaySignature>[0]> = {}
  ) =>
    verifyGatewaySignature({
      secret,
      timestamp,
      signature: VECTOR,
      request,
      now,
      ...overrides
    });

  it("accepts the gateway's signature of the request", () => {
    expect(verify()).toEqual({ ok: true });
  });

  it("accepts a timestamp at the edge of the skew, either side", () => {
    expect(verify({ now: now + 300 })).toEqual({ ok: true });
    expect(verify({ now: now - 300 })).toEqual({ ok: true });
  });

  it("refuses a timestamp past the skew, either side", () => {
    expect(verify({ now: now + 301 })).toEqual({
      ok: false,
      reason: "stale-timestamp"
    });
    expect(verify({ now: now - 301 })).toEqual({
      ok: false,
      reason: "stale-timestamp"
    });
  });

  it.each([null, undefined, ""])("refuses a missing timestamp %s", (value) => {
    expect(verify({ timestamp: value })).toEqual({
      ok: false,
      reason: "missing-timestamp"
    });
  });

  it.each(["1700000000.5", "-1700000000", "now", "1700000000000000"])(
    "refuses a timestamp that is not decimal unix seconds: %s",
    (value) => {
      expect(verify({ timestamp: value })).toEqual({
        ok: false,
        reason: "invalid-timestamp"
      });
    }
  );

  it.each([null, undefined, ""])("refuses a missing signature %s", (value) => {
    expect(verify({ signature: value })).toEqual({
      ok: false,
      reason: "missing-signature"
    });
  });

  it.each([
    VECTOR.slice(3),
    `v2=${VECTOR.slice(3)}`,
    `v1=${VECTOR.slice(3, -2)}`,
    `v1=${VECTOR.slice(3)}00`,
    "v1=not-hex"
  ])("refuses a malformed signature %s", (value) => {
    expect(verify({ signature: value })).toEqual({
      ok: false,
      reason: "invalid-signature"
    });
  });

  it("refuses a signature made with another secret", () => {
    expect(
      verify({ signature: signGatewayRequest("other", timestamp, request) })
    ).toEqual({ ok: false, reason: "invalid-signature" });
  });

  it("refuses a signature over another timestamp, path or query", () => {
    expect(
      verify({ signature: signGatewayRequest(secret, "1700000001", request) })
    ).toEqual({ ok: false, reason: "invalid-signature" });
    expect(
      verify({
        request: { ...request, pathname: "/api/integrations/onshape-v2/other" }
      })
    ).toEqual({ ok: false, reason: "invalid-signature" });
    expect(
      verify({ request: { ...request, rawQuery: "onshapeCompanyId=abc124" } })
    ).toEqual({ ok: false, reason: "invalid-signature" });
  });
});
