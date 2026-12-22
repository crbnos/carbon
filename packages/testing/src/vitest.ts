// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Vitest, taught better-result: `toBeOk` and `toBeRefused` for a service
// function's Result, and an equality tester so `toEqual` compares Results and
// tagged errors by what they hold. Without it `toEqual` walks them as
// iterables (they are, for `Result.gen`) and panics. Loaded as a setup file:
// `setupFiles: ["@carbon/testing/vitest"]`.
//
// A failure message's first line says what came back (`got Conflict (409): …`):
// `crbn test`'s summary and a CI annotation show that line alone. The
// expected and received values follow it.

import { expect } from "vitest";

type Settled = {
  status: "ok" | "error";
  isOk(): boolean;
  value?: unknown;
  error?: unknown;
};

type Tagged = { _tag: string; message?: string };

function isResult(value: unknown): value is Settled {
  return (
    typeof value === "object" &&
    value !== null &&
    "status" in value &&
    (value.status === "ok" || value.status === "error") &&
    "isOk" in value &&
    typeof value.isOk === "function"
  );
}

function isTagged(value: unknown): value is Tagged {
  return (
    value instanceof Error && "_tag" in value && typeof value._tag === "string"
  );
}

/** A tagged error's fields as data: its tag, message and own fields, never its cause or stack. */
function fieldsOf(error: Tagged): Record<string, unknown> {
  const own = Object.entries(error).filter(
    ([key]) => key !== "cause" && key !== "stack" && key !== "name"
  );
  return {
    ...Object.fromEntries(own),
    _tag: error._tag,
    message: error.message
  };
}

/** A refusal as a failure message names it: `Conflict (409): Changed by someone else`. */
function described(error: unknown): string {
  if (!isTagged(error)) return String(error).split("\n")[0] ?? "";
  const status =
    "status" in error && typeof error.status === "number"
      ? ` (${error.status})`
      : "";
  const [summary = ""] = (error.message ?? "").split("\n");
  return `${error._tag}${status}: ${summary}`;
}

/** What kind of value it is, in a word: the first line of a message stays one line. */
function kindOf(value: unknown): string {
  if (value === null) return "null";
  if (typeof value !== "object") return typeof value;
  return value.constructor?.name ?? "object";
}

/** `{ a: { b: 1 } }` as a matcher that, like `toMatchObject`, ignores keys left out at every level. */
function containing(expected: unknown): unknown {
  if (
    typeof expected !== "object" ||
    expected === null ||
    Array.isArray(expected) ||
    Object.getPrototypeOf(expected) !== Object.prototype
  ) {
    return expected;
  }
  return expect.objectContaining(
    Object.fromEntries(
      Object.entries(expected).map(([key, value]) => [key, containing(value)])
    )
  );
}

type ServiceErrorClass = abstract new (...args: never[]) => unknown;
type RefusalExpectation = string | ServiceErrorClass | Record<string, unknown>;

expect.addEqualityTesters([
  function resultEquality(a, b, customTesters) {
    if (isResult(a) && isResult(b)) {
      return (
        a.status === b.status &&
        this.equals(
          a.status === "ok" ? a.value : a.error,
          b.status === "ok" ? b.value : b.error,
          customTesters
        )
      );
    }
    if (isTagged(a) && isTagged(b)) {
      return this.equals(fieldsOf(a), fieldsOf(b), customTesters);
    }
    return undefined;
  }
]);

expect.extend({
  toBeOk(received: unknown, ...expected: [value?: unknown]) {
    const { printReceived, printExpected } = this.utils;
    if (!isResult(received)) {
      return {
        pass: false,
        message: () =>
          `expected a Result, got ${kindOf(received)}\n\nReceived: ${printReceived(received)}`
      };
    }
    if (!received.isOk()) {
      return {
        pass: false,
        message: () => `expected Ok, got ${described(received.error)}`
      };
    }
    const pass =
      expected.length === 0 || this.equals(received.value, expected[0]);
    return {
      pass,
      message: () =>
        pass
          ? `expected not to be Ok${expected.length ? ` with ${printExpected(expected[0])}` : ""}`
          : `got Ok, but not with the value expected\n\n${this.utils.diff(expected[0], received.value) ?? `Expected: ${printExpected(expected[0])}\nReceived: ${printReceived(received.value)}`}`
    };
  },

  toBeRefused(received: unknown, expected?: RefusalExpectation) {
    const { printReceived, printExpected } = this.utils;
    if (!isResult(received)) {
      return {
        pass: false,
        message: () =>
          `expected a Result, got ${kindOf(received)}\n\nReceived: ${printReceived(received)}`
      };
    }
    if (received.isOk()) {
      return {
        pass: false,
        message: () =>
          `expected a refusal, got Ok\n\nReceived: ${printReceived(received.value)}`
      };
    }
    const { error } = received;
    const pass =
      expected === undefined
        ? true
        : typeof expected === "string"
          ? isTagged(error) && error._tag === expected
          : typeof expected === "function"
            ? error instanceof expected
            : this.equals(error, containing(expected));
    return {
      pass,
      message: () =>
        pass
          ? `expected not to be refused${expected === undefined ? "" : ` as ${printExpected(expected)}`}, got ${described(error)}`
          : `got ${described(error)}, not the refusal expected\n\nExpected: ${printExpected(expected)}\nReceived: ${printReceived(isTagged(error) ? fieldsOf(error) : error)}`
    };
  }
});

interface ResultMatchers<R = unknown> {
  /** The Result succeeded, with this value when one is given (compared as `toEqual` does). */
  toBeOk(value?: unknown): R;
  /**
   * The Result was refused: by this tag (`"Conflict"`), this class
   * (`ConflictError`), or with these fields, compared as `toMatchObject`
   * does (`{ category: "rule", message: expect.stringMatching(/period/) }`).
   */
  toBeRefused(expected?: RefusalExpectation): R;
}

declare module "vitest" {
  interface Matchers<
    R extends void | Promise<void> = void | Promise<void>,
    T = unknown
  > extends ResultMatchers<R> {}
}
