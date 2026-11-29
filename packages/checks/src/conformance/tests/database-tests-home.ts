// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck } from "../../check";
import { loadTestFiles } from "../../sources/test-files";

// CI has a database for one suite: apps/erp/test/database (the Database tests
// workflow). A test elsewhere that skips itself without one is skipped on
// every run anyone looks at, and rots unseen: when CI first ran that suite, 23
// of its tests failed on main.
export const databaseTestsHome = defineCheck({
  files: loadTestFiles,
  id: "database-tests-home",
  description:
    "A test that needs a database lives in apps/erp/test/database, where CI has one",
  provenance: {
    deprecates:
      "a test that skips itself on process.env.SUPABASE_DB_URL or a hasLocalDatabase constant of its own",
    replacedBy:
      "databaseTest / postgrestTest in apps/erp/test/database, importing the code by relative path (.claude/rules/testing.md → Database tests)",
    since: "2026-11-29",
    incidents: ["89ef32a3fc"]
  },
  within: "line",
  snippet: "trimmed-line",
  except: [/^apps\/erp\/test\/database\//],
  banned: [
    {
      pattern:
        /\bprocess\.env(?:\.SUPABASE_DB_URL\b|\[["'`]SUPABASE_DB_URL["'`]\])|\bhasLocalDatabase\b/g,
      message:
        "CI has no database outside apps/erp/test/database, so this test never runs there. Move it: use databaseTest or postgrestTest (.claude/rules/testing.md → Database tests)"
    }
  ]
});
