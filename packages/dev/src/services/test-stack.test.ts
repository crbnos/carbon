// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { appEnv, isPortTaken, stackProject, suiteEnv } from "./test-stack.js";

describe("isPortTaken", () => {
  it("knows Docker's answer for a host port another process holds, and nothing else", () => {
    const taken = new Error(
      "(HTTP code 500) server error - failed to set up container networking: driver failed programming external connectivity on endpoint crbn-test-e2e-73462-inngest (afc5): failed to bind host port 0.0.0.0:53486/tcp: address already in use"
    );
    expect(isPortTaken(taken)).toBe(true);
    expect(
      isPortTaken(
        new Error("Bind for 0.0.0.0:5432 failed: port is already allocated")
      )
    ).toBe(true);
    expect(isPortTaken(new Error("GoTrue did not add the test user"))).toBe(
      false
    );
  });
});

describe("stackProject", () => {
  it("names a run's containers by its suite and process, apart from another run's", () => {
    expect(stackProject("e2e", 26273)).toBe("crbn-test-e2e-26273");
    expect(stackProject("integration", 57982)).toBe(
      "crbn-test-integration-57982"
    );
  });
});

const jwt = { secret: "s", anonKey: "a", serviceKey: "k" };
const stack = {
  dbPort: 5001,
  apiPort: 5002,
  redisPort: 5003,
  inngestPort: 5004
};
describe("suiteEnv", () => {
  it("names the run's database as postgres, and empties the pooler", () => {
    const env = suiteEnv(stack, jwt);
    expect(env.SUPABASE_DB_URL).toBe(
      "postgresql://postgres:postgres@127.0.0.1:5001/postgres"
    );
    expect(env).toMatchObject({
      DATABASE_URL: env.SUPABASE_DB_URL,
      SUPABASE_DB_POOLER_URL: "",
      PORT_DB: "5001",
      SUPABASE_URL: "http://127.0.0.1:5002",
      PORT_API: "5002",
      SUPABASE_ANON_KEY: "a",
      SUPABASE_SERVICE_ROLE_KEY: "k",
      SUPABASE_JWT_SECRET: "s",
      REDIS_URL: "redis://127.0.0.1:5003",
      PGSSLMODE: "disable",
      // A script it runs reads no env file of the checkout.
      CARBON_TEST_STACK: "1"
    });
  });
});

describe("appEnv", () => {
  it("gives the apps the run's addresses, all on this machine", () => {
    const env = appEnv(stack, jwt, { erp: 6001, mes: 6002 });
    expect(env).toMatchObject({
      ERP_URL: "http://127.0.0.1:6001",
      MES_URL: "http://127.0.0.1:6002",
      DOMAIN: "",
      CARBON_TEST_SIGN_IN: "1",
      DEV_BYPASS_EMAIL: "test@carbon.ms",
      SMTP_HOST: "",
      RESEND_API_KEY: "",
      INNGEST_DEV: "1",
      INNGEST_BASE_URL: "http://127.0.0.1:5004",
      // Inngest runs in a container: 127.0.0.1 there is its own.
      INNGEST_SERVE_HOST: "http://host.docker.internal:6001"
    });
    for (const name of ["ERP_URL", "MES_URL", "SUPABASE_URL"]) {
      expect(new URL(env[name] ?? "").hostname).toBe("127.0.0.1");
    }
    expect(env.SESSION_SECRET).toHaveLength(64);
  });

  it("sends the apps' mail to the run's own mailbox server", () => {
    const env = appEnv({ ...stack, smtpPort: 5005, mailPort: 5006 }, jwt, {
      erp: 6001,
      mes: 6002
    });
    expect(env).toMatchObject({
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: "5005",
      RESEND_API_KEY: ""
    });
  });

  it("lets every worker of a machine sign in, though they share its IP", () => {
    // At the default of 10 sign-ins per IP in 5 minutes, eight workers signing
    // up together were refused.
    const limit = Number(
      appEnv(stack, jwt, { erp: 6001, mes: 6002 }).RATE_LIMIT
    );
    expect(limit).toBeGreaterThanOrEqual(1000);
  });
});
