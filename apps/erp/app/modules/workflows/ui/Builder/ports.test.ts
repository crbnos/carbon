// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MessageDescriptor } from "@lingui/core";
import { describe, expect, it } from "vitest";
import { createNode } from "./graph";
import { conditionPathLabel, portsFor } from "./ports";

/** Stand-in for `useLingui()`'s `t`: resolves a descriptor without a catalog. */
const t = (descriptor: MessageDescriptor): string =>
  typeof descriptor === "string"
    ? descriptor
    : (descriptor.message ?? descriptor.id);

describe("portsFor", () => {
  it("tones the success and failure handles, leaving the rest default", () => {
    const node = createNode("action", { x: 0, y: 0 });
    const tones = Object.fromEntries(
      portsFor(node, t).map((p) => [p.id, p.tone])
    );
    expect(tones).toEqual({ success: "success", failure: "failure" });
  });

  it("anchors condition paths inline and everything else on the card", () => {
    const condition = createNode("condition", { x: 0, y: 0 });
    for (const port of portsFor(condition, t)) {
      expect(port.anchor).toBe("inline");
    }
    const action = createNode("action", { x: 0, y: 0 });
    for (const port of portsFor(action, t)) {
      expect(port.anchor).toBe("card");
    }
  });
});

describe("conditionPathLabel", () => {
  it("labels ports with the same words as the path pill", () => {
    const node = createNode("condition", { x: 0, y: 0 });
    if (node.type !== "condition") throw new Error("wrong kind");
    for (const port of portsFor(node, t)) {
      expect(port.label).toBe(conditionPathLabel(node.data.paths, port.id, t));
    }
    expect(portsFor(node, t).map((p) => p.label)).toEqual(["If", "Otherwise"]);
  });
});
