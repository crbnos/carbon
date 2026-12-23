// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { draftReleaseNote } from "./release-note";

describe("draftReleaseNote", () => {
  it("lists the notes of the Draft's saves, one per line, newest last", () => {
    expect(
      draftReleaseNote([
        { source: "Editor", message: "Inspect edges before welding" },
        { source: "API", message: "Add deburr step" }
      ])
    ).toBe("Add deburr step\nInspect edges before welding");
  });

  it("leaves out empty notes, notes the system wrote and a note saved twice", () => {
    expect(
      draftReleaseNote([
        { source: "Editor", message: "Add deburr step" },
        {
          source: "Sync",
          message: "Updated to the component's active version"
        },
        { source: "Editor", message: "  " },
        { source: "Copy", message: "Copied from v1.0.0" },
        { source: "Editor", message: "Add deburr step" }
      ])
    ).toBe("Add deburr step");
  });
});
