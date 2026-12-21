// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { noDefaultOnEffects } from "./no-default-on-effects";

describe("no-default-on-effects", () => {
  it.each([
    "z.string().transform(Number).default(5)",
    'z.preprocess((s) => String(s).trim(), z.string()).default(" padded ")',
    // How oxfmt breaks a preprocess: the text check that came before this rule
    // read `z.preprocess(` on one line and missed it.
    "z\n  .preprocess((v) => v, z.boolean())\n  .default(false)",
    "z.string().pipe(z.coerce.number()).default(1)",
    // The default is returned as it is, so the shape's transform never runs.
    "z.object({ a: z.string().transform(Number) }).default({ a: 1 })",
    "z.string().transform(Number)\n  // explain the default\n  .default(5)"
  ])("flags %s", (schema) => {
    expect(snippets(noDefaultOnEffects, `const v = ${schema};`)).toEqual([
      "default"
    ]);
  });

  it("reports the line of the .default", () => {
    expect(
      findings(
        noDefaultOnEffects,
        `const v = z
  .object({ a: z.string() })
  .refine((d) => d.a.length > 0)
  .default({ a: 'x' });`
      ).map(({ line }) => line)
    ).toEqual([4]);
  });

  it("accepts a default with no effect before it, and .prefault()", () => {
    expect(
      snippets(
        noDefaultOnEffects,
        `const a = z.string().default("x");
const b = z.record(z.string(), z.number().min(0)).default({});
const c = z.coerce.boolean().default(false);
const d = z.enum(values).default("Draft");
const e = z.string().transform(Number).prefault("5");
const f = z.string().default("5").transform(Number);`
      )
    ).toEqual([]);
  });
});
