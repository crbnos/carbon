// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { verifyRilletWebhookSignature } from "../webhook";

const token = Buffer.from("super-secret-webhook-token").toString("base64");

const headers = {
  timestamp: "2026-07-31T12:00:00.000Z",
  id: "6f9619ff-8b86-d011-b42d-00c04fc964ff",
  entity: "invoice",
  event: "payment-updated"
};

const body = JSON.stringify({
  id: "11111111-1111-1111-1111-111111111111",
  invoice_id: "22222222-2222-2222-2222-222222222222"
});

// HMAC-SHA256, keyed with the decoded token, of
// `2026-07-31T12:00:00.000Z.6f96….invoice.payment-updated.{"id":…}`.
const signature = "+nwsZiAx4Wc8ekD0ktn/B5rpa9SMKXTCxGe+3zwkWq4=";
// The same payload under the token "rotated-away".
const otherSignature = "JfK2ZcBx9NtGOhKsA06MoQO2dgH5DBhjBSIO7axTRl4=";

describe("verifyRilletWebhookSignature", () => {
  it("accepts a valid signature", () => {
    expect(
      verifyRilletWebhookSignature({
        headers: { ...headers, signature },
        body,
        token
      })
    ).toBe(true);
  });

  it("rejects a signature from a different token", () => {
    expect(
      verifyRilletWebhookSignature({
        headers: { ...headers, signature: otherSignature },
        body,
        token
      })
    ).toBe(false);
  });

  it("rejects when the body was tampered with", () => {
    expect(
      verifyRilletWebhookSignature({
        headers: { ...headers, signature },
        body: body.replace("2222", "3333"),
        token
      })
    ).toBe(false);
  });

  it("accepts when any of the comma-separated signatures matches", () => {
    expect(
      verifyRilletWebhookSignature({
        headers: { ...headers, signature: `${otherSignature}, ${signature}` },
        body,
        token
      })
    ).toBe(true);
  });

  it.each(["timestamp", "id", "entity", "event"] as const)(
    "rejects when the %s header was tampered with",
    (header) => {
      expect(
        verifyRilletWebhookSignature({
          headers: { ...headers, signature, [header]: "tampered" },
          body,
          token
        })
      ).toBe(false);
    }
  );

  it("rejects an empty signature header or missing token", () => {
    expect(
      verifyRilletWebhookSignature({
        headers: { ...headers, signature: "" },
        body,
        token
      })
    ).toBe(false);
    expect(
      verifyRilletWebhookSignature({
        headers: { ...headers, signature },
        body,
        token: ""
      })
    ).toBe(false);
  });

  it("rejects garbage base64 without throwing", () => {
    expect(
      verifyRilletWebhookSignature({
        headers: { ...headers, signature: "!!!not-base64!!!" },
        body,
        token
      })
    ).toBe(false);
  });
});
