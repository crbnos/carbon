// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { verifyInternalCall } from "@carbon/api/internal-call";
import { isServiceError } from "@carbon/database/refusal";
import { afterEach, describe, expect, it, vi } from "vitest";

const { callerAuthorization, erpPostingAs, erpPostingRequest, erpPostingUrl } =
  await import("./erp");

// SESSION_SECRET and SUPABASE_SERVICE_ROLE_KEY as vitest.config.ts sets them.
const SECRET = "test";
const companyId = "c1";
const userId = "u1";
const input = { type: "jobRequirements" as const, id: "job1" };
// The vitest config's SUPABASE_SERVICE_ROLE_KEY: the system.
const system = { key: SECRET };

/** The ERP, at the network boundary: records what it was sent. */
function erp(answer: Response) {
  const sent: Request[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      sent.push(new Request(url, init));
      return answer;
    })
  );
  return sent;
}

afterEach(() => vi.unstubAllGlobals());

describe("erpPosting", () => {
  it("signs a system call the ERP can verify", async () => {
    const sent = erp(Response.json({ data: { success: true }, error: null }));
    const result = await erpPostingAs(
      "recalculate",
      { companyId, userId },
      input,
      system
    );
    expect(result).toEqual({ data: { success: true }, error: null });

    const request = sent[0]!;
    expect(new URL(request.url).pathname).toBe(
      "/api/internal/postings/recalculate"
    );
    const call = verifyInternalCall(
      SECRET,
      "recalculate",
      request.headers,
      await request.text()
    );
    expect(call).toMatchObject({ companyId, userId, mode: "system" });
  });

  it("runs as the system for the service role", () => {
    expect(callerAuthorization({ key: SECRET }, SECRET)).toBe("");
    expect(callerAuthorization(undefined, SECRET)).toBe("");
  });

  it("refuses an API key's client and sends nothing", async () => {
    const sent = erp(Response.json({ data: { success: true }, error: null }));
    const apiKey = {
      key: "anon-key",
      authorization: "Bearer anon-key",
      apiKey: true
    };
    const { data, error } = await erpPostingAs(
      "recalculate",
      { companyId, userId },
      input,
      apiKey
    );
    expect(data).toBeNull();
    expect(error).toMatchObject({ category: "forbidden", status: 403 });
    expect(sent).toHaveLength(0);
  });

  it("forwards a user's token and signs it in caller mode", async () => {
    const authorization = callerAuthorization(
      { key: "anon-key", authorization: "Bearer user-token" },
      SECRET
    );
    const { url, init } = await erpPostingRequest(
      "recalculate",
      { companyId, userId },
      input,
      authorization
    );
    const request = new Request(url, init);
    expect(request.headers.get("authorization")).toBe("Bearer user-token");
    expect(
      verifyInternalCall(
        SECRET,
        "recalculate",
        request.headers,
        await request.text()
      )
    ).toMatchObject({ mode: "caller" });
  });

  it("returns the ERP's refusal as a refusal of its category, with the fields its body carries", async () => {
    erp(
      Response.json(
        {
          data: null,
          error: {
            status: 400,
            message: "This job already has all its steel",
            code: "OverIssue",
            category: "validation",
            body: { overIssue: true }
          }
        },
        { status: 400 }
      )
    );
    const { data, error } = await erpPostingAs(
      "recalculate",
      { companyId, userId },
      input,
      system
    );
    expect(data).toBeNull();
    expect(isServiceError(error)).toBe(true);
    expect(error).toMatchObject({
      category: "validation",
      status: 400,
      message: "This job already has all its steel",
      overIssue: true
    });
  });

  it("reads the category from the status when an older ERP sends none", async () => {
    erp(
      Response.json(
        {
          data: null,
          error: {
            status: 409,
            message: "This batch has already been completed",
            body: { alreadyCompleted: true }
          }
        },
        { status: 409 }
      )
    );
    const { error } = await erpPostingAs(
      "recalculate",
      { companyId, userId },
      input,
      system
    );
    expect(error).toMatchObject({
      category: "conflict",
      status: 409,
      alreadyCompleted: true
    });
  });

  // erpPosting answers this as a configuration error and sends nothing.
  it("refuses a client with no signed-in user", () => {
    expect(() => callerAuthorization({ key: "anon-key" }, SECRET)).toThrow(
      /no signed-in user/
    );
  });

  it("posts to ERP_URL, else only to a known ERP", () => {
    expect(erpPostingUrl("https://erp.example.com", "other")).toBe(
      "https://erp.example.com"
    );
    expect(erpPostingUrl(undefined, "local")).toBe("http://localhost:3000");
    expect(erpPostingUrl(undefined, "cloud")).toBe("https://app.carbon.ms");
    expect(() => erpPostingUrl(undefined, "other")).toThrow(/ERP_URL/);
  });

  it("answers unavailable when the ERP is unreachable or not the ERP", async () => {
    const unavailable = {
      category: "unavailable",
      status: 503,
      message: "Could not reach the ERP"
    };
    erp(new Response("<html>Bad gateway</html>", { status: 502 }));
    expect(
      (await erpPostingAs("recalculate", { companyId, userId }, input, system))
        .error
    ).toMatchObject(unavailable);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      })
    );
    expect(
      (await erpPostingAs("recalculate", { companyId, userId }, input, system))
        .error
    ).toMatchObject(unavailable);
  });
});
