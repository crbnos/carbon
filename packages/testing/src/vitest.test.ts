// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import "./vitest";

class Conflict extends Error {
  readonly _tag = "Conflict";
  readonly status = 409;
}

// The shape the matchers read, as better-result's Ok and Err have it.
const ok = (value: unknown) => ({ status: "ok", isOk: () => true, value });
const err = (error: unknown) => ({ status: "error", isOk: () => false, error });

const firstLine = (assertion: () => void): string => {
  try {
    assertion();
  } catch (error) {
    return (error as Error).message.split("\n")[0] ?? "";
  }
  throw new Error("The assertion passed");
};

describe("a failed matcher's first line", () => {
  it("says what came back, as the test summary shows it alone", () => {
    expect(
      firstLine(() =>
        expect(
          err(new Conflict("Changed by someone else\nReload it"))
        ).toBeRefused({
          category: "rule"
        })
      )
    ).toBe(
      "got Conflict (409): Changed by someone else, not the refusal expected"
    );
    expect(
      firstLine(() => expect(ok({ id: 1, name: "Rig" })).toBeOk({ id: 1 }))
    ).toBe("got Ok, but not with the value expected");
    expect(firstLine(() => expect(ok({ id: 1 })).toBeRefused())).toBe(
      "expected a refusal, got Ok"
    );
    expect(firstLine(() => expect(err(new Conflict("Changed"))).toBeOk())).toBe(
      "expected Ok, got Conflict (409): Changed"
    );
    expect(firstLine(() => expect({ data: { id: 1 } }).toBeOk())).toBe(
      "expected a Result, got Object"
    );
  });
});
