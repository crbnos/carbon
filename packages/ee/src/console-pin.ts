// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { z } from "zod";

/**
 * How many digits a console PIN has. Fixed, not a setting: `set_employee_pin`
 * and the MES console keypad take exactly 4 digits, and `isEasyPin` judges
 * 4-digit PINs only.
 */
export const CONSOLE_PIN_LENGTH = 4;

const PIN_DIGITS = new RegExp(`^\\d{${CONSOLE_PIN_LENGTH}}$`);

/** Straight down and straight up the middle column of a keypad. */
const KEYPAD_LINES = new Set(["2580", "0852"]);

/**
 * Whether a 4-digit PIN is one a coworker would try first: one digit four
 * times, a run up or down, two digits taking turns, a keypad line, or a year
 * from 1900 to 2099. A PIN that is not 4 digits is not judged here.
 */
export function isEasyPin(pin: string): boolean {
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
