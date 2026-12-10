// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { parseElementPlanFieldValue } from "./projects.models";

const document = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Typed" }] }]
};

describe("a project element's description", () => {
  it("takes Markdown and a document alike in a change request", () => {
    const markdown = parseElementPlanFieldValue("description", "**Owner:** GM");
    expect(markdown).toMatchObject({ value: { type: "doc" } });
    expect(
      parseElementPlanFieldValue("description", JSON.stringify(document))
    ).toEqual({ value: document });
    expect(parseElementPlanFieldValue("description", null)).toEqual({
      value: null
    });
  });
});
