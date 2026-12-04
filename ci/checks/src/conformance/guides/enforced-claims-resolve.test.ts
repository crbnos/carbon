// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { enforcedClaimsResolve } from "./enforced-claims-resolve";

const claim = (line: number, id: string) => ({
  file: ".claude/rules/write-time-checklist.md",
  line,
  id
});

describe("enforced-claims-resolve", () => {
  it("enforced-claims-resolve flags a claimed gate that no check or oxlint rule registers", () => {
    const violations = enforcedClaimsResolve.find({
      claims: {
        claims: [
          claim(12, "no-unscoped-kysely-write"),
          claim(13, "no-ghost-check")
        ],
        known: new Set(["no-unscoped-kysely-write", "no-console"])
      }
    });
    expect(violations.map((v) => `${v.file}:${v.line} ${v.snippet}`)).toEqual([
      ".claude/rules/write-time-checklist.md:13 no-ghost-check"
    ]);
  });

  it("accepts an oxlint rule as a claim", () => {
    expect(
      enforcedClaimsResolve.find({
        claims: {
          claims: [claim(7, "no-console")],
          known: new Set(["no-console"])
        }
      })
    ).toEqual([]);
  });
});
