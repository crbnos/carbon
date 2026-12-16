// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** 250 is the largest multiple of 10 a byte holds. A byte from 250 up is
 *  drawn again, so every digit stays equally likely. */
const UNBIASED_BYTES = 250;

/**
 * A random string of `length` decimal digits, each 0–9 equally likely, from
 * the platform's secure generator (Web Crypto, in the browser and on the
 * server). Use it for PINs and one-time codes, never `Math.random`.
 *
 * @throws RangeError when `length` is not a whole number of 1 or more.
 */
export function randomDigits(length: number): string {
  if (!Number.isInteger(length) || length < 1) {
    throw new RangeError(
      `A length of ${length} digits is not a whole number of 1 or more`
    );
  }
  let digits = "";
  const bytes = new Uint8Array(length);
  while (digits.length < length) {
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte < UNBIASED_BYTES && digits.length < length) {
        digits += String(byte % 10);
      }
    }
  }
  return digits;
}
