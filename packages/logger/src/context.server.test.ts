// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { RouterContextProvider } from "react-router";
import { describe, expect, it } from "vitest";
import {
  currentRequest,
  getRouterContext,
  isAbandonedRead,
  oncePerRead,
  oncePerRequest,
  runInRequestContext
} from "./context.server";

const provider = () => new RouterContextProvider();

describe("request context", () => {
  it("exposes the router context inside a scope and nothing outside", () => {
    const p = provider();
    expect(getRouterContext()).toBeUndefined();
    runInRequestContext(p, () => {
      expect(getRouterContext()).toBe(p);
    });
    expect(getRouterContext()).toBeUndefined();
  });
});

describe("currentRequest and isAbandonedRead", () => {
  const load = (controller: AbortController, method = "GET") =>
    new Request("http://erp.test/x", { method, signal: controller.signal });

  it("hands over the request being handled, and nothing outside one", () => {
    const request = load(new AbortController());
    expect(runInRequestContext(provider(), currentRequest, { request })).toBe(
      request
    );
    expect(currentRequest()).toBeUndefined();
  });

  it("is true only for a read whose client has gone", () => {
    const controller = new AbortController();
    const read = load(controller);
    const write = load(controller, "POST");
    const abandoned = (request: Request) =>
      runInRequestContext(provider(), isAbandonedRead, { request });

    expect(abandoned(read)).toBe(false);
    controller.abort();
    expect(abandoned(read)).toBe(true);
    expect(abandoned(write)).toBe(false);
    expect(isAbandonedRead()).toBe(false);
  });
});

describe("oncePerRequest", () => {
  // The safety property: separate requests never observe each other's values.
  // ALS is the point: loaders are independent async branches of one request.
  it("keys distinct values separately", () => {
    runInRequestContext(provider(), () => {
      const keys = ["claims:u1:c1", "claims:u1:c2", "carbon:tokenA"];
      for (const [i, key] of keys.entries()) oncePerRequest(key, () => i);
      expect(keys.map((key) => oncePerRequest(key, () => 99))).toEqual([
        0, 1, 2
      ]);
    });
  });

  // Inngest jobs, edge functions and tests run with no middleware around them.
  it("falls back to computing every time outside a request", () => {
    let calls = 0;
    const compute = () => ++calls;
    expect(oncePerRequest("k", compute)).toBe(1);
    expect(oncePerRequest("k", compute)).toBe(2);
  });
});

describe("oncePerRead", () => {
  it("memoizes on a read-only request", () => {
    let calls = 0;
    const compute = () => ++calls;
    runInRequestContext(provider(), () => {
      oncePerRead("claims:u1:c1", compute);
      oncePerRead("claims:u1:c1", compute);
    });
    expect(calls).toBe(1);
  });

  // Why this helper exists. React Router runs an action and the loader
  // revalidation that follows it in ONE request. Memoizing database state there
  // would hand the revalidating loaders pre-write data — for permission claims
  // that means a gate passing on permissions the action just revoked.
  it("does NOT memoize on a mutating request", () => {
    let claims = "can:delete";
    const seen: string[] = [];
    runInRequestContext(
      provider(),
      () => {
        seen.push(oncePerRead("claims:u1:c1", () => claims)); // action reads
        claims = "revoked"; // action writes + invalidates the redis key
        seen.push(oncePerRead("claims:u1:c1", () => claims)); // loaders revalidate
      },
      { isRead: false }
    );
    expect(seen).toEqual(["can:delete", "revoked"]);
  });

  // The client memo is intentionally NOT read-gated: a Supabase client is
  // interchangeable regardless of what the request does.
});
