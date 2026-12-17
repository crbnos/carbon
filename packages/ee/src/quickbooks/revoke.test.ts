// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { intuitRevokeRequest } from "./revoke";

describe("intuitRevokeRequest", () => {
  // Uninstall left the grant alive, so the next Install skipped Intuit's
  // consent screen.
  it("revokes the stored refresh token with the app's own credentials", () => {
    const request = intuitRevokeRequest({
      metadata: { credentials: { type: "oauth2", refreshToken: "rt-1" } },
      clientId: "id",
      clientSecret: "secret"
    });
    expect(request).toEqual({
      url: "https://developer.api.intuit.com/v2/oauth2/tokens/revoke",
      init: {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: "Basic aWQ6c2VjcmV0"
        },
        body: JSON.stringify({ token: "rt-1" })
      }
    });
  });

  it.each([
    ["no stored grant", { metadata: {}, clientId: "id", clientSecret: "s" }],
    [
      "no app credentials",
      {
        metadata: { credentials: { refreshToken: "rt-1" } },
        clientId: undefined,
        clientSecret: undefined
      }
    ]
  ])("sends nothing with %s", (_, args) => {
    expect(intuitRevokeRequest(args)).toBeNull();
  });
});
