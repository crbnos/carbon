// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { batchTagFor } from "./timer";

describe("the batch a Start is tagged with", () => {
  it.each(["Active", "Completing"])(
    "is the operation's batch while the batch is %s",
    (status) => {
      expect(batchTagFor(status, "bat1")).toBe("bat1");
    }
  );

  it.each(["Planned", "Completed", null])(
    "is none while the batch is %s",
    (status) => {
      expect(batchTagFor(status, "bat1")).toBeUndefined();
    }
  );

  it("is none for an unbatched operation", () => {
    expect(batchTagFor("Active", null)).toBeUndefined();
  });
});
