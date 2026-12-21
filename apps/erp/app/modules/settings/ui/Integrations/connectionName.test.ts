// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { suggestConnectionName } from "./connectionName";

describe("suggestConnectionName", () => {
  it("uses the app's own name when nothing is connected", () => {
    expect(suggestConnectionName("Google Calendar", new Set())).toBe(
      "Google Calendar"
    );
  });

  // The reported bug: one account connected, and the suggestion collided with it.
  // A gap is fine to reuse — the point is a name nobody holds, not the highest number.
  it("fills a gap left by a renamed account", () => {
    expect(
      suggestConnectionName(
        "Google Calendar",
        new Set(["Google Calendar", "Google Calendar 3"])
      )
    ).toBe("Google Calendar 2");
  });
});
