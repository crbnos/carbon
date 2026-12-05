// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expectOk, expectRefusal } from "@carbon/testing/result";
import { filteringSupabase } from "@tests/helpers/filtering-supabase-fake";
import { testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import { upsertSavedView } from "~/modules/shared/shared.server";

function saveView(
  id?: string,
  columnVisibility: Record<string, unknown> = {
    createdBy: false,
    updatedBy: true,
    name: true
  }
) {
  const { client, writes } = filteringSupabase({
    tableView: id
      ? [{ id, companyId: "company-1", createdBy: "user-0", sortOrder: 1 }]
      : []
  });
  const ctx = testContext({ caller: client });
  return {
    writes,
    result: upsertSavedView(ctx, {
      id,
      name: "Audit columns",
      table: "part",
      type: "Private",
      columnVisibility: columnVisibility as Record<string, boolean>
    })
  };
}

describe("upsertSavedView", () => {
  // Column ids that match audit field names must not be stamped with the user id.
  it.each([
    ["creates", undefined],
    ["updates", "view-1"]
  ])(
    "%s a view keeping its createdBy/updatedBy column visibility",
    async (_, id) => {
      const { writes, result } = saveView(id);
      expectOk(await result);
      expect(writes).toHaveLength(1);
      expect(writes[0]!.value.columnVisibility).toEqual({
        createdBy: false,
        updatedBy: true,
        name: true
      });
    }
  );

  // The service stores visibility as sent, so a value that is not a boolean is refused.
  it("refuses a column visibility that is not a boolean", async () => {
    const { writes, result } = saveView(undefined, { name: "user-1" });
    expect(expectRefusal(await result).category).toBe("validation");
    expect(writes).toEqual([]);
  });
});
