// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MaterialListItem, PartListItem } from "~/modules/items/types";
import { exportListRows, type ListRowsContext } from "./index.server";
import { materialsList, partsList } from "./items.server";

const names: Record<string, { id: string; name: string }[]> = {
  itemPostingGroup: [{ id: "ipg_1", name: "Fasteners" }],
  supplier: [
    { id: "sup_1", name: "Acme" },
    { id: "sup_2", name: "Globex" }
  ]
};

function context(): ListRowsContext {
  const client = {
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        in: (_column: string, ids: string[]) =>
          Promise.resolve({
            data: names[table]!.filter((row) => ids.includes(row.id)),
            error: null
          })
      };
      return query;
    }
  };
  return { client: client as never, companyId: "company_1", userId: "user_1" };
}

const fields = {
  id: "item_BYf6F9jopenSGUi4UONyXD",
  readableId: "PRT-001398",
  readableIdWithRevision: "PRT-001398.A",
  revision: "A",
  name: "Side Door Extrusion Lower",
  unitOfMeasureCode: "EA",
  itemPostingGroupId: "ipg_1",
  suppliers: ["sup_2", "sup_1"],
  tags: ["frame", "door"]
};
// The export reads only these fields; the rest of the view's columns are noise.
const part = fields as unknown as PartListItem;
const material = fields as unknown as MaterialListItem;

describe("item lists in the background CSV export", () => {
  it("writes a part's readable id, revision, name and unit, not the item id", async () => {
    const [row] = await exportListRows(partsList, [part], context());
    expect(row).toMatchObject({
      id: "PRT-001398",
      revision: "A",
      itemName: "Side Door Extrusion Lower",
      unitOfMeasure: "EA"
    });
  });

  it("writes the item group and supplier names for the ids a part holds", async () => {
    const [row] = await exportListRows(partsList, [part], context());
    expect(row).toMatchObject({
      itemPostingGroupId: "Fasteners",
      suppliers: "Globex, Acme",
      tags: "frame, door"
    });
  });

  it("writes revision 0 for a part with no revision", async () => {
    const [row] = await exportListRows(
      partsList,
      [{ ...part, revision: null }],
      context()
    );
    expect(row).toMatchObject({ revision: "0" });
  });

  it("writes the readable id with revision for the other item lists", async () => {
    const [row] = await exportListRows(materialsList, [material], context());
    expect(row).toMatchObject({
      id: "PRT-001398.A",
      itemName: "Side Door Extrusion Lower",
      suppliers: "Globex, Acme"
    });
  });
});
