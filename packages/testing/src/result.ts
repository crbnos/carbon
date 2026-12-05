// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A Result (better-result, as a service function returns it) read by a test.
// Compare what these return, never the Result itself: an `Err` and a tagged
// error are iterable (for `Result.gen`), and `toEqual` iterating one panics.

type Settled = { isOk(): boolean };
type ValueOf<R> = R extends { value: infer T } ? T : never;
type ErrorOf<R> = R extends { error: infer E } ? E : never;

/** The value of a result a test expects to succeed: fails naming the refusal otherwise. */
export function expectOk<R extends Settled>(result: R): ValueOf<R> {
  if (!result.isOk()) {
    const { error } = result as unknown as {
      error: { category?: string; message?: string };
    };
    throw new Error(
      `Expected a value, got the refusal ${error.category ?? ""}: ${error.message ?? String(error)}`
    );
  }
  return (result as unknown as { value: ValueOf<R> }).value;
}

/** The refusal of a result a test expects to fail: fails naming the value otherwise. */
export function expectRefusal<R extends Settled>(result: R): ErrorOf<R> {
  if (result.isOk()) {
    const { value } = result as unknown as { value: unknown };
    throw new Error(`Expected a refusal, got: ${JSON.stringify(value)}`);
  }
  return (result as unknown as { error: ErrorOf<R> }).error;
}

/** The refusal of a result, or null when it succeeded: for a test that checks either. */
export function errorIn<R extends Settled>(result: R): ErrorOf<R> | null {
  return result.isOk()
    ? null
    : (result as unknown as { error: ErrorOf<R> }).error;
}

/** The value of a result, or null when it was refused: for a test that checks either. */
export function valueIn<R extends Settled>(result: R): ValueOf<R> | null {
  return result.isOk()
    ? (result as unknown as { value: ValueOf<R> }).value
    : null;
}
