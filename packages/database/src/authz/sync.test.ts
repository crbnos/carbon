// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, test } from "vitest";
import { custom } from "./rules";
import { assertOnlyPolicies } from "./sync";

describe("assertOnlyPolicies: rendered SQL can only create policies on its own table", () => {
  const policy = (t: string) =>
    `CREATE POLICY "SELECT" ON ${t} FOR SELECT USING (true);`;

  test("accepts policies on the target", async () => {
    await expect(
      assertOnlyPolicies(policy(`"public"."note"`), "public", "note")
    ).resolves.toBeUndefined();
  });

  test("rejects a smuggled statement", async () => {
    await expect(
      assertOnlyPolicies(
        `${policy(`"public"."note"`)} DROP TABLE item;`,
        "public",
        "note"
      )
    ).rejects.toThrow();
  });

  test("rejects a policy on another table", async () => {
    await expect(
      assertOnlyPolicies(policy(`"public"."item"`), "public", "note")
    ).rejects.toThrow();
  });

  test("a custom rule that tries it fails the whole sync, changing nothing", async () => {
    const evil = custom(
      "test",
      (t) => `${policy(t)} ALTER TABLE item DISABLE ROW LEVEL SECURITY;`
    );
    await expect(
      assertOnlyPolicies(
        evil.kind === "custom" ? evil.sql(`"public"."note"`) : "",
        "public",
        "note"
      )
    ).rejects.toThrow();
  });
});
