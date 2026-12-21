// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, expectTypeOf, it } from "vitest";
import { isJson, toJson, toJsonColumns } from "./json.ts";

// The driver sends a string parameter as raw text and an array as a Postgres
// array literal, so a JSON column only round-trips object values.
// `toJson` must hand the driver valid JSON TEXT for every shape a json/jsonb
// column can legitimately hold — that is the whole contract.

// toJsonColumns is what a document copy (quoteToQuote's per-line copy in
// get-method/index.ts) runs a source row through before spreading it into a
// Kysely insert. This pins the exact regression: a quoteLine whose
// jsonb columns were ever written as a bare string/array (legacy data, or an
// API path typed `z.any()`) must still copy cleanly instead of failing the
// whole quote duplication with "invalid input syntax for type json".
it("toJson: a value that cannot be null encodes to a string a NOT NULL column accepts", () => {
  expectTypeOf(toJson({ a: 1 })).toEqualTypeOf<string>();
  expectTypeOf(toJson(null)).toEqualTypeOf<null>();
  expectTypeOf(toJson({ a: 1 } as { a: number } | null)).toEqualTypeOf<
    string | null
  >();
  expectTypeOf(toJson({} as unknown)).toEqualTypeOf<
    string | null | undefined
  >();
});

it("toJsonColumns: serialises only the named columns, leaving the rest of the row untouched", () => {
  const line = {
    id: "qtl_1",
    quoteId: "qt_1",
    description: "A widget",
    additionalCharges: ["legacy-array-instead-of-object"],
    configuration: "legacy-string-instead-of-object",
    customFields: { color: "red" },
    externalNotes: "a plain string note",
    internalNotes: null as unknown,
    priceTrace: [{ step: "Markup", source: "Rule: x", amount: 12.5 }]
  };

  const result = toJsonColumns(line, [
    "additionalCharges",
    "configuration",
    "customFields",
    "externalNotes",
    "internalNotes",
    "priceTrace"
  ] as const);

  // Every named column comes back as valid JSON TEXT, regardless of the
  // shape it was stored in — an array, a bare string, an object, or null.
  expect(result.additionalCharges).toEqual(
    '["legacy-array-instead-of-object"]'
  );
  expect(result.configuration).toEqual('"legacy-string-instead-of-object"');
  expect(result.customFields).toEqual('{"color":"red"}');
  expect(result.externalNotes).toEqual('"a plain string note"');
  expect(result.internalNotes).toEqual(null);
  expect(JSON.parse(result.priceTrace as string)).toEqual(line.priceTrace);

  // Columns not named in the list are untouched by the call, so spreading
  // `{ ...line, ...toJsonColumns(line, [...]) }` only overrides what's named.
  expect("id" in result).toEqual(false);
  expect("description" in result).toEqual(false);
});

it("isJson: accepts what a jsonb column stores, an undefined member included, and nothing else", () => {
  expect(isJson({ a: [1, "b", true, null], c: { d: undefined } })).toBe(true);
  expect(isJson("text")).toBe(true);
  expect(isJson(undefined)).toBe(false);
  expect(isJson([undefined])).toBe(false);
  expect(isJson({ a: () => 1 })).toBe(false);
  expect(isJson({ a: 1n })).toBe(false);
});
