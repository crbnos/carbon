// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "pathe";
import { describe, expect, it } from "vitest";

const workflows = resolve(import.meta.dirname, "../../../.github/workflows");

// GitHub gives a workflow's and a job's `env` the github, needs, strategy,
// matrix, vars, secrets and inputs contexts only. One that names another
// (`runner.temp`, say) makes the whole file invalid: no job of it runs, and
// the pull request shows no failed check, only a missing one.
const NOT_IN_ENV = /\$\{\{[^}]*\b(runner|steps|job|env)\./;

/** The lines of every `env:` at the workflow's level (no indent) or a job's
 *  (four spaces); a step's is deeper and may name those contexts. */
function envLines(text: string): string[] {
  const found: string[] = [];
  let inside: number | undefined;
  for (const line of text.split("\n")) {
    const indent = line.length - line.trimStart().length;
    if (/^( {4})?env:\s*$/.test(line)) inside = indent;
    else if (inside !== undefined && line.trim() !== "" && indent <= inside) {
      inside = undefined;
    } else if (inside !== undefined) found.push(line.trim());
  }
  return found;
}

describe("the nightly browser run", () => {
  it("watches every file the apps' build is keyed by", () => {
    const text = readFileSync(join(workflows, "browser-tests.yml"), "utf8");
    const paths = text
      .match(/nightly-changed\.sh browser-tests\.yml([\s\S]*?)>>/)?.[1]
      ?.trim()
      .split(/\s+/);
    const key = text.match(/key=e2e-test-apps-.*hashFiles\((.*?)\)/)?.[1];
    const built = [...(key ?? "").matchAll(/'([^']+)'/g)]
      .map(([, file = ""]) => file.replace(/\*\*$/, ""))
      .filter((file) => !file.startsWith("!"));
    expect(built).toContain("packages/");
    expect(paths).toEqual(expect.arrayContaining(built));
  });
});

describe("a workflow's env", () => {
  it("is found at the workflow's level and a job's, not a step's", () => {
    expect(
      envLines(
        [
          "env:",
          "  A: 1",
          "jobs:",
          "  test:",
          "    env:",
          "      B: ${{ runner.temp }}",
          "    steps:",
          "      - run: x",
          "        env:",
          "          C: ${{ runner.temp }}"
        ].join("\n")
      )
    ).toEqual(["A: 1", "B: ${{ runner.temp }}"]);
  });

  it.each(readdirSync(workflows))(
    "%s names only contexts GitHub gives it",
    (file) => {
      const wrong = envLines(
        readFileSync(join(workflows, file), "utf8")
      ).filter((line) => NOT_IN_ENV.test(line));
      expect(wrong).toEqual([]);
    }
  );
});
