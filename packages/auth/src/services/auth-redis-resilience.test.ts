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
import {
  setRedisReachable,
  testRedis
} from "../../../kv/src/redis-test-fixture";
import type { AuthSession } from "../types";
import {
  getAuthSession,
  setAuthSession,
  updateCompanySession
} from "./session.server";
import { getUserClaims } from "./users.server";
import { sendVerificationCode, verifyEmailCode } from "./verification.server";

// The module reads its configuration once, at import.
vi.hoisted(() => {
  vi.stubEnv("DOMAIN", "localhost");
  vi.stubEnv("CARBON_EDITION", "");
  vi.stubEnv("AUTH_COOKIE_SUFFIX", "");
  vi.stubEnv("CONTROLLED_ENVIRONMENT", "");
});

// Its port has to be in the environment before the mail module loads.
const smtp = await vi.hoisted(async () => {
  const { startSmtp } = await import("../../../lib/src/smtp-test-fixture");
  const server = await startSmtp();
  vi.stubEnv("SMTP_HOST", server.host);
  vi.stubEnv("SMTP_PORT", String(server.port));
  vi.stubEnv("SMTP_USER", "");
  return server;
});

// The database answers get_claims for a plain employee.
const fakeDatabase = async (input: RequestInfo | URL) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname !== "/rest/v1/rpc/get_claims") {
    return new Response("{}", { status: 404 });
  }
  return new Response(
    JSON.stringify({
      role: "employee",
      grants: [{ subject: "role", module: "Parts", page: null, level: "View" }]
    }),
    { headers: { "Content-Type": "application/json" } }
  );
};

beforeEach(async () => {
  setRedisReachable(true);
  await testRedis.flushall();
  smtp.received.length = 0;
  vi.stubGlobal("fetch", fakeDatabase);
});

afterEach(() => vi.unstubAllGlobals());

afterAll(() => {
  smtp.close();
  vi.unstubAllEnvs();
});

// Every auth path that touches Redis either falls through to a safe path or
// fails closed when Redis is down; none throws.
describe("auth with Redis down", () => {
  beforeEach(() => setRedisReachable(false));

  it("reads claims from the database when the permission cache is unreachable", async () => {
    await expect(getUserClaims("user-1", "company-1")).resolves.toEqual({
      role: "employee",
      // A module grant reaches every page of the module, and no other page.
      permissions: expect.objectContaining({
        "parts.parts": {
          view: ["company-1"],
          create: [],
          update: [],
          delete: []
        },
        "sales.quotes": { view: [], create: [], update: [], delete: [] }
      })
    });
  });

  it("does not send a verification email it could not store the code for", async () => {
    await expect(sendVerificationCode("user@example.com")).resolves.toBe(false);
    expect(smtp.received).toEqual([]);
  });

  it("refuses a verification code it cannot look up", async () => {
    setRedisReachable(true);
    await testRedis.set("verification:user@example.com", "123456");
    setRedisReachable(false);
    await expect(verifyEmailCode("user@example.com", "123456")).resolves.toBe(
      false
    );
  });

  it("still switches the session's company when the cache bust fails", async () => {
    const authSession: AuthSession = {
      accessToken: "access",
      refreshToken: "refresh",
      userId: "user-1",
      companyId: "old-company",
      companyGroupId: "old-group",
      email: "user@example.com",
      expiresIn: 3600,
      expiresAt: 9_999_999_999
    };
    const cookieOf = (setCookie: string) =>
      new Request("http://localhost/", {
        headers: { Cookie: setCookie.split(";")[0] ?? "" }
      });

    const signedIn = await setAuthSession(new Request("http://localhost/"), {
      authSession
    });
    const switched = await updateCompanySession(
      cookieOf(signedIn),
      "new-company",
      "new-group"
    );

    expect(await getAuthSession(cookieOf(switched))).toEqual({
      ...authSession,
      companyId: "new-company",
      companyGroupId: "new-group"
    });
  });
});

describe("a verification code", () => {
  it("is emailed, and accepted once", async () => {
    await expect(sendVerificationCode("User@example.com")).resolves.toBe(true);
    const code = await testRedis.get("verification:user@example.com");
    expect(smtp.received).toMatchObject([
      {
        to: ["User@example.com"],
        message: expect.stringContaining(String(code))
      }
    ]);

    expect(await verifyEmailCode("user@example.com", "000000")).toBe(false);
    expect(await verifyEmailCode("user@example.com", String(code))).toBe(true);
    expect(await verifyEmailCode("user@example.com", String(code))).toBe(false);
  });
});
