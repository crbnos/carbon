// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createHash, timingSafeEqual } from "node:crypto";
import { decodeProtectedHeader, importJWK, jwtVerify } from "jose";
import { z } from "zod";
import { postPlaid } from "./client";

const verificationKey = z.object({
  key: z.object({
    kid: z.string(),
    alg: z.literal("ES256"),
    kty: z.literal("EC"),
    crv: z.literal("P-256"),
    use: z.literal("sig"),
    x: z.string(),
    y: z.string(),
    expired_at: z.null()
  })
});

/** Plaid signs the SHA-256 digest of the raw body, including its whitespace. */
export async function verifyPlaidWebhook(
  body: string,
  signature: string
): Promise<boolean> {
  try {
    const { alg, kid } = decodeProtectedHeader(signature);
    if (
      alg !== "ES256" ||
      typeof kid !== "string" ||
      !kid ||
      kid.length > 256
    ) {
      return false;
    }
    const { key } = await postPlaid(
      "/webhook_verification_key/get",
      { key_id: kid },
      verificationKey
    );
    if (key.kid !== kid) return false;
    const { payload } = await jwtVerify(signature, await importJWK(key), {
      algorithms: ["ES256"],
      maxTokenAge: 300
    });
    const digest = payload.request_body_sha256;
    if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) {
      return false;
    }
    return timingSafeEqual(
      createHash("sha256").update(body).digest(),
      Buffer.from(digest, "hex")
    );
  } catch {
    return false;
  }
}
