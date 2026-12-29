// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { noTryCatchInOperation } from "./no-try-catch-in-operation";

describe("no-try-catch-in-operation", () => {
  it("flags a try block and a promise's .catch()", () => {
    expect(
      findings(
        noTryCatchInOperation,
        `try {
  await save();
} catch (error) {
  failed(error);
}
await notify().catch((error) => logger.error("x", { error }));`
      ).map(({ line }) => line)
    ).toEqual([1, 6]);
  });

  it("accepts a failure read with Result.tryPromise", () => {
    expect(
      snippets(
        noTryCatchInOperation,
        `const saved = await Result.tryPromise({ try: () => save(), catch: (error) => error });
if (saved.isErr()) failed(saved.error);`
      )
    ).toEqual([]);
  });
});
