// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  keepRoutesParamOutOfPageUrl,
  redirect,
  redirectBeforeLoaders,
  redirectExternal,
  safePath
} from "./redirect";

const location = (response: Response) => response.headers.get("Location");

afterEach(() => vi.restoreAllMocks());

const OFF_ORIGIN: [string, FormDataEntryValue | null][] = [
  ["an absolute URL", "https://evil.com"],
  ["a protocol-relative URL", "//evil.com"],
  ["a backslash host", "/\\evil.com"],
  ["a tab before the second slash", "/\t/evil.com"],
  ["a newline before the second slash", "/\n/evil.com"],
  ["a tab before a backslash", "/\t\\evil.com"],
  ["a relative path", "x/sales"],
  ["a javascript URL", "javascript:alert(1)"],
  ["an empty value", ""],
  ["no value", null]
];

describe("redirect", () => {
  it.each(OFF_ORIGIN)("sends %s to the home page", (_label, to) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(location(redirect(to))).toBe("/");
  });

  it.each([
    ["alone", "/x/a?_routes=root%2Croutes%2Fx", "/x/a"],
    ["among others", "/x/a?tab=b&_routes=root&c=d#e", "/x/a?tab=b&c=d#e"],
    ["repeated, and encoded", "/x/a?_routes=r&b=c&%5Froutes=s", "/x/a?b=c"],
    ["split by a tab", "/x/a?_rou\ttes=r", "/x/a"],
    [
      "leaving the rest as written",
      "/x/a?index&filter=a:b%20c&q=%E0%A4&_routes=r",
      "/x/a?index&filter=a:b%20c&q=%E0%A4"
    ],
    [
      "on a path that parses to //host",
      "/.//evil.com?_routes=x",
      "/.//evil.com"
    ]
  ])("drops React Router's _routes param: %s", (_label, to, expected) => {
    expect(location(redirect(to))).toBe(expected);
  });

  it("leaves a query without _routes as it was written", () => {
    const to = "/x/a?filter=a:b&index&redirectTo=%2Fx%3F_routes%3Droot";
    expect(location(redirect(to))).toBe(to);
  });
});

// Which throws the middleware keeps. A redirect, a POST, and a refusal under a
// real router (React Router's own `data()`) are tested where routes use it:
// `apps/erp/app/utils/redirect-before-loaders.test.ts`.
describe("redirectBeforeLoaders", () => {
  const LOADERS_RAN = "loaders ran";
  /** What the middleware ends in: its answer, what it threw, or LOADERS_RAN. */
  const run = (loader: () => unknown) =>
    redirectBeforeLoaders(loader)(
      { request: new Request("https://mes/x") },
      async () => LOADERS_RAN
    ).catch((thrown: unknown) => thrown);
  const throwing = (value: unknown) => () => {
    throw value;
  };
  // A stand-in for what `data(body, { status })` throws: this package does
  // not depend on React Router. That ERP test throws the real one.
  const dataWithStatus = (status: number) => ({
    type: "DataWithResponseInit",
    data: { message: "Pin in to continue." },
    init: { status }
  });

  // Thrown from middleware no loader runs, so the parents' error boundaries
  // have no data: the MES shell could not show its PIN pad.
  it.each([
    ["a 403 Response", throwing(new Response("Forbidden", { status: 403 }))],
    ["a 401 Response", throwing(new Response(null, { status: 401 }))],
    ["a 403 from data()", throwing(dataWithStatus(403))]
  ])("leaves %s to the loaders", async (_label, loader) => {
    expect(await run(loader)).toBe(LOADERS_RAN);
  });

  // A loader that writes on GET may fail after its write: the loader phase
  // would run it, and write, again.
  it.each([
    ["an error", new Error("post failed")],
    ["a 500 Response", new Response(null, { status: 500 })],
    ["a 500 from data()", dataWithStatus(500)]
  ])("throws %s from middleware", async (_label, thrown) => {
    expect(await run(throwing(thrown))).toBe(thrown);
  });

  it("runs the loaders when the loader returns no redirect", async () => {
    expect(await run(() => null)).toBe(LOADERS_RAN);
  });
});

describe("redirectExternal", () => {
  it("goes to an http(s) URL", () => {
    expect(location(redirectExternal("https://connect.stripe.com/x"))).toBe(
      "https://connect.stripe.com/x"
    );
  });

  it.each([
    ["a javascript URL", "javascript:alert(1)"],
    ["a data URL", "data:text/html,x"],
    ["a bare path", "/x"]
  ])("sends %s to the home page", (_label, url) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(location(redirectExternal(url))).toBe("/");
  });
});

describe("safePath", () => {
  it("keeps a path on this origin", () => {
    expect(safePath("/x/parts", "/x")).toBe("/x/parts");
  });

  it.each(OFF_ORIGIN)("falls back for %s", (_label, to) => {
    expect(safePath(to, "/x")).toBe("/x");
  });
});

describe("keepRoutesParamOutOfPageUrl", () => {
  const at = (path: string) => {
    const { origin, pathname, search, hash } = new URL(path, "https://erp");
    return { origin, pathname, search, hash };
  };
  const page = (path: string) => {
    const replaceState = vi.fn();
    const addEventListener = vi.fn();
    const state = { key: "k", idx: 2 };
    const fake = {
      location: at(path),
      history: { state, replaceState },
      addEventListener
    };
    vi.stubGlobal("window", fake);
    keepRoutesParamOutOfPageUrl();
    return { fake, state, replaceState, addEventListener };
  };

  afterEach(() => vi.unstubAllGlobals());

  it("cleans an entry that Back returns to", () => {
    const { fake, state, replaceState, addEventListener } = page("/x/a");
    expect(replaceState).not.toHaveBeenCalled();
    fake.location = at("/x/b?_routes=root");
    const [event, listener] = addEventListener.mock.calls[0]!;
    expect(event).toBe("popstate");
    listener();
    expect(replaceState.mock.calls).toEqual([[state, "", "https://erp/x/b"]]);
  });
});
