// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

// The module reads its configuration once, at import.
vi.hoisted(() => {
  vi.stubEnv("SUPABASE_ANON_KEY", "sb_publishable_anon");
  vi.stubEnv("SUPABASE_INTERNAL_URL", "http://supabase.internal.test");
  vi.stubEnv("SUPABASE_URL", "http://supabase.test");
  vi.stubEnv("SUPABASE_JWT_SECRET", "test-jwt-secret-at-least-32-characters");
});

afterAll(() => vi.unstubAllEnvs());

const waitEnded = vi.fn();
const startSpan = vi.fn((_name: string, _attributes: object) => waitEnded);
vi.mock("@carbon/logger/span", async (original) => ({
  ...(await original<typeof import("@carbon/logger/span")>()),
  startSpan
}));

const {
  getCarbonAPIKeyClient,
  getCarbonClient,
  headersWithin,
  storageReadFetch
} = await import("./client");
const { getCarbonAsUserForRequest, requestFetch } =
  await import("./client.server");
const { requestContextMiddleware } =
  await import("@carbon/logger/context.server");
const { RouterContextProvider } = await import("react-router");

// A loader's client carries its request's signal: once the browser has gone,
// what the loader still wants from the database is not worth fetching.
// A client serving one request is bound to it: a share of PostgREST's
// connections, and on a read, the request's abort signal.
describe("a client bound to a request", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    startSpan.mockClear();
    waitEnded.mockClear();
  });

  // Resolves only when its signal aborts, as a slow query would.
  const hangingFetch = () =>
    vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          const fail = () =>
            reject(
              new DOMException("This operation was aborted", "AbortError")
            );
          if (init?.signal?.aborted) return fail();
          init?.signal?.addEventListener("abort", fail);
        })
    );

  // A Request's signal follows the one it was built with only while the
  // Request is alive (undici holds the link weakly), as the framework keeps it
  // for the whole request. A test that aborts later must hold the Request too.
  const pageLoad = (controller: AbortController, method = "GET") =>
    new Request("http://erp.test/x/part/1", {
      method,
      signal: controller.signal
    });

  it("has at most 8 calls in flight", async () => {
    const fetchMock = hangingFetch();
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    const request = pageLoad(controller);
    const client = getCarbonClient("anon", "user-jwt", requestFetch(request));

    const calls = Array.from({ length: 12 }, () =>
      client.from("item").select("id")
    ).map((query) => query.then((result) => result));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(fetchMock).toHaveBeenCalledTimes(8);
    // The four that queued each opened a wait span, still open.
    expect(startSpan).toHaveBeenCalledTimes(4);
    expect(startSpan).toHaveBeenLastCalledWith("supabase slot wait", {
      "carbon.request.calls_waiting": 4
    });
    expect(waitEnded).not.toHaveBeenCalled();

    controller.abort();
    await Promise.all(calls);
    expect(waitEnded).toHaveBeenCalledTimes(4);
    expect(request.signal.aborted).toBe(true);
  });

  it("shares the limit between every client built during the request", async () => {
    const fetchMock = hangingFetch();
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    await requestContextMiddleware(
      {
        request: pageLoad(controller),
        context: new RouterContextProvider(),
        params: {},
        unstable_pattern: ""
      } as never,
      async () => {
        // A user client and a service-role client, each built without the
        // request in hand, as a service deep in a loader would.
        const user = getCarbonClient("anon", "user-jwt", requestFetch());
        const service = getCarbonClient("service", undefined, requestFetch());
        const calls = Array.from({ length: 6 }, () => [
          user.from("item").select("id"),
          service.from("item").select("id")
        ])
          .flat()
          .map((query) => query.then((result) => result));
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(fetchMock).toHaveBeenCalledTimes(8);
        controller.abort();
        await Promise.all(calls);
        return new Response();
      }
    );
  });

  it("stops a read in flight when the browser leaves, without retrying, and fails later ones at once", async () => {
    const fetchMock = hangingFetch();
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    const request = pageLoad(controller);
    const client = getCarbonClient("anon", "user-jwt", requestFetch(request));

    const pending = client.from("item").select("id");
    setTimeout(() => controller.abort(), 5);
    const first = await pending;
    expect(first.error?.message).toContain("AbortError");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = await client.from("job").select("id");
    expect(second.error?.message).toContain("AbortError");
    expect(request.signal.aborted).toBe(true);
  });

  it("leaves RPCs, table writes, auth and edge function calls alone, and every call of an action", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response("{}", { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    controller.abort();

    const read = getCarbonClient(
      "anon",
      "user-jwt",
      requestFetch(pageLoad(controller))
    );
    const invoked = await read.functions.invoke("create", { body: {} });
    expect(invoked.error).toBeNull();
    const written = await read.from("item").update({ name: "x" }).eq("id", "1");
    expect(written.error).toBeNull();
    const rpc = await read.rpc("get_part_details", { item_id: "x" });
    expect(rpc.error).toBeNull();

    const action = getCarbonClient(
      "anon",
      "user-jwt",
      requestFetch(pageLoad(controller, "POST"))
    );
    const selected = await action.from("item").select("id");
    expect(selected.error).toBeNull();

    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.signal?.aborted ?? false).toBe(false);
    }
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

// Edge functions recognise a service-role caller by the Authorization bearer.
// supabase-js stops sending a new-format key as that bearer on function calls,
// so the client must set it itself for either key format.
describe("Edge Function calls carry the Authorization bearer", () => {
  const sent = () => {
    const [input, init] = vi.mocked(fetch).mock.calls[0]!;
    const headers = new Headers(
      input instanceof Request ? input.headers : init?.headers
    );
    return headers.get("Authorization");
  };

  const stubFetch = () =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 }))
    );

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["a legacy JWT key", "eyJhbGciOiJIUzI1NiJ9.e30.signature"],
    ["a new-format secret key", "sb_secret_abc123"]
  ])("service-role client with %s", async (_, key) => {
    stubFetch();
    await getCarbonClient(key).functions.invoke("create", { body: {} });
    expect(sent()).toBe(`Bearer ${key}`);
  });

  it("a user's token wins over the key", async () => {
    stubFetch();
    await getCarbonClient("sb_secret_abc123", "user-jwt").functions.invoke(
      "create",
      { body: {} }
    );
    expect(sent()).toBe("Bearer user-jwt");
  });

  it("API-key client", async () => {
    stubFetch();
    await getCarbonAPIKeyClient("crbn_key").functions.invoke("create", {
      body: {}
    });
    expect(sent()).toBe("Bearer sb_publishable_anon");
  });
});

