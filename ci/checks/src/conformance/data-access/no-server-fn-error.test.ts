// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { noServerFnError } from "./no-server-fn-error";

describe("noServerFnError", () => {
  const scan = (src: string) =>
    noServerFnError.scan("apps/erp/app/modules/x/x.service.ts", src);

  it("no-server-fn-error flags the old error family and its bridges", () => {
    expect(
      scan(`  if (!order) throw new NotFoundError("Order not found");`)
    ).toHaveLength(1);
    expect(
      scan(`  throw new InvalidInputError("The order is cancelled");`)
    ).toHaveLength(1);
    expect(
      scan(
        `  if (error instanceof ServerFnError) return { data: null, error };`
      )
    ).toHaveLength(1);
    expect(
      scan(`  return fromServerFn(ctx, voided.error, "Failed to void");`)
    ).toHaveLength(1);
  });

  it("accepts a refusal, and another package's error of a similar name", () => {
    expect(
      scan(
        `  if (!order) throw new NotFoundRefusal({ message: "Order not found" });`
      )
    ).toHaveLength(0);
    expect(
      scan(`  if (!existing) throw new MountNotFoundError("record", mountId);`)
    ).toHaveLength(0);
    expect(scan(`  ["NotFoundError", "unavailable"],`)).toHaveLength(0);
  });
});
