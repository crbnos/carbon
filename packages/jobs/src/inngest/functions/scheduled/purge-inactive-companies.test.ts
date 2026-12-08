// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";

import { purgeRefusal, resolvePurgeOptions } from "./purge-inactive-companies";

describe("purgeRefusal", () => {
  it("allows only a dashboard invoke on Cloud", () => {
    expect(purgeRefusal("inngest/function.invoked", "cloud")).toBeNull();
  });

  const notInvoked = "not invoked from the Inngest dashboard";
  const notCloud = "not Carbon Cloud";
  it.each([
    ["a sent event", "carbon/purge-inactive-companies", "cloud", notInvoked],
    ["a cron tick", "inngest/scheduled.timer", "cloud", notInvoked],
    ["Community", "inngest/function.invoked", "community", notCloud],
    ["Enterprise", "inngest/function.invoked", "enterprise", notCloud],
    ["no edition", "inngest/function.invoked", undefined, notCloud]
  ])("refuses %s", (_label, name, edition, refusal) => {
    expect(purgeRefusal(name, edition)).toBe(refusal);
  });
});

describe("resolvePurgeOptions", () => {
  it.each([
    ["an empty payload", {}],
    ["dryRun true", { dryRun: true }],
    ["the string false", { dryRun: "false" }],
    ["zero", { dryRun: 0 }],
    ["null", { dryRun: null }]
  ])("is a dry run for %s", (_label, data) => {
    expect(resolvePurgeOptions(data).dryRun).toBe(true);
  });

  it("deletes only for dryRun false", () => {
    expect(resolvePurgeOptions({ dryRun: false }).dryRun).toBe(false);
  });

  it("caps a run at 500 companies and never goes below zero", () => {
    expect(resolvePurgeOptions({}).limit).toBe(500);
    expect(resolvePurgeOptions({ limit: 5000 }).limit).toBe(500);
    expect(resolvePurgeOptions({ limit: 25.9 }).limit).toBe(25);
    expect(resolvePurgeOptions({ limit: -3 }).limit).toBe(0);
    expect(resolvePurgeOptions({ limit: "50" }).limit).toBe(500);
  });
});
