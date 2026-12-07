// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defineCheck } from "./check";
import { CHECKS } from "./checks";
import { openRepo } from "./repo";
import { findOnWorkers, newViolations, runChecks } from "./run";

describe("runChecks", () => {
  const words = () => ["red", "red blue", "green"];
  const flags = (id: string, word: string) =>
    defineCheck({
      id,
      description: "",
      reads: { words },
      rule: () => (inputs) =>
        inputs.words.flatMap((text, index) =>
          text.includes(word)
            ? [{ file: `${index}.sql`, line: 1, snippet: word, message: "" }]
            : []
        )
    });

  it("gives every violation of every check, under that check's id", () => {
    const found = runChecks(
      [flags("no-red", "red"), flags("no-blue", "blue")],
      openRepo("/repo")
    );
    expect(found.map((f) => [f.checkId, f.violation.file])).toEqual([
      ["no-red", "0.sql"],
      ["no-red", "1.sql"],
      ["no-blue", "1.sql"]
    ]);
  });

  it("reads an input once however many checks ask for it", () => {
    let reads = 0;
    const input = (root: string) => {
      reads++;
      return [root];
    };
    const reader = (id: string) =>
      defineCheck({
        id,
        description: "",
        reads: { input },
        rule: () => () => []
      });
    runChecks([reader("a"), reader("b")], openRepo("/repo"));
    expect(reads).toBe(1);
  });
});

describe("findOnWorkers", () => {
  it(
    "finds on worker threads exactly what runChecks finds",
    {
      timeout: 60_000
    },
    async () => {
      const root = mkdtempSync(join(tmpdir(), "checkout-"));
      try {
        const test = (name: string, contents: string) => {
          mkdirSync(join(root, "packages/x/src"), { recursive: true });
          writeFileSync(join(root, "packages/x/src", name), contents);
        };
        test("mocks.test.ts", 'vi.mock("./a");\nvi.mock("./b");\n');
        test("reads.test.ts", 'readFileSync("./a.sql", "utf8");\n');
        const git = (...args: string[]) =>
          execFileSync("git", args, { cwd: root });
        git("init", "--quiet");
        git("add", ".");
        const ids = [
          "test-mocks-own-module",
          "test-reads-source",
          "database-tests-home"
        ];
        const found = await findOnWorkers(ids, root, 2);
        expect(
          found.map(({ checkId, violation }) => [checkId, violation.line])
        ).toEqual([
          ["test-mocks-own-module", 1],
          ["test-mocks-own-module", 2],
          ["test-reads-source", 1]
        ]);
        const checks = ids.map((id) => CHECKS.find((c) => c.id === id)!);
        expect(found).toEqual(runChecks(checks, openRepo(root)));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  );

  it(
    "rejects with the id of a check that throws",
    {
      timeout: 60_000
    },
    async () => {
      // Its loader runs `git ls-files` in the root, which does not exist.
      await expect(
        findOnWorkers(["test-mocks-own-module"], "/no/such/checkout", 1)
      ).rejects.toThrow(/^Check test-mocks-own-module threw: .*ENOENT/);
    }
  );
});

describe("conformance gate (real migrations vs baseline)", () => {
  // Whole-repo filesystem scan (migrations + both apps' route trees): ~3s alone.
  // CI's full `pnpm test` runs it beside the app builds and every package's
  // suite on 4 cores, where it gets one worker (`getWorkerConcurrency` counts
  // idle cores): 21 to 127s on main and PR runs in December 2026, so the
  // limit only catches a hang.
  it(
    "introduces no NEW deprecated patterns beyond the committed baseline",
    {
      timeout: 300_000
    },
    async () => {
      const fresh = await newViolations();
      const detail = fresh
        .map(
          (f) =>
            `  ${f.checkId}  ${f.violation.file}:${f.violation.line}  ${f.violation.snippet}\n    ${f.violation.message}`
        )
        .join("\n");
      expect(fresh, `New conformance violations:\n${detail}`).toHaveLength(0);
    }
  );
});
