// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { mustConfirmScan } from "./security.server";

const scan = (url: string, site: string) =>
  new Request(`https://mes.example.com${url}`, {
    headers: { "sec-fetch-site": site }
  });

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown");
}

describe("mustConfirmScan", () => {
  it("sends a link opened from another site back to itself, marked to confirm", () => {
    const response = thrown(() =>
      mustConfirmScan(scan("/x/start/op-1?type=Machine", "cross-site"))
    );
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).headers.get("Location")).toBe(
      "/x/start/op-1?type=Machine&confirm=1"
    );
  });

  // Back, a reload, a revalidation and the return from sign-in all arrive
  // from this site: without the mark in the URL they would write.
  it.each(["same-origin", "same-site", "none"])(
    "asks again when a marked link is opened from %s",
    (site) => {
      expect(
        mustConfirmScan(scan("/x/start/op-1?type=Machine&confirm=1", site))
      ).toBe(true);
    }
  );

  it.each(["same-origin", "same-site", "none"])(
    "writes at once for an unmarked link opened from %s",
    (site) => {
      expect(mustConfirmScan(scan("/x/end/op-1", site))).toBe(false);
    }
  );
});
