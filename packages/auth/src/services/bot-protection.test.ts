// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Edition } from "@carbon/utils/types";
import { afterEach, describe, expect, it, vi } from "vitest";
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
const BLOCKED = "Bot verification failed. Please try again.";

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

describe("verifyBotProtection", () => {
  // Which check guards login is decided once, at import.
  async function verifyWith(env: Record<string, string>) {
    // A local server runs on Cloudflare's test keys, whatever is set.
    const deployed = { APP_ENV: "production", ...env };
    for (const [name, value] of Object.entries(deployed)) {
      vi.stubEnv(name, value);
    }
    vi.resetModules();
    return (await import("./bot-protection.server")).verifyBotProtection;
  }
  const onTurnstile = () =>
    verifyWith({ BOT_PROTECTION: "turnstile", ...turnstileKeys });
  const onBotId = () => verifyWith({ BOT_PROTECTION: "botid", VERCEL: "1" });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    checkBotId.mockReset();
  });

  it("passes everyone when the check is off", async () => {
    const verify = await verifyWith({ BOT_PROTECTION: "none" });
    expect(await verify({ ip: "1.2.3.4" })).toBeNull();
  });

  it("blocks a Turnstile login that posted no token, without asking siteverify", async () => {
    const verify = await onTurnstile();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await verify({ ip: "1.2.3.4" })).toBe(BLOCKED);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["passes a token siteverify accepts", true],
    ["blocks a token siteverify refuses", false]
  ])("%s", async (_, success) => {
    const verify = await onTurnstile();
    let asked: unknown;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      asked = Object.fromEntries(init.body as URLSearchParams);
      return Response.json({ success });
    });
    const blocked = await verify({ token: "t", ip: "1.2.3.4" });
    expect(blocked === null).toBe(success);
    expect(asked).toEqual({
      secret: "secret",
      response: "t",
      remoteip: "1.2.3.4"
    });
  });

  it("fails closed when siteverify is unreachable", async () => {
    const verify = await onTurnstile();
    vi.stubGlobal("fetch", async () => {
      throw new Error("down");
    });
    expect(await verify({ token: "t", ip: "1.2.3.4" })).toBe(BLOCKED);
  });

  it("fails open when BotID itself throws", async () => {
    const verify = await onBotId();
    checkBotId.mockRejectedValue(new Error("no OIDC token"));
    expect(await verify({ ip: "1.2.3.4" })).toBeNull();
  });

  it.each([
    ["blocks what BotID calls a bot", true],
    ["passes what BotID calls a person", false]
  ])("%s", async (_, isBot) => {
    const verify = await onBotId();
    checkBotId.mockResolvedValue({ isBot });
    expect((await verify({ ip: "1.2.3.4" })) !== null).toBe(isBot);
  });
});
