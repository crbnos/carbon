// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Auto-start: decided once per operation, at its first render.
import { describe, expect, it } from "vitest";
import { autoStartDecision } from "./useAutoStartTimer";

describe("autoStartDecision", () => {
  it("starts an untouched operation on its first render", () => {
    expect(autoStartDecision(null, "op_1", true)).toEqual({
      asked: "op_1",
      submit: true
    });
  });

  it("never starts later when a block on the first render clears", () => {
    const first = autoStartDecision(null, "op_1", false);
    expect(first).toEqual({ asked: "op_1", submit: false });
    expect(autoStartDecision(first.asked, "op_1", true)).toEqual({
      asked: "op_1",
      submit: false
    });
  });

  it("decides afresh for the next operation the screen opens", () => {
    expect(autoStartDecision("op_1", "op_2", true)).toEqual({
      asked: "op_2",
      submit: true
    });
  });
});
