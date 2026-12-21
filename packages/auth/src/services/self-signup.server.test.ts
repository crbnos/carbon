// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// The edition is read once, at import.
async function signupDisabled(edition: string) {
  vi.stubEnv("CARBON_EDITION", edition);
  vi.resetModules();
  const { isPlatformSignupDisabled } = await import("./self-signup.server");
  return isPlatformSignupDisabled();
}

function settings(body: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify(body), { status })
  );
}

// The first import transforms @carbon/utils and @carbon/logger from scratch,
// which takes seconds on a busy CI runner. Load them once here, outside every
// test's timeout; each test still imports a fresh copy of the module.
beforeAll(async () => {
  await import("./self-signup.server");
}, 30_000);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("isPlatformSignupDisabled", () => {
  it("follows the instance setting on Enterprise", async () => {
    settings({ disable_signup: true });
    expect(await signupDisabled("enterprise")).toBe(true);
    settings({ disable_signup: false });
    expect(await signupDisabled("enterprise")).toBe(false);
  });

  it("treats sign-ups as off on Enterprise when the setting can't be read", async () => {
    settings({ message: "upstream unavailable" }, 503);
    expect(await signupDisabled("enterprise")).toBe(true);
    settings({ message: "no setting" });
    expect(await signupDisabled("enterprise")).toBe(true);
    vi.stubGlobal("fetch", async () => {
      throw new Error("connection refused");
    });
    expect(await signupDisabled("enterprise")).toBe(true);
  });

  it("keeps sign-ups allowed on Community when the setting can't be read", async () => {
    settings({ message: "upstream unavailable" }, 503);
    expect(await signupDisabled("community")).toBe(false);
  });
});
