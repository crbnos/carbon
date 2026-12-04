// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck } from "../../check";
import { databaseClientTypescript } from "../../sources/inputs";

export const noInlineSqlstate = defineCheck({
  files: databaseClientTypescript,
  id: "no-inline-sqlstate",
  description:
    "Branch on a database failure's kind with classify(), never a SQLSTATE or PostgREST code.",
  provenance: {
    deprecates: 'error.code === "23505", isUniqueViolation(error)',
    replacedBy:
      'classify(error)?.kind === "duplicate" from @carbon/database/database-error'
  },
  within: "file",
  snippet: "trimmed-line",
  // The one file that maps every code to a kind.
  except: ["packages/database/src/database-error.ts"],
  banned: [
    {
      // The SQLSTATE classes the app meets, and PostgREST's own codes.
      pattern:
        /["'`](?:(?:08|2[2-5]|40|42|5[3-8]|P0|XX|F0|HV)[0-9A-Z]{3}|PGRST\d{3})["'`]/g,
      message:
        'Read the failure\'s kind: classify(error)?.kind === "duplicate" (@carbon/database/database-error). Every code is classified in that one file, so no caller drifts on what a code means.'
    }
  ]
});
