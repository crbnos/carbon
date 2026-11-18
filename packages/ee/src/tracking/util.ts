// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createHmac, timingSafeEqual } from "node:crypto";
import { parseAbsolute } from "@internationalized/date";

/** A signature whose timestamp is further than this from now fails. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/** A constant-time comparison of 2 strings. */
export function equalText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * An ISO date-time as a UTC instant, or null when it is not one. A value with
 * no zone is read as UTC: providers document their times as UTC, and Shippo
 * sends some without the "Z".
 */
export function toUtcInstant(value: string): string | null {
  const text = value.trim();
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}Z`;
  try {
    return parseAbsolute(zoned, "UTC").toAbsoluteString();
  } catch {
    return null;
  }
}

/** A setting as a trimmed string; empty when it is missing. */
export function secretText(secrets: Record<string, unknown>, key: string) {
  const value = secrets[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Checks a `t=<unix seconds>,v1=<hex>` signature: the HMAC-SHA256 of
 * `${t}.${body}`, keyed by the secret. Fails when `t` is more than
 * SIGNATURE_TOLERANCE_SECONDS from now. Shippo signs this way, as Stripe does.
 */
export function verifyTimestampedHmac(args: {
  body: string;
  secret: string;
  signature: string;
  nowMs: number;
}): boolean {
  if (!args.secret) return false;
  const parts = new Map(
    args.signature.split(",").map((part) => {
      const index = part.indexOf("=");
      return [part.slice(0, index).trim(), part.slice(index + 1).trim()];
    })
  );
  const timestamp = parts.get("t");
  const signature = parts.get("v1")?.toLowerCase();
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (
    Math.abs(args.nowMs - Number(timestamp) * 1000) >
    SIGNATURE_TOLERANCE_SECONDS * 1000
  ) {
    return false;
  }
  const expected = createHmac("sha256", args.secret)
    .update(`${timestamp}.${args.body}`)
    .digest("hex");
  return equalText(signature, expected);
}
