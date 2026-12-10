// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Engine, openEngine } from "./engine";

// A one-module package inside ci/checks, so its test resolves vitest.
const SOURCE = "export const isAdult = (age: number) => age >= 18;\n";
const TEST = [
  'import { expect, it } from "vitest";',
  'import { isAdult } from "./age";',
  'it("is an adult at 18", () => expect(isAdult(18)).toBe(true));',
  'it("is not an adult at 17", () => expect(isAdult(17)).toBe(false));'
].join("\n");

describe("openEngine", () => {
  let root: string;
  let engine: Engine;
  beforeAll(() => {
    root = mkdtempSync(join(import.meta.dirname, "../../.engine-fixture-"));
    writeFileSync(
      join(root, "package.json"),
      '{ "name": "engine-fixture", "type": "module" }'
    );
    writeFileSync(join(root, "age.ts"), SOURCE);
    writeFileSync(join(root, "age.test.ts"), TEST);
    engine = openEngine(root);
  });
  afterAll(() => {
    engine.close();
    rmSync(root, { recursive: true, force: true });
  });
  const passed = (result: Map<string, boolean> | null) =>
    result && [...result.values()].filter(Boolean).length;

  it("runs a mutant served from memory, and the file on disk never changes", async () => {
    const test = join(root, "age.test.ts");
    expect(passed(await engine.run([test], null, null, 30_000))).toBe(2);
    const swap = {
      file: join(root, "age.ts"),
      text: SOURCE.replace(">=", "<")
    };
    expect(passed(await engine.run([test], null, swap, 30_000))).toBe(0);
    expect(readFileSync(join(root, "age.ts"), "utf8")).toBe(SOURCE);
    expect(passed(await engine.run([test], null, null, 30_000))).toBe(2);
  });

  it("selects tests by name", async () => {
    const result = await engine.run(
      [join(root, "age.test.ts")],
      "^is not",
      null,
      30_000
    );
    expect(
      [...(result?.keys() ?? [])].map((id) => id.split(" :: ")[1])
    ).toEqual(["is not an adult at 17"]);
  });

  it("gives no answer for a mutant that never finishes, and runs again after", async () => {
    const hang = {
      file: join(root, "age.ts"),
      text: "export const isAdult = (age: number) => { while (age > -1) {} return true; };\n"
    };
    expect(
      await engine.run([join(root, "age.test.ts")], null, hang, 2000)
    ).toBeNull();
    expect(
      passed(await engine.run([join(root, "age.test.ts")], null, null, 30_000))
    ).toBe(2);
  });

  it("finds the test files that import a module", async () => {
    expect(await engine.related(join(root, "age.ts"), 30_000)).toEqual([
      join(root, "age.test.ts")
    ]);
  });
}, 60_000);
