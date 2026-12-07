// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { itemReorderingPolicies } from "../items/items.models";
import {
  columnMappingsFromHeaders,
  csvImportTables,
  enumDefault,
  fieldMappings,
  importSchemas,
  parseCsvHeader
} from "./shared.models";
import { importCsvInput } from "./shared.service";

// The import route builds `columnMappings` from `validator(importSchemas[table]
// .extend({...})).validate(formData)`, and a zod object strips keys it does not
// declare. So a field the wizard offers but the schema omits is mapped by the
// user, submitted, and silently dropped before the server function ever sees it —
// which is how every CSV-imported item landed at revision "0" while the wizard
// marked the Revision column required.
//
// Only this direction is asserted. A schema key with no `fieldMappings` entry is
// inert (nothing submits it), whereas a `fieldMappings` entry with no schema key
// loses data.
describe("importSchemas covers every mappable field", () => {
  const tables = Object.keys(fieldMappings) as (keyof typeof fieldMappings)[];

  it.each(tables)("%s", (table) => {
    const mappable = Object.keys(fieldMappings[table]);
    const declared = new Set(Object.keys(importSchemas[table].shape));
    const dropped = mappable.filter((field) => !declared.has(field));

    expect(dropped).toEqual([]);
  });
});

// A name that is not a field of its table hides that wizard step for good.
describe("askWhenMapped names a field of its own table", () => {
  const tables = Object.keys(fieldMappings) as (keyof typeof fieldMappings)[];

  it.each(tables)("%s", (table) => {
    const fields = fieldMappings[table] as Record<
      string,
      { enumData?: { askWhenMapped?: string } }
    >;
    const unknown = Object.values(fields)
      .map((field) => field.enumData?.askWhenMapped)
      .filter((name): name is string => !!name && !(name in fields));

    expect(unknown).toEqual([]);
  });
});

describe("item revision survives route validation", () => {
  const itemTables = [
    "part",
    "tool",
    "fixture",
    "consumable",
    "material"
  ] as const;

  it.each(itemTables)("%s keeps the mapped Revision column", (table) => {
    const parsed = importSchemas[table].parse({
      id: "EXT-1",
      readableId: "PN-1",
      revision: "B",
      name: "Widget"
    });

    expect(parsed).toHaveProperty("revision", "B");
  });
});

describe("CSV text import", () => {
  // A table added on one side only would either be refused by the importer or
  // never offered over MCP. Journal entries are written outside the import's
  // transaction, so a dry run could not roll them back: they are not offered.
  it("offers exactly the tables importCsvTable accepts", () => {
    expect([...csvImportTables].sort()).toEqual(
      importCsvInput.shape.table.options
        .filter((table) => table !== "journalEntry")
        .sort()
    );
  });

  it("describes every table it offers", () => {
    for (const table of csvImportTables) {
      expect(fieldMappings, table).toHaveProperty(table);
    }
  });

  // `country` is readable only by a signed-in user, so an API key's client
  // reads it as empty and every Country cell would be refused. A reference
  // field's options are read with the system client instead.
  it("reads countries as reference data", () => {
    const countryFields = Object.entries(fieldMappings).flatMap(
      ([table, fields]) =>
        "countryCode" in fields
          ? [[table, fields.countryCode as { enumData?: object }] as const]
          : []
    );
    expect(countryFields.length).toBeGreaterThan(0);
    for (const [table, field] of countryFields) {
      expect(field.enumData, table).toMatchObject({ reference: true });
    }
  });

  it("reads a header row, quotes and all", () => {
    expect(parseCsvHeader("id,readableId,name\nP-1,P-1,Frame")).toEqual([
      "id",
      "readableId",
      "name"
    ]);
    expect(
      parseCsvHeader('﻿"Part Number", "Description, long" ,"Say ""hi"""\r\nx')
    ).toEqual(["Part Number", "Description, long", 'Say "hi"']);
    expect(parseCsvHeader("id,,name")).toEqual(["id", "name"]);
  });

  it("maps headers by field key or label and reports the rest", () => {
    expect(
      columnMappingsFromHeaders("part", [
        "id",
        "part number",
        "Description",
        "Colour"
      ])
    ).toEqual({
      columnMappings: {
        id: "id",
        readableId: "part number",
        name: "Description"
      },
      unknownHeaders: ["Colour"],
      ambiguousHeaders: {}
    });
  });

  it("refuses a label two fields share and names their keys", () => {
    expect(
      columnMappingsFromHeaders("partWithMethod", [
        "Unit Cost",
        "operationUnitCost",
        "Lead Time (Days)"
      ])
    ).toEqual({
      columnMappings: {
        operationUnitCost: "operationUnitCost",
        leadTime: "Lead Time (Days)"
      },
      unknownHeaders: [],
      ambiguousHeaders: { "Unit Cost": ["unitCost", "operationUnitCost"] }
    });
  });
});

// The wizard sends an enum field's default for every blank or missing cell, so
// a default the importer rejects fails every such row. The Default Method
// defaults read "Make" after the method types were renamed to "Make to Order"
// and its siblings, and every part imported without that column failed.
describe("item planning import", () => {
  // The models restate the planning form's policies to avoid importing the
  // items module; this keeps the copy honest.
  it("offers the planning form's reordering policies", () => {
    expect(
      fieldMappings.itemPlanning.reorderingPolicy.enumData.options
    ).toEqual(itemReorderingPolicies);
  });
});

describe("enum defaults", () => {
  const tables = Object.keys(fieldMappings) as (keyof typeof fieldMappings)[];

  it.each(tables)("%s offers only defaults among its options", (table) => {
    const invalid = Object.entries(
      fieldMappings[table] as Record<
        string,
        {
          type: string;
          enumData?: { options?: readonly string[]; default?: string };
        }
      >
    ).filter(
      ([, field]) =>
        field.type === "enum" &&
        // An empty default means "leave the cell blank".
        Boolean(field.enumData?.default) &&
        enumDefault(field.enumData) === undefined
    );

    expect(invalid.map(([key]) => key)).toEqual([]);
  });

  it("drops a default that is not one of the options", () => {
    expect(enumDefault({ options: ["A", "B"], default: "C" })).toBeUndefined();
    expect(enumDefault({ options: ["A", "B"], default: "B" })).toBe("B");
    expect(enumDefault({ default: "EA" })).toBe("EA");
  });
});
