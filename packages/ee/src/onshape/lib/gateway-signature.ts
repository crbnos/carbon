// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createHmac, timingSafeEqual } from "node:crypto";

// The integrations gateway signs every request to an instance. The Go gateway
// implements the same protocol, so a change here is a change there too.

export const GATEWAY_TIMESTAMP_HEADER = "X-Carbon-Gateway-Timestamp";
export const GATEWAY_SIGNATURE_HEADER = "X-Carbon-Gateway-Signature";

/** How far the request's timestamp may be from the instance's clock. */
export const GATEWAY_SIGNATURE_MAX_SKEW_SECONDS = 300;

const SIGNATURE = /^v1=([0-9a-f]{64})$/i;
const TIMESTAMP = /^\d{1,15}$/;

export type GatewayRequestParts = {
  method: string;
  /** The request path, `/api/integrations/onshape-v2/lookup`. */
  pathname: string;
  /** The query string without its leading `?`, as received. */
  rawQuery: string;
};

/** `${timestamp}\n${METHOD}\n${pathname}\n${rawQuery}`, the bytes both sides sign. */
export function gatewaySigningString(
  timestamp: string,
  request: GatewayRequestParts
): string {
  return `${timestamp}\n${request.method.toUpperCase()}\n${request.pathname}\n${request.rawQuery}`;
}

/** The `X-Carbon-Gateway-Signature` value: `v1=` and the lowercase hex HMAC-SHA256. */
export function signGatewayRequest(
  secret: string,
  timestamp: string,
  request: GatewayRequestParts
): string {
  return `v1=${createHmac("sha256", secret)
    .update(gatewaySigningString(timestamp, request), "utf8")
    .digest("hex")}`;
}

export type GatewaySignatureRefusal =
  | "missing-timestamp"
  | "invalid-timestamp"
  | "stale-timestamp"
  | "missing-signature"
  | "invalid-signature";

/**
 * Verifies a gateway request: a decimal unix timestamp within the skew, and a
 * signature over it and the request, compared in constant time.
 */
export function verifyGatewaySignature(args: {
  secret: string;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  request: GatewayRequestParts;
  /** Unix time in seconds; a fraction is fine, the skew is a window. */
  now: number;
}): { ok: true } | { ok: false; reason: GatewaySignatureRefusal } {
  const { secret, timestamp, signature, request, now } = args;
  if (!timestamp) return { ok: false, reason: "missing-timestamp" };
  if (!TIMESTAMP.test(timestamp)) {
    return { ok: false, reason: "invalid-timestamp" };
  }
  if (Math.abs(now - Number(timestamp)) > GATEWAY_SIGNATURE_MAX_SKEW_SECONDS) {
    return { ok: false, reason: "stale-timestamp" };
  }
  if (!signature) return { ok: false, reason: "missing-signature" };
  const hex = SIGNATURE.exec(signature)?.[1];
  if (!hex) return { ok: false, reason: "invalid-signature" };

  const expected = createHmac("sha256", secret)
    .update(gatewaySigningString(timestamp, request), "utf8")
    .digest();
  return timingSafeEqual(Buffer.from(hex, "hex"), expected)
    ? { ok: true }
    : { ok: false, reason: "invalid-signature" };
}
