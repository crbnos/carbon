// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { materialForItem, withInteractiveMentions } from "./mention";

const material = (id: string, itemId: string, jobOperationId: string) => ({
  id,
  itemId,
  jobOperationId
});

describe("materialForItem", () => {
  const materials = [
    material("m1", "bolt", "op-other"),
    material("m2", "bolt", "op-this"),
    material("m3", "nut", "op-other")
  ];

  it("prefers the material this operation consumes", () => {
    expect(materialForItem(materials, "bolt", "op-this")?.id).toBe("m2");
  });

  it("falls back to the job's first material for the item", () => {
    expect(materialForItem(materials, "nut", "op-this")?.id).toBe("m3");
  });

  it("finds nothing for a part the job does not use", () => {
    expect(materialForItem(materials, "washer", "op-this")).toBeNull();
  });
});

describe("withInteractiveMentions", () => {
  it("makes every mention chip a focusable button", () => {
    const html =
      '<p><span data-type="mention" class="mention" data-id="a">@A</span> and <span data-type="mention" class="mention" data-id="b">@B</span></p>';
    expect(withInteractiveMentions(html)).toBe(
      '<p><span data-type="mention" role="button" tabindex="0" class="mention" data-id="a">@A</span> and <span data-type="mention" role="button" tabindex="0" class="mention" data-id="b">@B</span></p>'
    );
  });

  it("leaves text without mentions alone", () => {
    expect(withInteractiveMentions("<p>data-type</p>")).toBe(
      "<p>data-type</p>"
    );
  });
});
