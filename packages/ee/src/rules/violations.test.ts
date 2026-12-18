// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Violation } from "@carbon/utils/rules";
import { describe, expect, it } from "vitest";
import { dedupeViolations, isBlocked } from "./violations";

const v = (
  ruleId: string,
  message: string,
  severity: Violation["severity"] = "error",
  lineId?: string
): Violation => ({ ruleId, severity, message, lineId });

describe("isBlocked", () => {
  it("blocks on any error regardless of acknowledgement", () => {
    expect(isBlocked([v("r1", "nope", "error")], true)).toBe(true);
    expect(isBlocked([v("r1", "nope", "error")], false)).toBe(true);
  });

  it("blocks warns until acknowledged", () => {
    expect(isBlocked([v("r1", "careful", "warn")], false)).toBe(true);
    expect(isBlocked([v("r1", "careful", "warn")], true)).toBe(false);
  });
});

describe("dedupeViolations", () => {
  it("collapses identical ruleId + message (the storage-rule contract)", () => {
    const out = dedupeViolations([
      v("r1", "same message"),
      v("r1", "same message")
    ]);
    expect(out).toHaveLength(1);
  });

  it("keeps one entry per line when the same rule fires across lines", () => {
    // A document-level gate needs per-line attribution — collapsing these
    // would lose the ability to point at the offending line.
    const out = dedupeViolations([
      v("r1", "restricted", "error", "line-1"),
      v("r1", "restricted", "error", "line-2")
    ]);
    expect(out).toHaveLength(2);
    expect(out.map((x) => x.lineId)).toEqual(["line-1", "line-2"]);
  });
});
