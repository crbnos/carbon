// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"PLAID_CLIENT_ID":"client","PLAID_SECRET":"secret","PLAID_ENV":"sandbox"}

import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyPlaidWebhook } from "./webhook";

const body = '{ "item_id": "item" }';
const digest = createHash("sha256").update(body).digest("hex");
const pair = generateKeyPair("ES256");

async function sign(age?: string, sha256 = digest) {
  return new SignJWT({ request_body_sha256: sha256 })
    .setProtectedHeader({ alg: "ES256", kid: "current" })
    .setIssuedAt(age)
    .sign((await pair).privateKey);
}

async function stubKey(overrides: JWK & { expired_at?: number } = {}) {
  const key = {
    ...(await exportJWK((await pair).publicKey)),
    kid: "current",
    use: "sig",
    alg: "ES256",
    expired_at: null,
    ...overrides
  };
  const fetch = vi.fn(async () => Response.json({ key }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Plaid webhook verification", () => {
  it("requires a signed digest of the unchanged request body", async () => {
    const fetch = await stubKey();
    const signature = await sign();
    expect(await verifyPlaidWebhook(body, signature)).toBe(true);
    expect(fetch).toHaveBeenCalledWith(
      "https://sandbox.plaid.com/webhook_verification_key/get",
      expect.objectContaining({ body: JSON.stringify({ key_id: "current" }) })
    );
    expect(await verifyPlaidWebhook(body.trimEnd() + "\n", signature)).toBe(
      false
    );
    expect(await verifyPlaidWebhook(body, await sign(undefined, "abc"))).toBe(
      false
    );
  });

  it("refuses malformed tokens and unexpected algorithms without calling Plaid", async () => {
    const fetch = await stubKey();
    const other = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256", kid: "current" })
      .sign(new Uint8Array(32));
    expect(await verifyPlaidWebhook(body, "")).toBe(false);
    expect(await verifyPlaidWebhook(body, other)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses old or future signatures and a missing issue time", async () => {
    await stubKey();
    const noTime = await new SignJWT({ request_body_sha256: digest })
      .setProtectedHeader({ alg: "ES256", kid: "current" })
      .sign((await pair).privateKey);
    expect(await verifyPlaidWebhook(body, await sign("-6m"))).toBe(false);
    expect(await verifyPlaidWebhook(body, await sign("1m"))).toBe(false);
    expect(await verifyPlaidWebhook(body, noTime)).toBe(false);
  });

  it("refuses an expired key, a different key ID or the wrong signing key", async () => {
    const signature = await sign();
    await stubKey({ expired_at: 1 });
    expect(await verifyPlaidWebhook(body, signature)).toBe(false);
    await stubKey({ kid: "other" });
    expect(await verifyPlaidWebhook(body, signature)).toBe(false);
    await stubKey(await exportJWK((await generateKeyPair("ES256")).publicKey));
    expect(await verifyPlaidWebhook(body, signature)).toBe(false);
  });
});
