// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyRampWebhookSignature } from "../webhook";

const secret = "whsec_ramp_test_secret";

const body = JSON.stringify({
  id: "evt_11111111",
  type: "transaction.ready_to_sync",
  business_id: "bus_22222222"
});

function sign(signingSecret: string, payload: string): string {
  return createHmac("sha256", signingSecret).update(payload).digest("base64");
}

describe("verifyRampWebhookSignature", () => {
  it("accepts a valid signature over the raw body", () => {
    expect(
      verifyRampWebhookSignature({
        signature: sign(secret, body),
        body,
        secret
      })
    ).toBe(true);
  });
});

describe("signature encoding tolerance", () => {
  const secret = "whsec_test_secret";
  const body = JSON.stringify({
    type: "webhooks.verification",
    challenge: "abc"
  });
  const digest = createHmac("sha256", secret).update(body).digest();

  it("accepts a HEX digest", () => {
    // The encoding Ramp's own docs example uses (`.digest("hex")`). Base64-only
    // verification rejects this: 64 hex chars decode to 48 bytes, not 32, so the
    // length guard fails and EVERY delivery 401s — including the activation
    // challenge, which is why the endpoint could never leave "Pending
    // verification".
    expect(
      verifyRampWebhookSignature({
        signature: digest.toString("hex"),
        body,
        secret
      })
    ).toBe(true);
  });
});
