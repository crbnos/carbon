// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { prefetchCacheMiddleware } from "./prefetch";

const run = (
  headers: Record<string, string>,
  response: Response,
  method = "GET"
) =>
  prefetchCacheMiddleware(
    {
      request: new Request("https://app.test/x/parts.data", { method, headers })
    },
    async () => response
  );

describe("prefetchCacheMiddleware", () => {
  it("caches a prefetch for a few seconds, privately", async () => {
    const res = await run({ "Sec-Purpose": "prefetch" }, new Response("ok"));
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=5");
  });

  it("keeps a prefetch only until the next save", async () => {
    const prefetched = await run(
      { "Sec-Purpose": "prefetch" },
      new Response("ok")
    );
    const first = await run({}, new Response("ok"), "POST");
    const second = await run({}, new Response("ok"), "POST");

    expect(prefetched.headers.get("Vary")).toBe("Cookie");
    expect(first.headers.get("Set-Cookie")).toMatch(/^carbon-last-save=/);
    expect(second.headers.get("Set-Cookie")).not.toBe(
      first.headers.get("Set-Cookie")
    );
  });

  it("does not cache a redirect or an error", async () => {
    const redirect = await run(
      { "Sec-Purpose": "prefetch" },
      new Response(null, { status: 302, headers: { Location: "/x" } })
    );
    const failed = await run(
      { "Sec-Purpose": "prefetch" },
      new Response("no", { status: 500 })
    );
    expect(redirect.headers.get("Cache-Control")).toBeNull();
    expect(failed.headers.get("Cache-Control")).toBeNull();
  });
});
