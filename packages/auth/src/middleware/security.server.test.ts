// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { markedToConfirm, mustConfirmScan } from "./security.server";

const scan = (url: string, site?: string) =>
  new Request(`https://mes.example.com${url}`, {
    headers: site ? { "sec-fetch-site": site } : {}
  });

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown");
}

const location = (run: () => unknown) => {
  const response = thrown(run);
  expect(response).toBeInstanceOf(Response);
  return (response as Response).headers.get("Location");
};

describe("mustConfirmScan", () => {
  // `none` is a load the browser started itself: Safari opening a link the
  // iPhone Camera read, a bookmark, a link from a desktop message app. Plain
  // http sends no Sec-Fetch-Site at all.
  it.each([
    { from: "cross-site", site: "cross-site" },
    { from: "none", site: "none" },
    { from: "an unknown site", site: "unknown" },
    { from: "a browser that sends no Sec-Fetch-Site", site: undefined }
  ])(
    "sends a link opened from $from back to itself, marked to confirm",
    ({ site }) => {
      expect(
        location(() =>
          mustConfirmScan(scan("/x/start/op-1?type=Machine", site))
        )
      ).toBe("/x/start/op-1?type=Machine&confirm=1");
    }
  );

  // Back, a reload, a revalidation and the return from sign-in all arrive
  // from this site: without the mark in the URL they would write.
  it.each(["same-origin", "same-site", "none", undefined])(
    "asks again when a marked link is opened from %s",
    (site) => {
      expect(
        mustConfirmScan(scan("/x/start/op-1?type=Machine&confirm=1", site))
      ).toBe(true);
    }
  );

  // A scanner typing into a Carbon page, and the ERP's redirect to the MES.
  it.each(["same-origin", "same-site"])(
    "writes at once for an unmarked link opened from %s",
    (site) => {
      expect(mustConfirmScan(scan("/x/end/op-1", site))).toBe(false);
    }
  );
});

describe("markedToConfirm", () => {
  it("marks a link on another app, keeping its query and adding what it shows", () => {
    expect(
      markedToConfirm("https://mes.example.com/x/start/op-1?type=Labor", {
        kanban: "KB000012"
      })
    ).toBe(
      "https://mes.example.com/x/start/op-1?type=Labor&kanban=KB000012&confirm=1"
    );
  });

  // Middleware sees a data request's `_routes`; in the page's URL a reload
  // would run only those loaders, and the confirm posts to that URL.
  it("leaves a data request's _routes out", () => {
    expect(
      markedToConfirm("/x/end/op-1?_routes=routes%2Fx%2B%2Fend.%24operationId")
    ).toBe("/x/end/op-1?confirm=1");
  });
});
