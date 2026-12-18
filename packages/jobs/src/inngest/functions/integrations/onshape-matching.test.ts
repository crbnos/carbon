// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  escapeLikePattern,
  releaseKey,
  sharedNumberSuffix
} from "./onshape-matching";

// These three pure helpers are the entire Onshape→Carbon matching contract:
// releaseKey joins a released revision to item.readableIdWithRevision, and
// sharedNumberSuffix + escapeLikePattern decide which model item a released
// drawing attaches to. A wrong match here attaches CAD/drawings to the wrong
// part, so the edge cases are pinned rather than left to convention.

describe("releaseKey", () => {
  it("appends the revision with a dot separator", () => {
    expect(releaseKey("PRT-002033", "A")).toBe("PRT-002033.A");
    expect(releaseKey("PRT-002033", "A2")).toBe("PRT-002033.A2");
  });

  it("omits the revision when it is '0' (Carbon's default revision)", () => {
    expect(releaseKey("PRT-002033", "0")).toBe("PRT-002033");
  });
});

describe("sharedNumberSuffix", () => {
  it("strips the leading letter prefix, keeping the separator as the anchor", () => {
    expect(sharedNumberSuffix("DRW-002033")).toBe("-002033");
    expect(sharedNumberSuffix("ASM-002033")).toBe("-002033");
    expect(sharedNumberSuffix("DRW_002033")).toBe("_002033");
  });

  it("gives a drawing and its model the same suffix (the join key)", () => {
    expect(sharedNumberSuffix("DRW-002033")).toBe(
      sharedNumberSuffix("PRT-002033")
    );
  });

  it("returns '' when letters run straight into digits (no separator)", () => {
    expect(sharedNumberSuffix("DRW002033")).toBe("");
  });
});

describe("escapeLikePattern", () => {
  it("escapes % and _ so they match literally", () => {
    expect(escapeLikePattern("_002033")).toBe("\\_002033");
    expect(escapeLikePattern("PRT%33")).toBe("PRT\\%33");
  });
});
