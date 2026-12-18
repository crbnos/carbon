// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { parseBinding } from "./binding";

const MD = `---
id: bug-reorder
kind: bug
title: Reorder button misaligns
risk: low
acceptance:
- Button centers at <640px
- No console errors
---
Some freeform notes.`;

describe("parseBinding", () => {
  it("parses scalar fields and the acceptance list", () => {
    const b = parseBinding(MD);
    expect(b.id).toBe("bug-reorder");
    expect(b.kind).toBe("bug");
    expect(b.title).toBe("Reorder button misaligns");
    expect(b.risk).toBe("low");
    expect(b.acceptance).toEqual([
      "Button centers at <640px",
      "No console errors"
    ]);
  });

  it("throws on missing required fields", () => {
    expect(() => parseBinding("---\nkind: bug\n---")).toThrow(/id/);
  });

  it("captures the markdown body as grooming notes, omits when empty", () => {
    expect(parseBinding(MD).notes).toBe("Some freeform notes.");
    expect(parseBinding("---\nid: x\nkind: bug\n---").notes).toBeUndefined();
    expect(
      parseBinding("---\nid: x\nkind: bug\n---\n\n  \n").notes
    ).toBeUndefined();
  });

  it("parses an optional numeric issue, omits it when absent or non-numeric", () => {
    expect(parseBinding(`${MD}`).issue).toBeUndefined();
    expect(parseBinding("---\nid: x\nkind: bug\nissue: 450\n---").issue).toBe(
      450
    );
    expect(
      parseBinding("---\nid: x\nkind: bug\nissue: not-a-number\n---").issue
    ).toBeUndefined();
  });
});
