// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck } from "../../check";
import { operationTypescript } from "../../sources/inputs";

export const noTryCatchInOperation = defineCheck({
  files: operationTypescript,
  id: "no-try-catch-in-operation",
  description:
    "An operation reads a failure it handles with Result.tryPromise, never try/catch or .catch().",
  provenance: {
    deprecates:
      "try { … } catch (error) { … } and promise.catch(…) in an operation",
    replacedBy:
      "const saved = await Result.tryPromise({ try: () => …, catch: (error) => error }); if (saved.isErr()) …",
    since: "2026-12-12",
    guards: {
      rule: ".claude/rules/conventions-services.md",
      reason:
        "every operation handles a failure one way, as a Result, so a reader never has to tell a caught throw from a returned refusal"
    }
  },
  within: "file",
  snippet: "trimmed-line",
  banned: [
    {
      pattern: /\btry\s*\{/g,
      message:
        "An operation reads a failure with Result.tryPromise: const saved = await Result.tryPromise({ try: () => …, catch: (error) => error }); if (saved.isErr()) …"
    },
    {
      pattern: /\.catch\(/g,
      message:
        "An operation reads a failed promise with Result.tryPromise, not .catch(): const sent = await Result.tryPromise({ try: () => …, catch: (error) => error }); if (sent.isErr()) …"
    }
  ]
});
