// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { GuideCommand } from "../../sources/guides";
import { guideCommandExists } from "./guide-command-exists";

const command = (
  line: number,
  folder: string,
  folderExists: boolean,
  unmatched: string[] = []
): GuideCommand => ({
  file: "apps/erp/app/modules/purchasing/AGENTS.md",
  line,
  folder,
  folderExists,
  unmatched
});

const found = (commands: GuideCommand[]) =>
  guideCommandExists.find({ commands }).map((v) => `${v.line} ${v.snippet}`);

describe("guide-command-exists", () => {
  it("guide-command-exists flags a command that changes to a folder with no tracked file", () => {
    expect(found([command(9, "e2e", false, ["database/purchasing"])])).toEqual([
      "9 cd e2e"
    ]);
  });

  it("guide-command-exists flags a vitest filter that matches no file in the folder", () => {
    expect(found([command(9, "tests", true, ["database/purchasing"])])).toEqual(
      ["9 database/purchasing"]
    );
  });

  it("accepts a command whose folder and filters exist", () => {
    expect(found([command(9, "tests", true)])).toEqual([]);
  });
});
