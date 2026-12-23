// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { formatMethodVersion } from "./methodVersion";

const released = {
  version: 3,
  status: "Active",
  versionLabel: "1.2.0"
} as const;

// What an operator reads beside the job: which method, and whether to notice it.
describe("formatMethodVersion", () => {
  it("names a released version by its label alone", () => {
    expect(formatMethodVersion(released)).toBe("v1.2.0");
  });

  it("says when the version is archived or a draft", () => {
    expect(formatMethodVersion({ ...released, status: "Archived" })).toBe(
      "v1.2.0 Archived"
    );
    expect(
      formatMethodVersion({ version: 4, status: "Draft", versionLabel: null })
    ).toBe("Draft");
  });

  it("adds the operation's own version when it is known", () => {
    expect(formatMethodVersion({ ...released, operationVersion: 3 })).toBe(
      "v1.2.0 · operation v3"
    );
    expect(formatMethodVersion({ ...released, operationVersion: null })).toBe(
      "v1.2.0"
    );
  });
});
