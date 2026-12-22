// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { signInternalCall } from "@carbon/api/internal-call";
import {
  type PostingHandles,
  type Postings,
  registerPostings
} from "@carbon/api/postings.server";
import { defineServiceError, InternalError } from "@carbon/errors";
import { describe, expect, it } from "vitest";
import { action } from "./internal.postings.$name";

// SESSION_SECRET as vitest.config.ts sets it. With no Redis here the endpoint
// accepts a signed call without its replay check, which
// tests/integration/platform/internal-postings-replay.test.ts covers.
const SECRET = "test";

// The one posting the calls below may reach, registered through the app's seam.
const received: { handles: PostingHandles; input: unknown }[] = [];
let answer: Awaited<ReturnType<Postings["issue"]>> | null = null;
registerPostings({
  issue: async (handles, input) => {
    received.push({ handles, input });
    return answer ?? { data: { success: true }, error: null };
  }
} as Postings);

const jwt = `h.${Buffer.from(JSON.stringify({ sub: "u1" })).toString("base64url")}.s`;

function call(
  name: string,
  input: unknown,
  {
    authorization = "",
    headers
  }: { authorization?: string; headers?: Record<string, string> } = {}
) {
  const body = JSON.stringify(input);
  const signed =
    headers ??
    signInternalCall(
      SECRET,
      {
        name,
        companyId: "c1",
        userId: "u1",
        mode: authorization ? "caller" : "system"
      },
      body,
      authorization
    );
  return {
    headers: signed,
    run: () =>
      action({
        request: new Request(`http://erp.test/api/internal/postings/${name}`, {
          method: "POST",
          headers: signed,
          body
        }),
        params: { name },
        context: {}
      } as never)
  };
}

const issue = { type: "jobOperation", id: "op1", quantity: 2 };

describe("the internal postings endpoint", () => {
  it("runs a signed call as the system for the signed company and user", async () => {
    received.length = 0;
    const response = await call("issue", issue).run();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: { success: true },
      error: null
    });
    expect(received).toHaveLength(1);
    expect(received[0]!.handles).toMatchObject({
      companyId: "c1",
      userId: "u1"
    });
    expect(received[0]!.handles.client).toBeUndefined();
    expect(received[0]!.input).toEqual(issue);
  });

  it("hands a caller-mode posting the user's client", async () => {
    received.length = 0;
    const response = await call("issue", issue, {
      authorization: `Bearer ${jwt}`
    }).run();
    expect(response.status).toBe(200);
    // The client the caller signed in with: it sends the caller's own token.
    expect(received[0]!.handles.client).toMatchObject({
      headers: { Authorization: `Bearer ${jwt}` }
    });
  });

  it("sends a refusal's status, message, code, category and own fields", async () => {
    class OverIssue extends defineServiceError("OverIssue", "validation")<{
      overIssue: true;
    }> {}
    answer = {
      data: null,
      error: new OverIssue({
        message: "This job already has all its steel",
        overIssue: true
      })
    };
    const response = await call("issue", issue).run();
    answer = null;
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      data: null,
      error: {
        status: 400,
        message: "This job already has all its steel",
        code: "OverIssue",
        category: "validation",
        body: { overIssue: true }
      }
    });
  });

  it("sends an internal failure without its message", async () => {
    answer = {
      data: null,
      error: new InternalError({ message: "Failed to create supplier part" })
    };
    const response = await call("issue", issue).run();
    answer = null;
    expect(response.status).toBe(500);
    expect((await response.json()).error).toEqual({
      status: 500,
      message: "",
      code: "Internal",
      category: "internal",
      body: {}
    });
  });

  it("refuses an unsigned call", async () => {
    const response = await call("issue", issue, { headers: {} }).run();
    expect(response.status).toBe(401);
  });

  it("refuses a body too large before reading it", async () => {
    received.length = 0;
    const { headers } = call("issue", issue);
    const response = await action({
      request: new Request("http://erp.test/api/internal/postings/issue", {
        method: "POST",
        headers: { ...headers, "content-length": String(2 * 1024 * 1024) },
        body: "{}"
      }),
      params: { name: "issue" },
      context: {}
    } as never);
    expect(response.status).toBe(413);
    expect(received).toHaveLength(0);
  });

  it("refuses a posting or type MES does not send", async () => {
    received.length = 0;
    expect((await call("post-receipt", { receiptId: "r1" }).run()).status).toBe(
      404
    );
    expect(
      (
        await call("issue", {
          type: "jobCompleteMakeToOrder",
          jobId: "j1",
          quantityComplete: 1
        }).run()
      ).status
    ).toBe(404);
    expect(received).toHaveLength(0);
  });

  it("refuses an input its posting's schema does not take", async () => {
    received.length = 0;
    const response = await call("issue", {
      type: "jobOperation",
      id: "op1"
    }).run();
    expect(response.status).toBe(400);
    expect(received).toHaveLength(0);
  });
});
