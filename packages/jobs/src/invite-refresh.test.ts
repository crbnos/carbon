// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { inviteCodeHash, isStillRefreshedInvite } from "./invite-refresh";

// The refresh, the resend job and a revoke's deactivation are in the database
// tests (tests/integration/users/user-admin-job.test.ts, user-operations.test.ts).

const refreshed = {
  code: "code-refreshed",
  acceptedAt: null,
  revokedAt: null
};

describe("isStillRefreshedInvite", () => {
  it("delivers to an invite that still holds the refreshed code", async () => {
    expect(
      await isStillRefreshedInvite(
        refreshed,
        await inviteCodeHash("code-refreshed")
      )
    ).toBe(true);
  });

  it.each([
    ["accepted", { acceptedAt: "2026-11-24T10:00:00.000000+00:00" }],
    ["revoked", { revokedAt: "2026-11-24T11:00:00.000000+00:00" }],
    ["sent again", { code: "code-of-a-later-resend" }]
  ])("skips an invite %s since the refresh", async (_, change) => {
    expect(
      await isStillRefreshedInvite(
        { ...refreshed, ...change },
        await inviteCodeHash("code-refreshed")
      )
    ).toBe(false);
  });
});
