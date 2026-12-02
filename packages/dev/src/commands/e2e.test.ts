// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { e2eEnv, isE2eEnv } from "./e2e.js";

it("knows its own .env.local, and takes any other for a stack's", () => {
  const jwt = { secret: "s", anonKey: "a", serviceKey: "k" };
  expect(isE2eEnv(e2eEnv(jwt))).toBe(true);
  expect(isE2eEnv("SUPABASE_DB_URL=postgresql://127.0.0.1:54322/wt_a\n")).toBe(
    false
  );
  expect(isE2eEnv("")).toBe(false);
});
