// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { isValidWbsCode } from "./wbs";
import {
  WBS_TEMPLATES,
  wbsTemplate,
  wbsTemplateParentCode
} from "./wbs-templates";

describe("WBS_TEMPLATES", () => {
  for (const template of WBS_TEMPLATES) {
    describe(template.key, () => {
      it("has valid codes that do not repeat", () => {
        const codes = template.rows.map((row) => row.code);
        expect(codes.every(isValidWbsCode)).toBe(true);
        expect(new Set(codes).size).toBe(codes.length);
      });

      it("starts at 1.0 and lists every row after its parent", () => {
        expect(template.rows[0]?.code).toBe("1.0");
        const seen = new Set<string>();
        for (const [index, row] of template.rows.entries()) {
          const parent = wbsTemplateParentCode(row.code, template.rows);
          if (index === 0) expect(parent).toBeNull();
          else expect(parent && seen.has(parent)).toBe(true);
          seen.add(row.code);
        }
      });

      it("stops at level 3", () => {
        expect(
          template.rows.every((row) => row.code.split(".").length <= 3)
        ).toBe(true);
      });
    });
  }

  it("names Appendix B 1.3 Systems Engineering", () => {
    expect(wbsTemplate("B")!.rows.find((row) => row.code === "1.3")?.name).toBe(
      "Systems Engineering"
    );
  });
});
