// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { z } from "zod";

const PIN_DIGITS = /^\d{4}$/;

/** Straight down and straight up the middle column of a keypad. */
const KEYPAD_LINES = new Set(["2580", "0852"]);

/**
 * Whether a 4-digit PIN is one a coworker would try first: one digit four
 * times, a run up or down, two digits taking turns, a keypad line, or a year
 * from 1900 to 2099. A PIN that is not 4 digits is not judged here.
 */
function isEasyPin(pin: string): boolean {
  if (!PIN_DIGITS.test(pin)) return false;
  const digits = [...pin].map(Number);
  const steps = digits.slice(1).map((digit, i) => digit - digits[i]!);
  const run = (step: number) => steps.every((s) => s === step);
  const year = Number(pin);
  return (
    run(1) ||
    run(-1) ||
    // Also one digit four times.
    (digits[0] === digits[2] && digits[1] === digits[3]) ||
    KEYPAD_LINES.has(pin) ||
    (year >= 1900 && year <= 2099)
  );
}

/**
 * A console PIN an admin chooses: 4 digits, and not an easy one. The PIN pins
 * in as its person at any console, so a guessable one hands over their
 * shop-floor identity.
 */
export const consolePinSchema = z
  .string()
  .regex(PIN_DIGITS, "Enter a 4-digit PIN")
  .refine(
    (pin) => !isEasyPin(pin),
    "This PIN is easy to guess. Avoid repeated digits or pairs (1111, 1212), runs (1234, 4321), keypad lines (2580) and years"
  );

/**
 * A generated console PIN: the first draw from 0 to 9999 that is not an easy
 * PIN, padded to 4 digits. Carbon never generates a PIN an admin could not
 * choose.
 *
 * @param draw - A random whole number from 0 to 9999.
 */
export function nextConsolePin(draw: () => number): string {
  let pin: string;
  do {
    pin = draw().toString().padStart(4, "0");
  } while (isEasyPin(pin));
  return pin;
}
