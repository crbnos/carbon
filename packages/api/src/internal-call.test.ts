// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  assemblerCallbackToken,
  INTERNAL_CALL_MAX_BYTES,
  INTERNAL_CALL_WINDOW_MS,
  isAssemblerCallbackToken,
  readInternalCallBody,
  readInternalCallHeaders,
  signInternalCall,
  verifyInternalCall
} from "./internal-call";

const SECRET = "session-secret";
const NOW = 1_800_000_000_000;
const body = JSON.stringify({ type: "jobOperation", id: "op1", quantity: 2 });
const call = {
  name: "issue",
  companyId: "c1",
  userId: "u1",
  mode: "system" as const
};

function signed(overrides: Record<string, string> = {}, authorization = "") {
  return new Headers({
    ...signInternalCall(
      SECRET,
      { ...call, mode: authorization ? "caller" : "system" },
      body,
      authorization,
      NOW
    ),
    ...overrides
  });
}

describe("internal calls", () => {
  it("binds a caller-mode call to the token it was signed with", () => {
    const headers = signed({}, "Bearer token-a");
    expect(verifyInternalCall(SECRET, "issue", headers, body, NOW)?.mode).toBe(
      "caller"
    );
    headers.set("authorization", "Bearer token-b");
    expect(verifyInternalCall(SECRET, "issue", headers, body, NOW)).toBeNull();
    headers.delete("authorization");
    expect(verifyInternalCall(SECRET, "issue", headers, body, NOW)).toBeNull();
  });

  it("refuses to sign or verify with an empty secret", () => {
    expect(() => signInternalCall("", call, body)).toThrow();
    expect(verifyInternalCall("", "issue", signed(), body, NOW)).toBeNull();
  });

  it("will not sign a caller call without a token, or a system call with one", () => {
    expect(() =>
      signInternalCall(SECRET, { ...call, mode: "caller" }, body)
    ).toThrow();
    expect(() => signInternalCall(SECRET, call, body, "Bearer t")).toThrow();
  });
});

describe("before the body is read", () => {
  it("reads a call's headers, and refuses incomplete or stale ones", () => {
    expect(readInternalCallHeaders("issue", signed(), NOW)).toMatchObject(call);
    expect(readInternalCallHeaders("issue", new Headers(), NOW)).toBeNull();
    const unsigned = signed();
    unsigned.delete("x-carbon-signature");
    expect(readInternalCallHeaders("issue", unsigned, NOW)).toBeNull();
    expect(
      readInternalCallHeaders(
        "issue",
        signed(),
        NOW + INTERNAL_CALL_WINDOW_MS + 1
      )
    ).toBeNull();
  });

  const post = (body: BodyInit, headers: Record<string, string> = {}) =>
    new Request("http://erp.test/", {
      method: "POST",
      body,
      headers,
      duplex: "half"
    } as RequestInit);

  it("reads a body up to the limit", async () => {
    expect(await readInternalCallBody(post(body))).toBe(body);
    const full = "x".repeat(INTERNAL_CALL_MAX_BYTES);
    expect(await readInternalCallBody(post(full))).toBe(full);
  });

  it("refuses a larger body, whether or not its length is stated", async () => {
    expect(
      await readInternalCallBody(
        post("{}", { "content-length": String(INTERNAL_CALL_MAX_BYTES + 1) })
      )
    ).toBeNull();
    expect(
      await readInternalCallBody(post("{}", { "content-length": "many" }))
    ).toBeNull();
    const chunk = new Uint8Array(64 * 1024);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      }
    });
    expect(await readInternalCallBody(post(endless))).toBeNull();
    expect(sent).toBeLessThan(INTERNAL_CALL_MAX_BYTES + 4 * chunk.byteLength);
  });
});

describe("assemblerCallbackToken", () => {
  it("is the HMAC the callback route has always checked, so in-flight jobs survive a deploy", () => {
    expect(assemblerCallbackToken("s3cret", "job-1")).toBe(
      "7623ecb42f6da0e89a7a543b034d168cbf65643efc879b1e1db5633db34a4c73"
    );
  });

  it("accepts only the token of the same job", () => {
    const token = assemblerCallbackToken("s3cret", "job-1");
    expect(isAssemblerCallbackToken("s3cret", "job-1", token)).toBe(true);
    expect(isAssemblerCallbackToken("s3cret", "job-2", token)).toBe(false);
    expect(isAssemblerCallbackToken("other", "job-1", token)).toBe(false);
    expect(isAssemblerCallbackToken("s3cret", "job-1", "")).toBe(false);
  });

  it("refuses to sign with an empty secret", () => {
    expect(() => assemblerCallbackToken("", "job-1")).toThrow();
  });
});
