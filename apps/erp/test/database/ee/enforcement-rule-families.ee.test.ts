// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Runs against the local stack; skipped without one. Storage and sales rules
// share `enforcementRule` and its item pins, so only the reads' own filters
// keep one family, and one company, out of the other's.

import type { Database } from "@carbon/database";
import { sql } from "kysely";
import { expect } from "vitest";
import { getActiveSalesRulesForItems } from "@packages/ee/src/rules/sales/service";
import { getActiveRulesForTargets } from "@packages/ee/src/rules/storage/service";
import { alwaysPostFixture, type Fixture, USER } from "../fixtures/always-post";
import { postgrestTest } from "../fixtures/local-supabase";

type Family = Database["public"]["Enums"]["enforcementRuleFamily"];

/** An active rule of a family; `key` is its id, the same in both companies. */
async function addRule(
  f: Fixture,
  key: string,
  family: Family,
  rest: { active?: boolean; targetType?: "item" | "workCenter" } = {}
) {
  await f.db
    .insertInto("enforcementRule")
    .values({
      id: key,
      companyId: f.companyId,
      family,
      name: key,
      message: "Blocked",
      severity: "error",
      conditionAst: JSON.stringify({ kind: "all", conditions: [] }),
      surfaces:
        family === "sales"
          ? sql`ARRAY['quoteLine']::"enforcementRuleSurface"[]`
          : sql`ARRAY['receipt']::"enforcementRuleSurface"[]`,
      targetType: rest.targetType ?? "item",
      active: rest.active ?? true,
      createdBy: USER
    } as never)
    .execute();
}

const pin = (f: Fixture, itemId: string, ruleId: string) =>
  f.db
    .insertInto("enforcementRuleItemAssignment")
    .values({ itemId, ruleId, companyId: f.companyId, createdBy: USER })
    .execute();

/** Our item with an active rule of each family pinned, beside rules that must
 *  stay out: inactive ones, a work center rule, and another company's, which
 *  has active rules under our ids and pins one of them to our item. */
async function withRules(
  run: (args: {
    ours: Fixture;
    id: (key: string) => string;
  }) => Promise<void>
) {
  const [ours, theirs] = await Promise.all([
    alwaysPostFixture(),
    alwaysPostFixture()
  ]);
  const id = (key: string) => `${ours.prefix}-${key}`;
  try {
    for (const family of ["sales", "storage"] as const) {
      await addRule(ours, id(family), family);
      await addRule(ours, id(`${family}-unpinned`), family);
      await addRule(ours, id(`${family}-off`), family, { active: false });
      for (const key of [family, `${family}-off`]) {
        await pin(ours, ours.partId, id(key));
      }
      await addRule(theirs, id(`${family}-unpinned`), family);
      await addRule(theirs, id(`${family}-off`), family);
      await addRule(theirs, id(`${family}-theirs`), family);
      await pin(theirs, ours.partId, id(`${family}-unpinned`));
      await pin(theirs, ours.partId, id(`${family}-theirs`));
    }
    await addRule(ours, id("storage-work-center"), "storage", {
      targetType: "workCenter"
    });
    await pin(ours, ours.partId, id("storage-work-center"));

    await run({ ours, id });
  } finally {
    await ours.cleanup();
    await theirs.cleanup();
  }
}

postgrestTest(
  "the sales evaluator reads this company's active sales rules and their pins only",
  (client) =>
    withRules(async ({ ours, id }) => {
      const { rules, assignmentsByItemId, error } =
        await getActiveSalesRulesForItems(client, ours.companyId, [
          ours.partId
        ]);

      expect(error).toBeNull();
      expect(rules.map((rule) => rule.id).sort()).toEqual([
        id("sales"),
        id("sales-unpinned")
      ]);
      expect(assignmentsByItemId).toEqual(
        new Map([[ours.partId, new Set([id("sales")])]])
      );
    })
);

postgrestTest(
  "the storage evaluator reads this company's active storage rules and their pins only",
  (client) =>
    withRules(async ({ ours, id }) => {
      const { data, broadcasts, error } = await getActiveRulesForTargets(
        client,
        {
          targetType: "item",
          targetIds: [ours.partId],
          companyId: ours.companyId
        }
      );

      expect(error).toBeNull();
      expect(broadcasts.map((rule) => rule.id).sort()).toEqual([
        id("storage"),
        id("storage-unpinned")
      ]);
      expect([...data.keys()]).toEqual([ours.partId]);
      expect(data.get(ours.partId)?.map((rule) => rule.id)).toEqual([
        id("storage")
      ]);
    })
);
