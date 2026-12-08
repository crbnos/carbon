// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  buildArchivedEmail,
  isThrowawaySsoAccount,
  mergeInvitePermissions,
  uncoveredSsoDomainError
} from "./provisioning.server";

// Frees the unique email index, and keeps the original readable.
it("buildArchivedEmail wraps the original email with the old user id", () => {
  expect(buildArchivedEmail("user_1", "jane@acme.com")).toBe(
    "sso-archived+user_1+jane@acme.com"
  );
});

describe("mergeInvitePermissions", () => {
  it("takes new keys as-is and unions existing keys", () => {
    const merged = mergeInvitePermissions(
      { sales_view: ["c1"] },
      { sales_view: ["c2"], parts_view: ["c2"] }
    );
    expect(merged).toEqual({
      sales_view: ["c1", "c2"],
      parts_view: ["c2"]
    });
  });

  it("does not mutate the current permission set", () => {
    const current = { sales_view: ["c1"] };
    mergeInvitePermissions(current, { sales_view: ["c2"] });
    expect(current).toEqual({ sales_view: ["c1"] });
  });

  it("does not repeat a company id when the same grant is merged twice", () => {
    const once = mergeInvitePermissions({}, { sales_view: ["c2"] });
    const twice = mergeInvitePermissions(once, { sales_view: ["c2"] });
    expect(twice).toEqual({ sales_view: ["c2"] });
  });

  it('keeps "0" wildcard entries untouched when merging', () => {
    const merged = mergeInvitePermissions(
      { sales_view: ["0"], parts_update: ["0"] },
      { sales_view: ["c2"] }
    );
    expect(merged).toEqual({
      sales_view: ["0", "c2"],
      parts_update: ["0"]
    });
  });
});

describe("isThrowawaySsoAccount", () => {
  const signedInAtMs = Date.parse("2026-10-29T12:00:00Z");
  const nowMs = Date.parse("2026-10-29T12:00:05Z");
  const account = (providers: string[], createdAt: string) => ({
    created_at: createdAt,
    identities: providers.map((provider) => ({ provider }))
  });

  it.each([
    ["moments before this sign-in", "2026-10-29T11:59:50Z"],
    // amr times are whole seconds, so the session can read as up to a second
    // older than the account created in the same request.
    ["in the same second as this sign-in", "2026-10-29T12:00:00.400Z"]
  ])(
    "is true for an SSO-only account GoTrue created %s",
    (_case, createdAt) => {
      expect(
        isThrowawaySsoAccount(account(["sso:p1"], createdAt), {
          signedInAtMs,
          nowMs
        })
      ).toBe(true);
    }
  );

  it.each([
    ["it has an email identity", ["email", "sso:p1"], "2026-10-29T11:59:50Z"],
    ["it existed well before this sign-in", ["sso:p1"], "2026-10-29T11:50:00Z"],
    ["it was created after this sign-in", ["sso:p1"], "2026-10-29T12:00:03Z"],
    ["its creation time cannot be read", ["sso:p1"], "not a date"],
    ["it has no identity at all", [], "2026-10-29T11:59:50Z"]
  ])("is false when %s", (_case, providers, createdAt) => {
    expect(
      isThrowawaySsoAccount(account(providers, createdAt), {
        signedInAtMs,
        nowMs
      })
    ).toBe(false);
  });

  it("is false when the sign-in time is unknown", () => {
    expect(
      isThrowawaySsoAccount(account(["sso:p1"], "2026-10-29T11:59:50Z"), {
        signedInAtMs: null,
        nowMs
      })
    ).toBe(false);
  });

  // An old session that happened to create the account, replayed now, is not
  // the sign-in being refused.
  it("is false when the session signed in long before now", () => {
    expect(
      isThrowawaySsoAccount(account(["sso:p1"], "2026-10-29T11:59:50Z"), {
        signedInAtMs,
        nowMs: Date.parse("2026-10-29T13:00:00Z")
      })
    ).toBe(false);
  });
});

describe("uncoveredSsoDomainError", () => {
  const domains = ["acme.com", "acme.org"];
  const uncovered =
    "Single sign-on is active for acme.com, acme.org. Employees must be invited with an email on a covered domain — or add this domain to the SAML SSO connection in Settings → Security.";

  it("allows an email on a covered domain", () => {
    expect(uncoveredSsoDomainError(domains, "jane@acme.com")).toBeNull();
    expect(uncoveredSsoDomainError(domains, "jane@acme.org")).toBeNull();
  });

  it("is case-insensitive on the email side (stored domains are already lowercase)", () => {
    expect(uncoveredSsoDomainError(domains, "Jane@ACME.com")).toBeNull();
  });

  it("refuses an email on an uncovered domain, naming the covered domains", () => {
    const message = uncoveredSsoDomainError(domains, "jane@gmail.com");
    expect(message).toContain("acme.com, acme.org");
  });

  it("does not treat a subdomain as covered (matches GoTrue's exact-domain routing)", () => {
    expect(uncoveredSsoDomainError(domains, "jane@sub.acme.com")).toBe(
      uncovered
    );
  });

  it("does not treat a suffix-alike domain as covered", () => {
    expect(uncoveredSsoDomainError(domains, "jane@notacme.com")).toBe(
      uncovered
    );
  });

  it("refuses a malformed email with no domain part", () => {
    expect(uncoveredSsoDomainError(domains, "jane")).toBe(uncovered);
    expect(uncoveredSsoDomainError(domains, "jane@")).toBe(uncovered);
  });

  // A connection whose domains are all still pending routes no sign-in to SSO,
  // so a magic-link invite bypasses nothing.
  it("allows any email while the connection has no verified domain", () => {
    expect(uncoveredSsoDomainError([], "jane@acme.com")).toBeNull();
  });
});
