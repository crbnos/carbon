// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { formatReport, validateEnv } from "./validate";

const base = {
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/postgres",
  SUPABASE_URL: "http://localhost:54321",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  SUPABASE_JWT_SECRET: "jwt",
  SESSION_SECRET: "session",
  REDIS_URL: "redis://localhost:6379",
  INNGEST_DEV: "1"
};

describe("validateEnv", () => {
  it("reports every missing variable together", () => {
    const report = validateEnv({ ...base, SESSION_SECRET: "", REDIS_URL: "" });
    expect(report.fatal).toBe(true);
    const text = formatReport(report);
    expect(text).toContain("Carbon can't start: 2 problems");
    expect(text).toContain("✗ SESSION_SECRET");
    expect(text).toContain("missing: signs the session cookie");
    expect(text).toContain("✗ REDIS_URL");
  });

  it("names an invalid type", () => {
    const text = formatReport(validateEnv({ ...base, REDIS_URL: "localhost" }));
    expect(text).toMatch(/REDIS_URL\s+Invalid URL/);
  });

  it("warns on a malformed WEBHOOK_ALLOWED_PRIVATE_ADDRESSES entry, without stopping startup", () => {
    const report = validateEnv({
      ...base,
      WEBHOOK_ALLOWED_PRIVATE_ADDRESSES: "10.20.0.0/16, *.plant.local"
    });
    expect(report.fatal).toBe(false);
    expect(formatReport(report)).toMatch(
      /WEBHOOK_ALLOWED_PRIVATE_ADDRESSES\s+each entry must be an IP address/
    );
  });

  it("accepts IPs, CIDR ranges and host names in WEBHOOK_ALLOWED_PRIVATE_ADDRESSES", () => {
    const report = validateEnv({
      ...base,
      WEBHOOK_ALLOWED_PRIVATE_ADDRESSES:
        "10.20.0.0/16, 192.168.1.50, fd12:3456::/48, mes.plant.local"
    });
    expect(report.problems).toEqual([]);
  });

  it("warns that WEBHOOK_ALLOWED_PRIVATE_ADDRESSES does nothing on Cloud", () => {
    const report = validateEnv({
      ...base,
      CARBON_EDITION: "cloud",
      WEBHOOK_ALLOWED_PRIVATE_ADDRESSES: "10.20.0.0/16"
    });
    expect(report.fatal).toBe(false);
    expect(report.problems).toEqual([
      {
        section: "Ignored",
        name: "WEBHOOK_ALLOWED_PRIVATE_ADDRESSES",
        message:
          "ignored on Cloud: no company may reach the install's private network",
        level: "warn"
      }
    ]);
  });

  it("flags a half-configured feature", () => {
    const report = validateEnv({ ...base, STRIPE_SECRET_KEY: "sk_live_abc" });
    expect(formatReport(report)).toMatch(
      /Stripe \(half-configured\)\n\s+! STRIPE_WEBHOOK_SECRET\s+missing, but STRIPE_SECRET_KEY is set/
    );
    expect(report.off).not.toContain("Stripe");
  });

  it("lists only fully unset features as off", () => {
    const { off } = validateEnv({ ...base, SMTP_HOST: "localhost" });
    expect(off).toContain("Slack");
    expect(off).not.toContain("Email");
  });

  it("never prints a secret's value", () => {
    const text = formatReport(
      validateEnv({
        ...base,
        REDIS_URL: "hunter2",
        STRIPE_SECRET_KEY: "sk_live_abc"
      })
    );
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("sk_live_abc");
  });

  it("only warns about what did not stop startup before", () => {
    const report = validateEnv({
      ...base,
      SUPABASE_URL: "",
      NODE_ENV: "production"
    });
    expect(report.fatal).toBe(false);
    expect(report.problems.map((p) => p.name)).toEqual([
      "ERP_URL",
      "MES_URL",
      "SUPABASE_URL",
      "SMTP_FROM"
    ]);
  });
});
