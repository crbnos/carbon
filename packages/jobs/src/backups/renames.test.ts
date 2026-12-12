// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, describe, expect, it } from "vitest";
import { applyTableRenames, TABLE_RENAMES } from "./renames";

const catalog = (...names: string[]) => ({
  tables: names.map((name) => ({ name }))
});

const backup = (tables: Record<string, number>) => ({
  manifest: {
    tables: Object.entries(tables).map(([name, rows]) => ({
      name,
      rows,
      columns: ["id", "companyId"]
    }))
  },
  data: Object.fromEntries(
    Object.entries(tables).map(([name, rows]) => [
      name,
      Array.from({ length: rows }, (_, i) => ({ id: `${name}-${i}` }))
    ])
  )
});

const names = (b: ReturnType<typeof applyTableRenames>) => ({
  manifest: b.manifest.tables.map((t) => t.name).sort(),
  data: Object.keys(b.data).sort()
});

// TABLE_RENAMES is a live constant the whole repo shares; mutate and restore.
// Restore its real entries, not an empty map: test files share workers, and
// schema.test.ts reads the real ones.
const realRenames = { ...TABLE_RENAMES };
const withRenames = (entries: Record<string, string | null>) => {
  Object.assign(TABLE_RENAMES, entries);
};
afterEach(() => {
  for (const k of Object.keys(TABLE_RENAMES)) delete TABLE_RENAMES[k];
  Object.assign(TABLE_RENAMES, realRenames);
});

describe("applyTableRenames", () => {
  it("drops a table mapped to null, rows and all", () => {
    withRenames({ oldFeature: null });
    const out = applyTableRenames(
      catalog("job"),
      backup({ job: 1, oldFeature: 5 })
    );
    expect(names(out)).toEqual({ manifest: ["job"], data: ["job"] });
  });

  it("leaves an UNMAPPED missing table in place so the gate refuses it", () => {
    const out = applyTableRenames(
      catalog("job"),
      backup({ job: 1, vanished: 2 })
    );
    expect(names(out)).toEqual({
      manifest: ["job", "vanished"],
      data: ["job", "vanished"]
    });
  });

  it("leaves it in place when the mapping points at a table that is also gone", () => {
    withRenames({ a: "b" });
    const out = applyTableRenames(catalog("job"), backup({ a: 1 }));
    expect(names(out)).toEqual({ manifest: ["a"], data: ["a"] });
  });

  it("reads a mid-cycle backup (taken while the table was B) back into A", () => {
    withRenames({ a: "b", b: "a" });
    const out = applyTableRenames(catalog("a"), backup({ b: 4 }));
    expect(names(out)).toEqual({ manifest: ["a"], data: ["a"] });
    expect(out.data.a).toHaveLength(4);
  });

  it("renames a column on a table that kept its name", () => {
    const input = {
      manifest: {
        tables: [
          { name: "supplierPart", rows: 1, columns: ["id", "unitPrice"] }
        ]
      },
      data: { supplierPart: [{ id: "sp", unitPrice: 4.25 }] }
    };
    const out = applyTableRenames(catalog("supplierPart"), input);
    expect(out.manifest.tables[0]!.columns).toEqual([
      "id",
      "supplierUnitPrice"
    ]);
    expect(out.data.supplierPart).toEqual([
      { id: "sp", supplierUnitPrice: 4.25 }
    ]);
    expect(input.data.supplierPart[0]).toHaveProperty("unitPrice");
  });

  it("does not mutate the backup it was given", () => {
    withRenames({ quoteLine: "quotationLine" });
    const input = backup({ quoteLine: 1 });
    applyTableRenames(catalog("quotationLine"), input);
    expect(Object.keys(input.data)).toEqual(["quoteLine"]);
    expect(input.manifest.tables[0]!.name).toBe("quoteLine");
  });
});
