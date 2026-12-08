// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { testWeakAssertion } from "./test-weak-assertion";

const scanWeak = (contents: string) =>
  testWeakAssertion.scan(
    "apps/erp/app/modules/sales/pricing.test.ts",
    contents
  );
const snippets = (contents: string) => scanWeak(contents).map((v) => v.snippet);

describe("testWeakAssertion", () => {
  it("test-weak-assertion flags an existence check that is the only assertion on its value", () => {
    expect(
      scanWeak(`import { expect, it } from "vitest";
it("prices the order", () => {
  const order = priceOrder(lines);
  expect(order).toBeDefined();
});`)
    ).toEqual([
      {
        file: "apps/erp/app/modules/sales/pricing.test.ts",
        line: 4,
        snippet: "expect(order).toBeDefined()",
        message: expect.stringContaining("toEqual")
      }
    ]);
  });

  it.each([
    ["expect(row).toBeTruthy();", "expect(row).toBeTruthy()"],
    ["expect(row).not.toBeUndefined();", "expect(row).not.toBeUndefined()"],
    ["expect(row).not.toBeNull();", "expect(row).not.toBeNull()"],
    ["expect.soft(row).toBeDefined();", "expect.soft(row).toBeDefined()"],
    [
      "await expect(load()).resolves.toBeDefined();",
      "expect(load()).resolves.toBeDefined()"
    ]
  ])("flags %s alone in a case", (line, snippet) => {
    expect(snippets(`it("a", async () => {\n  ${line}\n});`)).toEqual([
      snippet
    ]);
  });

  it("accepts a weak check that guards an assertion on the same value", () => {
    expect(
      snippets(`it("a", () => {
  const order = priceOrder(lines);
  expect(order).toBeDefined();
  expect(order!.total).toBe(30);
  expect(row?.lines).not.toBeNull();
  expect(row?.lines[0]).toEqual({ qty: 1 });
  expect(result).toBeTruthy();
  expect(totalOf(result)).toBe(3);
});`)
    ).toEqual([]);
  });

  it("does not let an assertion in another case, or on another value, guard it", () => {
    expect(
      snippets(`it("a", () => {
  expect(order).toBeDefined();
  expect(orders.length).toBe(1);
});
it("b", () => {
  expect(order.total).toBe(30);
});`)
    ).toEqual(["expect(order).toBeDefined()"]);
  });

  it("accepts exact assertions of absence", () => {
    expect(
      snippets(`it("a", () => {
  expect(found).toBeUndefined();
  expect(found).toBeNull();
  expect(found).not.toBeDefined();
  expect(ok).toBe(true);
});`)
    ).toEqual([]);
  });

  it("does not read expect calls in strings or comments", () => {
    expect(
      snippets(`it("a", () => {
  // expect(x).toBeDefined();
  const fixture = "expect(y).toBeTruthy()";
  expect(scan(fixture)).toEqual([]);
});`)
    ).toEqual([]);
  });

  it("test-weak-assertion flags a test file that asserts nothing", () => {
    expect(
      scanWeak(`import { it } from "vitest";
it("runs the plan", () => {
  runPlan();
});`)
    ).toEqual([
      {
        file: "apps/erp/app/modules/sales/pricing.test.ts",
        line: 1,
        snippet: "no-assertion",
        message: expect.stringContaining("asserts nothing")
      }
    ]);
  });

  it.each([
    'import assert from "node:assert/strict";\nit("a", () => assert.equal(f(), 1));',
    'import { assert, it } from "vitest";\nit("a", () => assert.equal(f(), 1));',
    'it("a", () => expectTypeOf(f).toBeFunction());',
    'it("a", () => { expect.assertions(1); });'
  ])("accepts a file that asserts through %s", (source) => {
    expect(snippets(source)).toEqual([]);
  });
});
