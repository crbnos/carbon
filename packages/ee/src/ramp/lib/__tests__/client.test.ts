// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RampApiError,
  RampAttachmentRefusedError,
  RampClient,
  type RampCredentials,
  RampRateLimitError
} from "../index";

const credentials: RampCredentials = {
  type: "client_credentials",
  clientId: "ramp-client",
  clientSecret: "ramp-secret"
};

/** Minimal Response stand-in exercising only the fields RampClient reads. */
function mockResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {}
) {
  const status = init.status ?? 200;
  const headers = init.headers ?? {};
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "MockStatus",
    headers: {
      get: (key: string) => headers[key] ?? headers[key.toLowerCase()] ?? null
    },
    text: async () => text,
    json: async () => JSON.parse(text)
  } as unknown as Response;
}

function isTokenRequest(url: unknown): boolean {
  return String(url).includes("/developer/v1/token");
}

async function drain<T>(gen: AsyncGenerator<T[]>): Promise<T[]> {
  const rows: T[] = [];
  for await (const page of gen) rows.push(...page);
  return rows;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("RampClient token cache", () => {
  it("re-mints the token when it has expired", async () => {
    let tokenCalls = 0;
    const fetchMock = vi.fn(async (url: unknown) => {
      if (isTokenRequest(url)) {
        tokenCalls++;
        // 30s < the 60s refresh margin → cache is treated as expired.
        return mockResponse({
          access_token: `tok-${tokenCalls}`,
          expires_in: 30
        });
      }
      return mockResponse({ data: [], page: { next: null } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = new RampClient(credentials);
    await drain(client.listTransactions());
    await drain(client.listTransactions());

    expect(tokenCalls).toBe(2);
  });

  it("reuses a still-valid cached token", async () => {
    let tokenCalls = 0;
    const fetchMock = vi.fn(async (url: unknown) => {
      if (isTokenRequest(url)) {
        tokenCalls++;
        return mockResponse({ access_token: "tok", expires_in: 3600 });
      }
      return mockResponse({ data: [], page: { next: null } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = new RampClient(credentials);
    await drain(client.listTransactions());
    await drain(client.listTransactions());

    expect(tokenCalls).toBe(1);
  });
});

describe("RampClient bill attachments", () => {
  /** Ramp with the given bills and drafts; returns every API request made. */
  function stubRamp(bills: unknown[], drafts: unknown[]) {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init: RequestInit) => {
        if (isTokenRequest(url)) {
          return mockResponse({ access_token: "tok", expires_in: 3600 });
        }
        requests.push({ url: String(url), init });
        if (init.method === "POST") return mockResponse({ id: "file-1" });
        return mockResponse({
          data: String(url).includes("/bills/drafts") ? drafts : bills
        });
      })
    );
    return requests;
  }

  it("attaches to the submitted bill, not the draft it came from", async () => {
    stubRamp(
      [{ id: "bill-1", attachments: [{ attachment_type: "INVOICE" }] }],
      [{ id: "draft-1" }]
    );
    expect(
      await new RampClient(credentials).findBillForAttachment("preq_1")
    ).toEqual({ id: "bill-1", isDraft: false, files: 1, hasInvoice: true });
  });

  it("does not count a supporting file as the bill's invoice", async () => {
    stubRamp(
      [{ id: "bill-1", attachments: [{ attachment_type: "FILE" }] }],
      []
    );
    expect(
      await new RampClient(credentials).findBillForAttachment("preq_1")
    ).toEqual({ id: "bill-1", isDraft: false, files: 1, hasInvoice: false });
  });

  it("counts a draft's files, whose types Ramp does not say", async () => {
    stubRamp([], [{ id: "draft-1", invoice_urls: ["url", "url"] }]);
    expect(
      await new RampClient(credentials).findBillForAttachment("preq_1")
    ).toEqual({ id: "draft-1", isDraft: true, files: 2 });
  });

  it("finds no bill when Ramp holds neither", async () => {
    stubRamp([], []);
    expect(
      await new RampClient(credentials).findBillForAttachment("preq_1")
    ).toBeNull();
  });

  it("tells a refused file from an unavailable Ramp", async () => {
    const upload = (status: number) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: unknown) =>
          isTokenRequest(url)
            ? mockResponse({ access_token: "tok", expires_in: 3600 })
            : Response.json({}, { status })
        )
      );
      return new RampClient(credentials).uploadBillAttachment(
        { id: "draft-1", isDraft: true },
        {
          file: new Blob(["%PDF"]),
          name: "invoice.pdf",
          type: "FILE"
        }
      );
    };
    await expect(upload(413)).rejects.toBeInstanceOf(
      RampAttachmentRefusedError
    );
    await expect(upload(503)).rejects.toBeInstanceOf(RampApiError);
  });

  // A JSON content type, or a multipart one with no boundary, is a 400.
  it("sends the file as a form whose content type is left to fetch", async () => {
    const requests = stubRamp([], []);
    await new RampClient(credentials).uploadBillAttachment(
      { id: "draft-1", isDraft: true },
      {
        file: new Blob(["%PDF"], { type: "application/pdf" }),
        name: "invoice.pdf",
        type: "INVOICE"
      }
    );
    const { url, init } = requests[0]!;
    const form = init.body as FormData;
    expect(new URL(url).pathname).toBe(
      "/developer/v1/bills/drafts/draft-1/attachments"
    );
    expect(Object.keys(init.headers as object)).not.toContain("Content-Type");
    expect(form.get("attachment_type")).toBe("INVOICE");
    expect((form.get("file") as File).name).toBe("invoice.pdf");
  });

  // An upload still running when its job step is repeated leaves a second copy.
  it("gives an upload a time limit, and the bill lookup none", async () => {
    const requests = stubRamp([], [{ id: "draft-1" }]);
    const client = new RampClient(credentials);
    await client.findBillForAttachment("preq_1");
    await client.uploadBillAttachment(
      { id: "draft-1", isDraft: true },
      { file: new Blob(["%PDF"]), name: "invoice.pdf", type: "INVOICE" }
    );
    expect(
      requests.map(({ init }) => [
        init.method,
        init.signal instanceof AbortSignal
      ])
    ).toEqual([
      ["GET", false],
      ["GET", false],
      ["POST", true]
    ]);
  });
});

describe("findPurchaseOrderRequestId", () => {
  /** Ramp with one order, and its requests in pages. */
  function stubRequests(pages: unknown[]) {
    const searches: URLSearchParams[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        if (isTokenRequest(input)) {
          return mockResponse({ access_token: "tok", expires_in: 3600 });
        }
        const url = new URL(String(input));
        if (url.pathname.includes("/purchase-orders/")) {
          return mockResponse({ id: "order-x" });
        }
        searches.push(url.searchParams);
        return mockResponse(pages[searches.length - 1]);
      })
    );
    return searches;
  }
  const others = Array.from({ length: 100 }, (_, i) => ({
    id: `request-${i}`,
    purchase_order: { id: `other-${i}` }
  }));
  const wanted = { id: "request-x", purchase_order: { id: "order-x" } };

  // Ramp's creation-time filter leaves out requests made through the API,
  // which is how Carbon's orders reach Ramp.
  it("searches every order request, without a creation window, past the first page", async () => {
    const searches = stubRequests([others, [wanted]]);
    expect(
      await new RampClient(credentials).findPurchaseOrderRequestId("order-x")
    ).toBe("request-x");
    expect(
      searches.map((search) => Object.fromEntries(search.entries()))
    ).toEqual([
      { unified_spend_request_types: "PURCHASE_ORDER", page_size: "100" },
      {
        unified_spend_request_types: "PURCHASE_ORDER",
        page_size: "100",
        start: "request-99"
      }
    ]);
  });

  it("reads the list bare or under data", async () => {
    stubRequests([{ data: [wanted] }]);
    expect(
      await new RampClient(credentials).findPurchaseOrderRequestId("order-x")
    ).toBe("request-x");
  });
});

