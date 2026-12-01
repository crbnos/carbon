// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { SourceFile } from "../../check";
import { featureDocLinked } from "./feature-doc-linked";

const found = (guides: SourceFile[]) =>
  featureDocLinked
    .find({ repo: { guides, tracked: [], generated: [] } })
    .map((v) => v.message);

const guide = (file: string, contents = "# Guide\n") => ({ file, contents });

describe("feature-doc-linked", () => {
  it("accepts a doc the nearest AGENTS.md above its folder names", () => {
    expect(
      found([
        guide("packages/jobs/src/workflows/docs/workflow-engine.md"),
        guide(
          "packages/jobs/AGENTS.md",
          "- Engine: `packages/jobs/src/workflows/docs/workflow-engine.md`\n"
        )
      ])
    ).toEqual([]);
  });

  it("feature-doc-linked flags a doc the nearest AGENTS.md does not name", () => {
    expect(
      found([
        guide("packages/jobs/src/workflows/docs/workflow-engine.md"),
        guide("packages/jobs/src/AGENTS.md"),
        guide(
          "packages/jobs/AGENTS.md",
          "- `packages/jobs/src/workflows/docs/workflow-engine.md`\n"
        )
      ])
    ).toEqual([
      "No guide sends an agent to packages/jobs/src/workflows/docs/workflow-engine.md: name it by this full path in packages/jobs/src/AGENTS.md."
    ]);
  });

  it("feature-doc-linked flags a doc with no AGENTS.md above it but the root's", () => {
    expect(
      found([
        guide("packages/dev/docs/dev-shared-redis.md"),
        guide("AGENTS.md", "- `packages/dev/docs/dev-shared-redis.md`\n")
      ])
    ).toEqual([
      "No AGENTS.md is at or above packages/dev: create packages/dev/AGENTS.md (with a CLAUDE.md of @AGENTS.md beside it) that names packages/dev/docs/dev-shared-redis.md."
    ]);
  });
});
