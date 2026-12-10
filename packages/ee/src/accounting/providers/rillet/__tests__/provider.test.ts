// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SYNC_CONFIG } from "../../../core/models";
import type { GlobalSyncConfig } from "../../../core/types";
import {
  buildRilletIdempotencyKey,
  buildRilletSyncConfig,
  extractRilletErrorDetails
} from "../provider";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("RilletProvider idempotency", () => {
  it("buildRilletIdempotencyKey is stable and entity-scoped (payload drift must not mint a fresh key)", () => {
    // A crash between the remote create and the local mapping write
    // retries the push; the retry's payload may have drifted (dimension
    // resolution, an edit between attempts). The key must dedupe on the
    // logical create — company + operation + local entity — so the retry
    // replays Rillet's stored response instead of double-creating.
    const args = {
      companyId: "company-1",
      operation: "journal-entry",
      localId: "je_123"
    };

    const key = buildRilletIdempotencyKey(args);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(buildRilletIdempotencyKey(args)).toBe(key);
    expect(buildRilletIdempotencyKey({ ...args, localId: "je_456" })).not.toBe(
      key
    );
    expect(buildRilletIdempotencyKey({ ...args, operation: "bill" })).not.toBe(
      key
    );
  });
});

describe("RilletProvider rate limiting + errors", () => {
  it("extracts RFC 9457 problem details including the errors[] extension", () => {
    const details = extractRilletErrorDetails(422, "Unprocessable Entity", {
      type: "https://api.rillet.com/errors/validation",
      title: "Validation failed",
      status: 422,
      detail: "items must contain at least 2 elements",
      errors: [
        { pointer: "/items", detail: "too few items" },
        "currency is required"
      ]
    });

    expect(details.providerErrorType).toBe(
      "https://api.rillet.com/errors/validation"
    );
    expect(details.providerErrorCode).toBe(422);
    expect(details.providerMessage).toBe(
      "items must contain at least 2 elements"
    );
    expect(details.validationErrors).toEqual([
      { field: "/items", message: "too few items" },
      { message: "currency is required" }
    ]);
  });

  it("falls back to title when detail is absent, and to the raw string body", () => {
    expect(
      extractRilletErrorDetails(500, "Internal Server Error", {
        type: "about:blank",
        title: "Internal error",
        status: 500
      }).providerMessage
    ).toBe("Internal error");

    expect(
      extractRilletErrorDetails(400, "Bad Request", "plain text error")
        .providerMessage
    ).toBe("plain text error");
  });
});

describe("buildRilletSyncConfig", () => {
  it("forces push-only, pull-only and disabled entities regardless of stored overrides", () => {
    const stored: GlobalSyncConfig = {
      entities: {
        ...DEFAULT_SYNC_CONFIG.entities,
        // Stored overrides that Rillet cannot honor
        customer: { enabled: false, direction: "two-way", owner: "accounting" },
        invoice: {
          enabled: true,
          direction: "pull-from-accounting",
          owner: "accounting"
        },
        payment: { enabled: false, direction: "two-way", owner: "carbon" },
        purchaseOrder: {
          enabled: true,
          direction: "push-to-accounting",
          owner: "carbon"
        }
      }
    };

    const built = buildRilletSyncConfig(stored);

    // Push-only forced; per-company enabled survives
    expect(built.entities.customer).toEqual({
      enabled: false,
      direction: "push-to-accounting",
      owner: "carbon"
    });
    expect(built.entities.invoice).toEqual({
      enabled: true,
      direction: "push-to-accounting",
      owner: "carbon"
    });
    expect(built.entities.journalEntry.direction).toBe("push-to-accounting");
    expect(built.entities.journalEntry.owner).toBe("carbon");
    // Always-on: journalEntry is FORCED enabled — a stale stored
    // enabled:false override cannot turn automated postings off.
    expect(built.entities.journalEntry.enabled).toBe(true);
    expect(
      buildRilletSyncConfig({
        entities: {
          ...DEFAULT_SYNC_CONFIG.entities,
          journalEntry: {
            enabled: false,
            direction: "push-to-accounting",
            owner: "carbon"
          }
        }
      }).entities.journalEntry.enabled
    ).toBe(true);

    // Payment: two-way (pull inbound + push Carbon-born outbound),
    // owner accounting, and FORCED enabled (no per-company toggle — the
    // documents-mode families gate governs whether it runs)
    expect(built.entities.payment).toEqual({
      enabled: true,
      direction: "two-way",
      owner: "accounting"
    });

    // Unsupported entities forced off
    expect(built.entities.purchaseOrder.enabled).toBe(false);
    expect(built.entities.salesOrder.enabled).toBe(false);
    expect(built.entities.inventoryAdjustment.enabled).toBe(false);
    expect(built.entities.employee.enabled).toBe(false);
  });
});
