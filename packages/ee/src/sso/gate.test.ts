// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { beforeEach, describe, expect, it, vi } from "vitest";
// Loaded once while the file is collected, which has no time limit: the first
// load of its packages took 0.25 s on an idle machine and over 5 s on a busy
// one. The tests' own imports, after `resetModules`, then only rerun it.
import "./connections.server";

// `@carbon/env` reads both settings once, as it loads.
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const PROVIDERS_WITH_SSO = "email,google,sso";

describe("isSsoEnabled", () => {
  it.each([
    ["enterprise", PROVIDERS_WITH_SSO, true],
    ["enterprise", "email,google", false],
    ["cloud", PROVIDERS_WITH_SSO, false],
    ["community", PROVIDERS_WITH_SSO, false]
  ])("in %s with AUTH_PROVIDERS %s is %s", async (edition, providers, on) => {
    vi.stubEnv("CARBON_EDITION", edition);
    vi.stubEnv("AUTH_PROVIDERS", providers);
    const { isSsoEnabled } = await import("./gate");

    expect(isSsoEnabled()).toBe(on);
  });
});

// A deployment without SSO behaves as if no connection existed. Neither the
// client nor the database handle below can answer, so a call that reaches for
// one fails the test.
describe("without SSO", () => {
  const unused = {} as never;
  const connections = () => {
    vi.stubEnv("CARBON_EDITION", "enterprise");
    vi.stubEnv("AUTH_PROVIDERS", "email");
    return import("./connections.server");
  };

  it("no email is covered and no query runs", async () => {
    const sso = await connections();

    expect(await sso.isSsoRequiredForEmail(unused, "jane@acme.com")).toBe(
      false
    );
    expect(
      await sso.getSsoAwareInviteLink(unused, "jane@acme.com", "CODE", "c1")
    ).toMatch(/\/invite\/CODE$/);
    const none = { data: null, error: null };
    expect(await sso.getSsoConnection(unused, "c1")).toEqual(none);
    expect(await sso.getSsoConnectionByProviderId(unused, "p1")).toEqual(none);
    expect(await sso.getSsoDomains(unused, "c1")).toEqual(none);
  });

  it("every admin change is refused before it reads or writes", async () => {
    const sso = await connections();
    const refusal = {
      data: null,
      error: "Single sign-on requires Carbon Enterprise edition"
    };
    const by = { companyId: "c1", userId: "user_1" };

    expect(
      await sso.upsertSsoConnection(unused, unused, {
        ...by,
        metadataUrl: "https://idp.example.com/metadata"
      })
    ).toEqual(refusal);
    expect(
      await sso.updateSsoRequireSso(unused, { ...by, requireSso: true })
    ).toEqual(refusal);
    expect(await sso.deactivateSsoConnection(unused, unused, by)).toEqual(
      refusal
    );
    expect(
      await sso.addSsoDomain(unused, { ...by, domain: "acme.com" })
    ).toEqual(refusal);
    expect(
      await sso.verifySsoDomain(unused, unused, { ...by, domainId: "d1" })
    ).toEqual(refusal);
    expect(
      await sso.removeSsoDomain(unused, unused, { ...by, domainId: "d1" })
    ).toEqual(refusal);
  });
});
