// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck } from "../../check";
import { typescript } from "../../sources/inputs";

// A second error family next to the refusals meant a failure was translated
// three ways (the engines, the operations, the gate) that disagreed, and a
// thrown `ServerFnError` reached the person as "Something went wrong" unless
// its caller caught it by hand.
export const noServerFnError = defineCheck({
  files: typescript,
  id: "no-server-fn-error",
  description:
    "A building block or posting engine refuses with a refusal from @carbon/errors, never a ServerFnError",
  provenance: {
    deprecates:
      "ServerFnError, InvalidInputError, their string-message NotFoundError and ForbiddenError, and the bridges that turned them into refusals",
    replacedBy:
      "throw new NotFoundError({ message }) (@carbon/errors); a posting's throw becomes its refusal in engineRefusal",
    since: "2026-12-14",
    guards: {
      rule: ".claude/rules/conventions-services.md",
      reason:
        "a refusal thrown anywhere reaches the person as it was written, by one translation"
    }
  },
  within: "file",
  snippet: "trimmed-line",
  banned: [
    {
      pattern:
        /\b(?:ServerFnError|InvalidInputError|toServerFnError|serverFnRefusal|serverFnFailure|fromServerFn)\b/g,
      message:
        "Refuse with a refusal from @carbon/errors: throw new ValidationError({ message }), NotFoundError, RuleError, InternalError"
    }
  ]
});
