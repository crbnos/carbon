// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { noWaitForResponse } from "./no-wait-for-response";

describe("no-wait-for-response", () => {
  it("flags a wait for a response", () => {
    expect(
      findings(
        noWaitForResponse,
        `const saved = page.waitForResponse((r) => r.ok());
await page.keyboard.press("Tab");
await Promise.all([this.page.waitForResponse("**/save"), button.click()]);`
      ).map(({ line }) => line)
    ).toEqual([1, 3]);
  });

  it("accepts a wait for the page to be idle, and for a request", () => {
    expect(
      snippets(
        noWaitForResponse,
        `await ui.idle();
await page.waitForRequest((r) => r.method() === "POST");`
      )
    ).toEqual([]);
  });
});
