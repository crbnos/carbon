// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Edition } from "@carbon/utils/types";
import { describe, expect, it, vi } from "vitest";
import { resolveBotProtection } from "./bot-protection.server";

// BotID's verdict comes from Vercel over its request context.
const checkBotId = vi.hoisted(() => vi.fn());
vi.mock("botid/server", () => ({ checkBotId }));

const turnstileKeys = {
  CLOUDFLARE_TURNSTILE_SITE_KEY: "site",
  CLOUDFLARE_TURNSTILE_SECRET_KEY: "secret"
};

type Env = Parameters<typeof resolveBotProtection>[0];
const base = (overrides: Partial<Env> = {}): Env => ({
  CarbonEdition: Edition.Community,
  IS_VERCEL: false,
  ...overrides
});

const BOTID = { provider: "botid" };
const TURNSTILE = { provider: "turnstile", siteKey: "site" };
const cloudOnVercel = { CarbonEdition: Edition.Cloud, IS_VERCEL: true };

describe("resolveBotProtection", () => {
  it.each<[string, Partial<Env>, unknown]>([
    [
      "BotID for Cloud on Vercel, even with Turnstile keys set",
      { ...cloudOnVercel, ...turnstileKeys },
      BOTID
    ],
    [
      "Turnstile for Cloud off Vercel when both keys are set",
      { CarbonEdition: Edition.Cloud, ...turnstileKeys },
      TURNSTILE
    ],
    [
      "Turnstile on Vercel when the edition is not Cloud",
      { IS_VERCEL: true, ...turnstileKeys },
      TURNSTILE
    ],
    [
      "no check with only a site key",
      { CLOUDFLARE_TURNSTILE_SITE_KEY: "site" },
      null
    ],
    ["no check with nothing set", {}, null],
    [
      "the default for an empty choice",
      { BOT_PROTECTION: "", ...turnstileKeys },
      TURNSTILE
    ],
    [
      "no check when turned off, though Turnstile keys are set",
      { BOT_PROTECTION: "none", ...turnstileKeys },
      null
    ],
    [
      "BotID when chosen, though Turnstile keys are set for GoTrue",
      { BOT_PROTECTION: "botid", IS_VERCEL: true, ...turnstileKeys },
      BOTID
    ],
    [
      "Turnstile when chosen on Vercel Cloud",
      { BOT_PROTECTION: "turnstile", ...cloudOnVercel, ...turnstileKeys },
      TURNSTILE
    ]
  ])("picks %s", (_, overrides, expected) => {
    expect(resolveBotProtection(base(overrides))).toEqual(expected);
  });

  it.each<[string, Partial<Env>]>([
    ["botid off Vercel", { BOT_PROTECTION: "botid" }],
    ["turnstile without keys", { BOT_PROTECTION: "turnstile" }],
    ["an unknown value", { BOT_PROTECTION: "hcaptcha" }]
  ])("refuses to boot with %s", (_, overrides) => {
    expect(() => resolveBotProtection(base(overrides))).toThrow(
      /BOT_PROTECTION/
    );
  });
});
