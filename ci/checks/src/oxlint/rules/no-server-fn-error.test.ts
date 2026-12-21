// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { snippets } from "../findings";
import { noServerFnError } from "./no-server-fn-error";

describe("no-server-fn-error", () => {
  it("flags the old error family and its bridges", () => {
    expect(
      snippets(
        noServerFnError,
        `import { InvalidInputError } from "./errors";
if (!order) throw new NotFoundError("Order not found");
if (error instanceof ServerFnError) report(error);
class ForbiddenError extends Error {}
export const voided = fromServerFn(ctx, error, "Failed to void");`
      )
    ).toEqual([
      "InvalidInputError",
      "NotFoundError",
      "ServerFnError",
      "ForbiddenError",
      "fromServerFn"
    ]);
  });

  it("accepts a refusal, and another package's error of a similar name", () => {
    expect(
      snippets(
        noServerFnError,
        `if (!order) throw new NotFoundRefusal({ message: "Order not found" });
if (!existing) throw new MountNotFoundError("record", mountId);
if (error instanceof NotFoundError) retry();
const names = [["NotFoundError", "unavailable"]];`
      )
    ).toEqual([]);
  });
});
