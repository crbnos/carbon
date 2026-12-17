// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";
import { testRedis } from "../../../kv/src/redis-test-fixture";
import { refreshAccessToken } from "./auth.server";

// The module reads its configuration once, at import.
vi.hoisted(() => {
  vi.stubEnv("DOMAIN", "localhost");
});

// GoTrue's token endpoint: each refresh token rotates to `<token>-next`.
const refreshes: string[] = [];
let status = 200;
const fakeGoTrue = async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = input instanceof Request ? input : new Request(input, init);
  const url = new URL(request.url);
  if (url.pathname !== "/auth/v1/token") {
    return new Response("{}", { status: 404 });
  }
  const { refresh_token } = (await request.json()) as { refresh_token: string };
  refreshes.push(refresh_token);
  if (status !== 200) {
    return new Response(JSON.stringify({ error: "refused" }), { status });
  }
  return new Response(
    JSON.stringify({
      access_token: `access-${refresh_token}`,
      refresh_token: `${refresh_token}-next`,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: 2_000_000_000,
      user: { id: "user-1", email: "user@example.com" }
    }),
    { headers: { "Content-Type": "application/json" } }
  );
};

beforeEach(async () => {
  await testRedis.flushall();
  refreshes.length = 0;
  status = 200;
  vi.stubGlobal("fetch", fakeGoTrue);
});

afterEach(() => vi.unstubAllGlobals());

afterAll(() => vi.unstubAllEnvs());

describe("refreshAccessToken", () => {
  it("does not share a refused token", async () => {
    status = 400;
    await expect(
      refreshAccessToken("token-a", "company-1", "group-1")
    ).resolves.toBeNull();

    status = 200;
    await expect(
      refreshAccessToken("token-a", "company-1", "group-1")
    ).resolves.toMatchObject({ refreshToken: "token-a-next" });
    expect(refreshes).toEqual(["token-a", "token-a"]);
  });
});
