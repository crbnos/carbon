// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { guidePathExists } from "./guide-path-exists";

const found = (file: string, contents: string) =>
  guidePathExists
    .find({
      repo: {
        guides: [{ file, contents }],
        tracked: [
          "packages/jobs/src/inngest/client.ts",
          "packages/dev/scripts/build.sh"
        ],
        generated: ["packages/documents/src/pdf/fonts.data.ts", ".ai"]
      }
    })
    .map((v) => `${v.file}:${v.line} ${v.snippet}`);

describe("guide-path-exists", () => {
  it("guide-path-exists flags a backticked path that is not a tracked file or folder", () => {
    expect(
      found(
        ".claude/rules/event-system.md",
        "# Events\n\n- The client: `packages/jobs/src/inngest/clients.ts`.\n"
      )
    ).toEqual([
      ".claude/rules/event-system.md:3 packages/jobs/src/inngest/clients.ts"
    ]);
  });

  it("guide-path-exists flags a dead path in a feature doc", () => {
    expect(
      found(
        "packages/jobs/src/workflows/docs/workflow-engine.md",
        "# Engine\n\n- The client: `packages/jobs/src/inngest/clients.ts`.\n- `packages/jobs/src/inngest/client.ts`\n"
      )
    ).toEqual([
      "packages/jobs/src/workflows/docs/workflow-engine.md:3 packages/jobs/src/inngest/clients.ts"
    ]);
  });

  it("accepts a tracked file, a folder, a generated file and a path from the guide's folder", () => {
    expect(
      found(
        "packages/dev/AGENTS.md",
        [
          "- `packages/jobs/src/inngest/client.ts` and `packages/jobs/src/`",
          "- Never commit `packages/documents/src/pdf/fonts.data.ts`.",
          "- Build with `scripts/build.sh`."
        ].join("\n")
      )
    ).toEqual([]);
  });

  it("guide-path-exists flags a file in the git-ignored .ai folder, not the folder", () => {
    expect(
      found(
        "packages/query/AGENTS.md",
        "- Specs stay in `.ai/`.\n- The design: `.ai/specs/2026-10-04-cache.md`\n"
      )
    ).toEqual(["packages/query/AGENTS.md:2 .ai/specs/2026-10-04-cache.md"]);
  });

  it("skips globs, placeholders, commands and paths outside the repo roots", () => {
    expect(
      found(
        "AGENTS.md",
        [
          "`apps/erp/app/modules/{module}/` `packages/**/x.ts` `apps/<app>/`",
          "`apps/erp/app/routes/x+/$id.tsx` `cd ci/checks && pnpm test` `/etc/hosts`"
        ].join("\n")
      )
    ).toEqual([]);
  });

  it("skips a line marked as naming a path that must not exist", () => {
    expect(
      found(
        "AGENTS.md",
        "- There is no `packages/jobs/src/index.ts`. <!-- guide-path-exists: absent -->\n"
      )
    ).toEqual([]);
  });
});
