// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, test } from "vitest";
import { company, type Manifest, parent, render } from "./rules";

const key = (permission: string) =>
  `get_companies_with_employee_permission('${permission}')`;

// "kanban" is owned by one page, Kanbans.
describe("render", () => {
  test("parent: an action is the parent table's, through the FK", () => {
    const sql = render(
      parent("pickingListLine", "pickingListLineId"),
      "pickingListLineTrackedEntity"
    );
    expect(sql).toContain(
      `CREATE POLICY "INSERT" ON "public"."pickingListLineTrackedEntity" FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM "public"."pickingListLine" p WHERE "p"."id" = "pickingListLineTrackedEntity"."pickingListLineId" AND "p"."companyId" = ANY ((SELECT ${key("inventory.pickingLists_create")})::text[])));`
    );
  });

  test("predicate values are inlined as literals, never bind parameters", () => {
    const sql = render(
      company<"journal">({
        where: {
          update: (eb) => eb("status", "in", ["Draft", "O'Brien"] as never)
        }
      }),
      "kanban"
    );
    expect(sql).toContain(`"status" in ('Draft', 'O''Brien')`);
    expect(sql).not.toMatch(/\$\d/);
  });
});

// Type-level: these must not compile.
// @ts-expect-error a module key: name an action or a page key
company({ read: "parts_view" });
// @ts-expect-error not a permission
company({ read: "parts.parts_edit" });
// @ts-expect-error not a table
parent("itm", "itemId");
// Typed from the manifest key alone — no table named twice.
const typed: Manifest = {
  itemCost: parent("item", "itemId"),
  journal: company({
    where: { update: (eb) => eb("status", "in", ["Draft", "Posted"]) }
  })
};
const untyped: Manifest = {
  // @ts-expect-error not a column of itemCost
  itemCost: parent("item", "itmId"),
  journal: company({
    // @ts-expect-error not a column of journal
    where: { update: (eb) => eb("staus", "=", "Draft") }
  })
};
void typed;
void untyped;
company<"journal">({
  // @ts-expect-error not a journalEntryStatus value
  where: { update: (eb) => eb("status", "=", "Drafted") }
});
