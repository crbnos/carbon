// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, test } from "vitest";
import { assertOnlyPolicies } from "./sync";

describe("assertOnlyPolicies: rendered SQL can only create policies on its own table", () => {
  const policy = (t: string) =>
    `CREATE POLICY "SELECT" ON ${t} FOR SELECT USING (true);`;

  test("accepts policies on the target", async () => {
    await expect(
      assertOnlyPolicies(policy(`"public"."note"`), "public", "note")
    ).resolves.toBeUndefined();
  });

  test("rejects a policy on another table", async () => {
    await expect(
      assertOnlyPolicies(policy(`"public"."item"`), "public", "note")
    ).rejects.toThrow();
  });
});