describe("a server client on a cluster with an internal address", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["a user or service-role client", () => getCarbonClient("service")],
    ["an API-key client", () => getCarbonAPIKeyClient("crbn_key")]
  ])(
    "%s signs links on the public address and calls the internal one",
    async (_, client) => {
      const fetchMock = vi.fn(
        async (_input: RequestInfo | URL, _init?: RequestInit) =>
          Response.json({ signedURL: "/object/sign/co/a.pdf?token=t" })
      );
      vi.stubGlobal("fetch", fetchMock);

      const { data, error } = await client()
        .storage.from("private")
        .createSignedUrl("co/a.pdf", 60);

      expect(error).toBeNull();
      expect(data?.signedUrl).toBe(
        "http://supabase.test/storage/v1/object/sign/co/a.pdf?token=t"
      );
      expect(String(fetchMock.mock.calls[0]![0])).toBe(
        "http://supabase.internal.test/storage/v1/object/sign/private/co/a.pdf"
      );
    }
  );
});

describe("storage reads are retried, everything else passes through", () => {
  const storage = "http://supabase.internal.test/storage/v1";

  const respond = (...statuses: number[]) => {
    const fetchMock = vi.fn();
    for (const status of statuses) {
      fetchMock.mockResolvedValueOnce(new Response("{}", { status }));
    }
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  const settle = async <T>(promise: Promise<T>) => {
    await vi.runAllTimersAsync();
    return promise;
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("retries a download after a 5xx", async () => {
    vi.useFakeTimers();
    const fetchMock = respond(503, 200);
    const response = await settle(
      storageReadFetch(`${storage}/object/co_1/a.pdf`, { method: "GET" })
    );
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a listing, which is a POST", async () => {
    vi.useFakeTimers();
    const fetchMock = respond(502, 502, 200);
    const response = await settle(
      storageReadFetch(`${storage}/object/list-v2/co_1`, { method: "POST" })
    );
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("gives up after two retries and returns the last answer", async () => {
    vi.useFakeTimers();
    const fetchMock = respond(500, 500, 500);
    const response = await settle(
      storageReadFetch(`${storage}/object/co_1/a.pdf`)
    );
    expect(response.status).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("never replays an upload", async () => {
    const fetchMock = respond(500);
    const response = await storageReadFetch(`${storage}/object/co_1/a.pdf`, {
      method: "POST",
      body: "bytes"
    });
    expect(response.status).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("leaves database reads to supabase-js", async () => {
    const fetchMock = respond(503);
    await storageReadFetch("http://supabase.internal.test/rest/v1/item", {
      method: "GET"
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("a deadline for the response headers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** A server that never answers, and the signal each call came with. */
  const silent = () => {
    const signals: AbortSignal[] = [];
    const fetch: typeof globalThis.fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        if (init?.signal) signals.push(init.signal);
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("This operation was aborted", "AbortError"))
        );
      });
    return { fetch, signals };
  };

  it("gives up with an AbortError when no headers come in time", async () => {
    await expect(
      headersWithin(20, silent().fetch, "http://supabase.test/rest/v1/item")
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("never cuts off a body once the headers have come", async () => {
    let signal: AbortSignal | null | undefined;
    const answering: typeof globalThis.fetch = async (_input, init) => {
      signal = init?.signal;
      return new Response("{}");
    };
    await headersWithin(20, answering, "http://supabase.test/rest/v1/item");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(signal?.aborted).toBe(false);
  });

  // A test skips waits on a fake clock; it must never time a request out.
  it("is not brought closer by a fake clock", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { fetch, signals } = silent();
    void headersWithin(60_000, fetch, "http://supabase.test/rest/v1/item");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(signals.map((signal) => signal.aborted)).toEqual([false]);
  });

  it("bounds a server client's database calls, not its uploads", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response("[]")
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = getCarbonClient("sb_publishable_anon", "user-jwt");
    await client.from("item").select("id");
    await client.storage.from("private").upload("co_1/a.pdf", "bytes");
    const signalOf = (path: string) =>
      fetchMock.mock.calls.find(([input]) => String(input).includes(path))?.[1]
        ?.signal;
    expect(signalOf("/rest/v1/item")).toBeInstanceOf(AbortSignal);
    expect(signalOf("/storage/v1/object/private")).toBeFalsy();
  });
});

// On a console terminal the session token is the terminal account's; the
// pinned operator's writes must reach RLS as the operator.
describe("a client that acts as another user", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("signs in as that user, for five minutes", async () => {
    const authorization: (string | null)[] = [];
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        authorization.push(
          new Request(input, init).headers.get("Authorization")
        );
        return Response.json([]);
      }
    );
    const client = await getCarbonAsUserForRequest(
      "operator",
      new Request("http://mes.test/x/event", { method: "POST" })
    );
    await client.from("productionEvent").select("id");

    const token = authorization[0]?.replace("Bearer ", "") ?? "";
    const claims = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString()
    );
    expect(claims).toMatchObject({
      sub: "operator",
      role: "authenticated",
      aud: "authenticated"
    });
    expect(claims.exp - claims.iat).toBe(300);
  });

  it("is built once per request", async () => {
    await requestContextMiddleware(
      {
        request: new Request("http://mes.test/x/event", { method: "POST" }),
        context: new RouterContextProvider(),
        params: {},
        unstable_pattern: ""
      } as never,
      async () => {
        const request = new Request("http://mes.test/x/event");
        expect(await getCarbonAsUserForRequest("operator", request)).toBe(
          await getCarbonAsUserForRequest("operator", request)
        );
        return new Response();
      }
    );
  });
});

// auth-js's default auto-refresh starts an interval outside a browser and
// never clears it, so a client built per request would never be collected.
describe("a server client starts no timer", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["an API key", () => getCarbonAPIKeyClient("crbn_key")],
    ["a user", () => getCarbonClient("sb_publishable_anon", "user-jwt")]
  ])("for %s", async (_caller, build) => {
    const setInterval = vi.spyOn(globalThis, "setInterval");
    const client = build();
    // Settles once auth-js has finished initializing.
    await client.auth.getSession();
    expect(setInterval).not.toHaveBeenCalled();
  });
});

describe("custom fields on form writes", () => {
  afterEach(() => vi.unstubAllGlobals());

  function save(method: string, fields: object, path = "/x/part/1.data") {
    const request = new Request("http://erp.test" + path, {
      method: "POST",
      body: new FormData()
    });
    return requestFetch(request)!("http://db.test/rest/v1/part?id=eq.1", {
      method,
      headers: {
        Authorization: "Bearer user",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ name: "Part", customFields: fields })
    });
  }

  it("omits an empty patch without checking the schema", async () => {
    const send = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", send);
    await save("PATCH", {});
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0]![1].body)).toEqual({ name: "Part" });
  });

  it.each([404, 200])(
    "refuses a partial write without an installed trigger (check returned %i)",
    async (status) => {
      const send = vi.fn().mockResolvedValue(Response.json(false, { status }));
      vi.stubGlobal("fetch", send);
      expect((await save("PATCH", { color: "blue" })).ok).toBe(false);
      expect(send).toHaveBeenCalledTimes(1);
      expect(String(send.mock.calls[0]![0])).toBe(
        "http://db.test/rest/v1/rpc/supports_custom_field_merge"
      );
    }
  );

  it("checks the same database before requesting a merge", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json(true))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", send);
    expect((await save("PATCH", { color: "" })).ok).toBe(true);
    expect(JSON.parse(send.mock.calls[0]![1].body)).toEqual({
      p_table: "part"
    });
    const patch = send.mock.calls[1]![1];
    expect(patch.headers.get("x-carbon-custom-fields")).toBe("merge");
    expect(patch.headers.get("authorization")).toBe("Bearer user");
    expect(JSON.parse(patch.body).customFields).toEqual({ color: "" });
  });

  it.each([
    ["POST", "/x/part/new"],
    ["PATCH", "/api/v1/part"],
    ["PATCH", "/x/settings/custom-fields.data"]
  ])("leaves %s from %s unchanged", async (method, path) => {
    const send = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", send);
    await save(method!, {}, path);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0]![1].body).customFields).toEqual({});
  });
});
