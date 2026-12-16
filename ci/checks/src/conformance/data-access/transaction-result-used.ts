// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck } from "../../check";
import { databaseClientTypescript } from "../../sources/inputs";

export const transactionResultUsed = defineCheck({
  files: databaseClientTypescript,
  id: "transaction-result-used",
  description:
    "Read what ctx.transaction gives: it never throws, so a failure is only in its Result.",
  provenance: {
    deprecates: "await ctx.transaction(…) as a statement",
    replacedBy:
      "const saved = await ctx.transaction(…); if (saved.isErr()) return saved.error;",
    since: "2026-12-05",
    guards: {
      rule: ".claude/rules/conventions-services.md",
      reason:
        "ctx.transaction returns a failed write in its Result instead of throwing, so an awaited transaction nobody reads turns a failure into a success"
    }
  },
  within: "file",
  snippet: "trimmed-line",
  banned: [
    {
      // An awaited or voided transaction whose Result nobody reads, on any
      // context (`ctx`, `tx`, `system`, `this.ctx`). Kysely's
      // `db.transaction()` takes no argument, so it is left alone.
      pattern:
        /^[ \t]*(?:await|void)[ \t]+[\w$.]+\s*\.transaction\((?!\s*\))/gm,
      message:
        "ctx.transaction gives a Result and never throws: a refusal or a failed write is only in it. Read it: const saved = await ctx.transaction(…); if (saved.isErr()) return saved.error;"
    }
  ]
});
