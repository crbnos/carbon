// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { applyMutant, mutantsOf, reachable } from "./mutants";

const SOURCE = `export function isAdult(age: number) {
  return age >= 18;
}

export function label(names: string[]) {
  return names.filter(Boolean).join(", ");
}`;

describe("mutantsOf", () => {
  it("mutates only the declarations the test imports", () => {
    const mutants = mutantsOf("a.ts", SOURCE, new Set(["isAdult"]));
    const texts = mutants.map((m) => applyMutant(SOURCE, m));
    expect(texts.some((t) => t.includes("(age) < (18)"))).toBe(true);
    expect(texts.some((t) => t.includes("age >= 19"))).toBe(true);
    expect(
      texts.every((t) => t.includes('names.filter(Boolean).join(", ")'))
    ).toBe(true);
  });

  it("mutates the whole module for a namespace or default import", () => {
    const texts = mutantsOf("a.ts", SOURCE, null).map((m) =>
      applyMutant(SOURCE, m)
    );
    expect(texts.some((t) => t.includes("return names.join"))).toBe(true);
    expect(texts.some((t) => t.includes('.join("")'))).toBe(true);
  });

  it("makes a function that returns a comparison answer true, then false", () => {
    const source = `export function isAdult(age: number) {
  return (age >= 18 || !age) && age !== 99;
}
export const isEmpty = (s: string) => s.length === 0;
export function join(names: string[]) {
  return names.join(", ");
}`;
    const texts = mutantsOf("a.ts", source, null).map((m) =>
      applyMutant(source, m)
    );
    expect(texts.some((t) => t.includes("return true;"))).toBe(true);
    expect(texts.some((t) => t.includes("return false;"))).toBe(true);
    expect(texts.some((t) => t.includes("=> true;"))).toBe(true);
    expect(texts.some((t) => t.includes("=> false;"))).toBe(true);
    expect(
      texts.some((t) => /join\(names[^]*return (true|false);/.test(t))
    ).toBe(false);
  });

  it("gives each mutant an id that names its edit", () => {
    const ids = mutantsOf("a.ts", SOURCE, null).map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("mutantsOf and data tables", () => {
  it("leaves the literals of a top-level data table alone", () => {
    const source = `export const CODES = ["a", "b", "c"];
export function first(n: number) { return n > 0 ? CODES[0] : "none"; }`;
    const texts = mutantsOf("a.ts", source, null).map((m) =>
      applyMutant(source, m)
    );
    expect(
      texts.some((t) => t.includes('[ "", "b"') || t.includes('["", "b"'))
    ).toBe(false);
    expect(texts.some((t) => t.includes('CODES[0] : ""'))).toBe(true);
  });
});

describe("reachable", () => {
  it("follows the declarations a seed names, seeds first", () => {
    const source = `const RATE = 2;
function round(n: number) { return Math.round(n); }
export function total(n: number) { return round(n * RATE); }
export function unrelated() { return 1; }`;
    expect(reachable("a.ts", source, ["total"])).toEqual([
      "total",
      "round",
      "RATE"
    ]);
  });
});
