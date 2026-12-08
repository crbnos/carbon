// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { TestRegistry } from "@carbon/testing";
import { defineCheck, type SourceFile } from "../../check";
import { typescript } from "../../sources/inputs";
import { loadTypescriptFiles } from "../../sources/typescript";

const REGISTRY = "packages/testing/src/registry.ts";

type Registry = Record<string, readonly string[]>;

const registry = (): Registry => TestRegistry;

/** What finds elements by a test id: the browser tests, and `ui` itself, which
 *  taps `submit`. The rest of its package names ids only in examples. */
const browserTests = (root: string) =>
  loadTypescriptFiles(root, ["tests/e2e", "packages/testing/src"]).filter(
    ({ file }) => file.startsWith("tests/e2e/") || file.endsWith("/src/ui.ts")
  );

// A name typed in the list is safe to use in the app and in a test, but the
// compiler does not see that one of them stopped using it.
export const unusedTestId = defineCheck({
  reads: { registry, app: typescript, tests: browserTests },
  id: "unused-test-id",
  description:
    "Every name in TestRegistry is on an element of the app and used by a browser test",
  provenance: {
    deprecates:
      "a name left in TestRegistry after its element or its test went",
    replacedBy: "removing the name with the last element or test that uses it",
    since: "2026-12-01",
    guards: {
      rule: ".claude/rules/conventions-ui.md",
      reason:
        "An id no element carries makes the test that uses it time out, and one no test uses makes an element look tested"
    }
  },
  rule() {
    const has = (files: SourceFile[], pattern: RegExp) =>
      files.some(({ contents }) => pattern.test(contents));

    return ({ registry, app, tests }) =>
      Object.entries(registry).flatMap(([kind, names]) =>
        names.flatMap((name) => {
          const quoted = `"${name.replaceAll(".", "\\.")}"`;
          const onElement = new RegExp(
            `getTestId\\(\\s*"${kind}",\\s*${quoted}`
          );
          // `ui.action("…")`, `ui.dialog("…")`, `form<Input>("…")`
          const inTest = new RegExp(`\\b${kind}(<[^"()]*>)?\\(\\s*${quoted}`);
          const missing = [
            ...(has(app, onElement) ? [] : ["element of the app has it"]),
            ...(has(tests, inTest) ? [] : ["browser test uses it"])
          ];
          return missing.map((what) => ({
            file: REGISTRY,
            line: 0,
            snippet: `${kind}: "${name}"`,
            message: `No ${what}. Use the name, or remove it. See .claude/rules/conventions-ui.md, Test ids.`
          }));
        })
      );
  }
});
