// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { guideSymbolExists } from "./guide-symbol-exists";

const mention = (line: number, name: string) => ({
  file: "apps/erp/app/modules/purchasing/AGENTS.md",
  line,
  name
});

describe("guide-symbol-exists", () => {
  it("guide-symbol-exists flags a name that is in no source file", () => {
    const violations = guideSymbolExists.find({
      names: {
        mentions: [
          mention(25, "amendPurchaseOrder"),
          mention(26, "editReleasedOrder")
        ],
        found: new Set(["amendPurchaseOrder"])
      }
    });
    expect(violations.map((v) => `${v.file}:${v.line} ${v.snippet}`)).toEqual([
      "apps/erp/app/modules/purchasing/AGENTS.md:26 editReleasedOrder"
    ]);
  });

  it("accepts guides whose names all exist", () => {
    expect(
      guideSymbolExists.find({
        names: {
          mentions: [mention(25, "amendPurchaseOrder")],
          found: new Set(["amendPurchaseOrder"])
        }
      })
    ).toEqual([]);
  });
});
