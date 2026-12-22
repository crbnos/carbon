// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  dimensionValueMappingChangesRefinement,
  dimensionValueMappingUpsertValidator,
  taxCodeMappingChangesRefinement,
  taxCodeMappingUpsertValidator
} from "./settings.models";
import {
  dimensionValueRowChanges,
  taxCodeRowChanges
} from "./ui/Integrations/mapping-changes";

const messages = (result: { success: boolean; error?: z.ZodError }) =>
  result.success ? [] : result.error!.issues.map((issue) => issue.message);

// A row's save is judged against the values the row loaded with, never the
// live mappings: a rate mapped by Match by rate or another person after the
// row loaded still reads as empty in it, and must not be cleared.
describe("a Tax Rates row's save", () => {
  it("leaves a rate the row loaded empty alone when another is chosen", () => {
    expect(
      taxCodeRowChanges({ taxCodeId: "t1", purchaseExternalId: "qb-9" })
    ).toEqual({
      mappings: [
        { taxCodeId: "t1", direction: "purchase", externalId: "qb-9" }
      ],
      clear: []
    });
  });

  it("clears an emptied rate as the rate it loaded, and sends the kept one nowhere", () => {
    expect(
      taxCodeRowChanges({
        taxCodeId: "t1",
        salesLoadedExternalId: "qb-7",
        purchaseExternalId: "qb-9",
        purchaseLoadedExternalId: "qb-9"
      })
    ).toEqual({
      mappings: [],
      clear: [{ taxCodeId: "t1", direction: "sales", externalId: "qb-7" }]
    });
  });

  it("maps a rate changed from the one it loaded", () => {
    expect(
      taxCodeRowChanges({
        taxCodeId: "t1",
        salesExternalId: "qb-8",
        salesLoadedExternalId: "qb-7"
      })
    ).toEqual({
      mappings: [{ taxCodeId: "t1", direction: "sales", externalId: "qb-8" }],
      clear: []
    });
  });

  it.each([
    [
      "a mapped row",
      { salesExternalId: "qb-7", salesLoadedExternalId: "qb-7" },
      "No change to save"
    ],
    ["an unmapped row", {}, "Select a sales or purchase rate"]
  ])("refuses %s saved as it loaded", (_, rates, message) => {
    const result = taxCodeMappingUpsertValidator.safeParse({
      intent: "upsert-tax-code-mapping",
      taxCodeId: "t1",
      ...rates
    });
    expect(messages(result)).toEqual([message]);
  });
});

describe("a Dimensions row's save", () => {
  const row = { dimensionId: "d1", valueId: "v1" };

  it("clears an emptied value as the provider value it loaded", () => {
    expect(
      dimensionValueRowChanges({ ...row, loadedExternalId: "class-3" })
    ).toEqual({
      mappings: [],
      clear: [{ ...row, externalId: "class-3" }]
    });
  });

  it("maps a value chosen in place of the one it loaded", () => {
    expect(
      dimensionValueRowChanges({
        ...row,
        externalId: "class-4",
        externalName: "West",
        loadedExternalId: "class-3"
      })
    ).toEqual({
      mappings: [{ ...row, externalId: "class-4", externalName: "West" }],
      clear: []
    });
  });

  it.each([
    [
      "a mapped row",
      { externalId: "class-3", loadedExternalId: "class-3" },
      "No change to save"
    ],
    ["an unmapped row", {}, "Provider value is required"]
  ])("refuses %s saved as it loaded", (_, values, message) => {
    const result = dimensionValueMappingUpsertValidator.safeParse({
      intent: "upsert-dimension-value-mapping",
      ...row,
      ...values
    });
    expect(messages(result)).toEqual([message]);
  });
});

const tax = z
  .object({
    mappings: z.array(
      z.object({ taxCodeId: z.string(), direction: z.string() })
    ),
    clear: z.array(z.object({ taxCodeId: z.string(), direction: z.string() }))
  })
  .superRefine(taxCodeMappingChangesRefinement);

const dimension = z
  .object({
    mappings: z.array(
      z.object({ dimensionId: z.string(), valueId: z.string() })
    ),
    clear: z.array(z.object({ dimensionId: z.string(), valueId: z.string() }))
  })
  .superRefine(dimensionValueMappingChangesRefinement);

describe("a tax code or dimension value mapping save", () => {
  it.each([
    [
      "tax",
      () => tax.safeParse({ mappings: [], clear: [] }),
      "No tax code mappings to save"
    ],
    [
      "dimension",
      () => dimension.safeParse({ mappings: [], clear: [] }),
      "No dimension value mappings to save"
    ]
  ])("refuses a %s save that sets and clears nothing", (_, parse, message) => {
    expect(messages(parse())).toEqual([message]);
  });

  it("refuses to map and clear one tax code rate in the same save", () => {
    const rate = { taxCodeId: "t1", direction: "sales" };
    expect(
      messages(tax.safeParse({ mappings: [rate], clear: [rate] }))
    ).toEqual([
      "A tax code rate cannot be mapped and cleared in the same save"
    ]);
  });

  it("maps one direction of a tax code and clears the other", () => {
    expect(
      tax.safeParse({
        mappings: [{ taxCodeId: "t1", direction: "sales" }],
        clear: [{ taxCodeId: "t1", direction: "purchase" }]
      }).success
    ).toBe(true);
  });

  it("refuses to map and clear one dimension value in the same save", () => {
    const value = { dimensionId: "d1", valueId: "v1" };
    expect(
      messages(dimension.safeParse({ mappings: [value], clear: [value] }))
    ).toEqual([
      "A dimension value cannot be mapped and cleared in the same save"
    ]);
  });
});
