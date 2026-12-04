// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { loadEnforcedClaims } from "../../sources/guides";

// A guide that says "enforced by a check" is a promise an agent stops checking
// for. A name that no check or oxlint rule registers is a promise nothing keeps.
export const enforcedClaimsResolve = defineCheck({
  id: "enforced-claims-resolve",
  description:
    "A backticked kebab-case name under an `Enforced by a check` heading in a guide is a registered check id or an oxlint rule key.",
  provenance: {
    deprecates:
      "a guide that claims a check or lint enforces a rule when none does, or when it was renamed",
    replacedBy:
      "listing only checks and oxlint rules that exist, under the heading, in the change that renames or removes them",
    since: "2026-12-04",
    guards: {
      rule: ".claude/rules/keep-sources-in-sync.md",
      reason:
        "An agent that trusts an enforcement claim skips the check it names; a dead name leaves the rule with no gate"
    }
  },
  reads: { claims: loadEnforcedClaims },
  rule() {
    return ({ claims }) =>
      claims.claims
        .filter(({ id }) => !claims.known.has(id))
        .map(({ file, line, id }): Violation => ({
          file,
          line,
          snippet: id,
          message: `${id} is no registered check id and no oxlint rule: the heading claims a gate that does not run. Use the id as checks.ts registers it, or delete the line.`
        }));
  }
});
