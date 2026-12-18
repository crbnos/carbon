// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What an API v1 request signs in with: an API key acts as its creator, a
// user's OAuth access token as that user (`resolveApiContext`).

import { describe, expect, it } from "vitest";
import { requestCredential } from "./credential";

const headers = (values: Record<string, string>) => new Headers(values);

describe("requestCredential", () => {
  it("reads an API key sent as the bearer token", () => {
    expect(
      requestCredential(headers({ authorization: "Bearer crbn_abc" }))
    ).toEqual({ scheme: "apiKey", key: "crbn_abc" });
  });

  it("reads any other bearer token as a user's OAuth access token", () => {
    expect(
      requestCredential(headers({ authorization: "bearer  oauth-token " }))
    ).toEqual({ scheme: "oauth", token: "oauth-token" });
  });

  it("finds no credential in a request without one", () => {
    expect(requestCredential(headers({}))).toBeNull();
    expect(
      requestCredential(headers({ authorization: "Basic abc" }))
    ).toBeNull();
  });
});
