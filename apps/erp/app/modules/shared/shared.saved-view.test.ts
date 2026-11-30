// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { filteringSupabase } from "@e2e/helpers/filtering-supabase-fake";
import { testContext } from "@e2e/helpers/test-context";
import { describe, expect, it } from "vitest";
import { upsertSavedView } from "~/modules/shared/shared.server";

function saveView(id?: string) {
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
      columnVisibility: { createdBy: false, updatedBy: true, name: true }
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
      expect((await result).error).toBeNull();
      expect(writes).toHaveLength(1);
      expect(writes[0]!.value.columnVisibility).toEqual({
        createdBy: false,
        updatedBy: true,
        name: true
      });
    }
  );
});
