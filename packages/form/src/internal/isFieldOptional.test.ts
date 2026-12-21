// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { isFieldOptional } from "./isFieldOptional";

// Pins the schema walk that drives each field's required/optional marker.
// The zfd cases matter most: a zfd wrapper is pipe(in: transform, out: schema),
// and walking into the bare transform used to report every optional zfd field
// as required.

describe("isFieldOptional", () => {
  it("sees through zfd preprocess pipes to the real schema", () => {
    const schema = z.object({
      id: zfd.text(z.string().optional()),
      name: zfd.text(z.string().min(1)),
      qty: zfd.numeric(z.number().min(0)),
      active: zfd.checkbox()
    });
    expect(isFieldOptional(schema, "id")).toBe(true);
    expect(isFieldOptional(schema, "name")).toBe(false);
    expect(isFieldOptional(schema, "qty")).toBe(false);
    expect(isFieldOptional(schema, "active")).toBe(true);
  });

  it("an optional parent makes every child optional", () => {
    const schema = z.object({
      address: z.object({ city: z.string() }).optional()
    });
    expect(isFieldOptional(schema, "address.city")).toBe(true);
  });

  it("resolves record values and returns undefined for unknown fields", () => {
    const schema = z.object({
      amounts: z.record(z.string(), z.number().optional())
    });
    expect(isFieldOptional(schema, "amounts.anything")).toBe(true);
    expect(isFieldOptional(schema, "nope")).toBeUndefined();
    expect(isFieldOptional(undefined, "x")).toBeUndefined();
  });
});