describe("listRequestAttachments", () => {
  const list = (body: unknown) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) =>
        mockResponse(
          isTokenRequest(input)
            ? { access_token: "tok", expires_in: 3600 }
            : body
        )
      )
    );
    return new RampClient(credentials).listRequestAttachments("request-x");
  };
  const file = { id: "file-1", filename: "quote.pdf" };

  it.each([[[file]], [{ data: [file] }]])("reads %j", async (body) => {
    expect(await list(body)).toEqual([file]);
  });

  // Read as empty, it would let a repeated upload leave a second copy.
  it("refuses an answer with no list", async () => {
    await expect(list({ attachments: [file] })).rejects.toThrow(
      "Ramp did not return a list"
    );
  });
});

describe("RampClient OAuth (authorization code + refresh)", () => {
  const oauthApp = {
    clientId: "carbon-app",
    clientSecret: "carbon-app-secret"
  };

  it("exchanges an authorization code with the app's Basic auth", async () => {
    let tokenInit: RequestInit | undefined;
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (isTokenRequest(url)) {
        tokenInit = init;
        return mockResponse({
          access_token: "acc-1",
          refresh_token: "ref-1",
          expires_in: 3600
        });
      }
      return mockResponse({});
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = new RampClient(
      { type: "oauth2", accessToken: "" },
      { oauthApp }
    );
    const tokens = await client.exchangeAuthorizationCode(
      "the-code",
      "https://erp.example.test/api/integrations/ramp/oauth"
    );

    expect(tokens.accessToken).toBe("acc-1");
    expect(tokens.refreshToken).toBe("ref-1");
    expect(tokens.expiresAt).toBeTypeOf("string");
    // Basic auth uses the OAuth APP credentials, not the (empty) oauth2 creds.
    const expectedBasic = Buffer.from(
      `${oauthApp.clientId}:${oauthApp.clientSecret}`
    ).toString("base64");
    expect((tokenInit?.headers as Record<string, string>).Authorization).toBe(
      `Basic ${expectedBasic}`
    );
    expect(String(tokenInit?.body)).toContain("grant_type=authorization_code");
    expect(String(tokenInit?.body)).toContain("code=the-code");
  });

  it("refreshes an expired oauth2 token and persists the new access token", async () => {
    const refreshed: Array<{ accessToken: string; expiresAt: string }> = [];
    let tokenBody = "";
    let apiAuth: string | undefined;
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (isTokenRequest(url)) {
        tokenBody = String(init?.body);
        return mockResponse({ access_token: "fresh-access", expires_in: 3600 });
      }
      apiAuth = (init?.headers as Record<string, string>).Authorization;
      return mockResponse({ data: [], page: { next: null } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = new RampClient(
      {
        type: "oauth2",
        accessToken: "stale-access",
        refreshToken: "the-refresh",
        expiresAt: new Date(Date.now() - 1000).toISOString()
      },
      {
        oauthApp,
        onTokensRefreshed: async (tokens) => {
          refreshed.push(tokens);
        }
      }
    );

    await drain(client.listTransactions());

    // A refresh_token grant ran, the persist callback fired, and the API call
    // used the freshly-minted access token.
    expect(tokenBody).toContain("grant_type=refresh_token");
    expect(tokenBody).toContain("refresh_token=the-refresh");
    expect(refreshed).toEqual([
      { accessToken: "fresh-access", expiresAt: expect.any(String) }
    ]);
    expect(apiAuth).toBe("Bearer fresh-access");
  });

  it("uses a still-valid oauth2 token without refreshing", async () => {
    let tokenCalls = 0;
    const fetchMock = vi.fn(async (url: unknown) => {
      if (isTokenRequest(url)) {
        tokenCalls++;
        return mockResponse({ access_token: "should-not-be-used" });
      }
      return mockResponse({ data: [], page: { next: null } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = new RampClient(
      {
        type: "oauth2",
        accessToken: "valid-access",
        refreshToken: "the-refresh",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString()
      },
      { oauthApp }
    );
    await drain(client.listTransactions());

    expect(tokenCalls).toBe(0);
  });

  it("throws when an oauth2 token is expired and there is no refresh token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => mockResponse({ data: [], page: { next: null } }))
    );
    const client = new RampClient({
      type: "oauth2",
      accessToken: "stale",
      expiresAt: new Date(Date.now() - 1000).toISOString()
    });

    await expect(drain(client.listTransactions())).rejects.toThrow(
      /reconnect/i
    );
  });
});

describe("RampClient rate limiting", () => {
  it("throws RampRateLimitError carrying Retry-After on a 429", async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      if (isTokenRequest(url)) {
        return mockResponse({ access_token: "tok", expires_in: 3600 });
      }
      return mockResponse(
        { error_v2: { message: "slow down" } },
        { status: 429, headers: { "Retry-After": "17" } }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = new RampClient(credentials);
    let caught: unknown;
    try {
      await drain(client.listTransactions());
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(RampRateLimitError);
    expect((caught as RampRateLimitError).retryAfterSeconds).toBe(17);
  });
});

describe("RampClient pagination", () => {
  it("follows page.next twice then stops", async () => {
    const nextUrl =
      "https://api.ramp.com/developer/v1/transactions?start=cursor&page_size=100";
    let dataCalls = 0;
    const fetchMock = vi.fn(async (url: unknown) => {
      if (isTokenRequest(url)) {
        return mockResponse({ access_token: "tok", expires_in: 3600 });
      }
      dataCalls++;
      const next = dataCalls < 3 ? nextUrl : null;
      return mockResponse({
        data: [{ id: `tx-${dataCalls}` }],
        page: { next }
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = new RampClient(credentials);
    const pages: Array<Array<{ id: string }>> = [];
    for await (const page of client.listTransactions()) {
      pages.push(page);
    }

    expect(pages).toHaveLength(3);
    expect(dataCalls).toBe(3);
    expect(pages.flat().map((tx) => tx.id)).toEqual(["tx-1", "tx-2", "tx-3"]);
  });
});

describe("findPurchaseOrderByExternalId", () => {
  /**
   * `external_id` is the only way to recognise a purchase order Carbon created:
   * Ramp normalizes `purchase_order_number` (it stores `"PO000002"` as `"2"` and
   * appends a dedup suffix to others — both verified live 2026-09-26), so the
   * number can never be matched on.
   *
   * Without this lookup a purchase order Carbon had pushed but lost the mapping
   * for was PERMANENTLY unsyncable: the create is refused with
   * `400 DEVELOPER_7063 "Purchase order number already exists"`, the mapping is
   * still missing, and every later attempt repeats it forever.
   */
  function stubPurchaseOrders(rows: unknown[]) {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: unknown) => {
      if (isTokenRequest(url)) {
        return mockResponse({ access_token: "tok", expires_in: 3600 });
      }
      calls.push(String(url));
      return mockResponse({ data: rows, page: { next: null } });
    });
    vi.stubGlobal("fetch", fetchMock);
    return calls;
  }

  it("finds the purchase order carrying the external id", async () => {
    stubPurchaseOrders([{ id: "ramp-po-1", external_id: "po_abc" }]);

    const client = new RampClient(credentials);

    expect(await client.findPurchaseOrderByExternalId("po_abc")).toEqual({
      id: "ramp-po-1"
    });
  });

  it("sends the external id as a query filter, url-encoded", async () => {
    const calls = stubPurchaseOrders([]);
    const client = new RampClient(credentials);

    await client.findPurchaseOrderByExternalId("po_a b/c");

    expect(calls[0]).toContain("/developer/v1/purchase-orders?external_id=");
    expect(calls[0]).toContain(encodeURIComponent("po_a b/c"));
  });

  it("refuses a row whose external id does not actually match", async () => {
    // The endpoint IGNORES an unsupported query parameter and returns the full
    // first page rather than erroring, so a future API change that dropped the
    // filter would hand back an unrelated purchase order. Adopting it would
    // point Carbon's mapping at someone else's document, so the value is
    // re-checked rather than trusted.
    stubPurchaseOrders([
      { id: "ramp-po-other", external_id: "po_someone_else" },
      { id: "ramp-po-nulled", external_id: null }
    ]);

    const client = new RampClient(credentials);

    expect(await client.findPurchaseOrderByExternalId("po_abc")).toBeNull();
  });

  it("returns null when nothing matches", async () => {
    stubPurchaseOrders([]);
    const client = new RampClient(credentials);
    expect(await client.findPurchaseOrderByExternalId("po_abc")).toBeNull();
  });
});

// A listing skips a row that fails its schema. The provider-mode bill sync
// reads the vendor itself, so a bill in another form still syncs there; an
// order bill push-only cannot read is left alone rather than posted again.
describe("RampClient bill listings", () => {
  function stubBills(rows: unknown[]) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) =>
        isTokenRequest(url)
          ? mockResponse({ access_token: "tok", expires_in: 3600 })
          : mockResponse({ data: rows, page: { next: null } })
      )
    );
  }
  const bills = [
    { id: "bill-1", vendor: { id: "vendor-1", name: "Acme Supplies" } },
    { id: "bill-2", vendor: "Acme Supplies", vendor_name: "Acme Supplies" }
  ];

  it("keeps a bill whose vendor is not an object for the provider-mode sync", async () => {
    stubBills(bills);
    const client = new RampClient(credentials);

    const listed = await drain(client.listProviderBills());

    expect(listed.map((bill) => bill.id)).toEqual(["bill-1", "bill-2"]);
  });

  it("leaves that bill out of the push-only listing", async () => {
    stubBills(bills);
    const client = new RampClient(credentials);

    const listed = await drain(client.listBills());

    expect(listed.map((bill) => bill.id)).toEqual(["bill-1"]);
  });
});
