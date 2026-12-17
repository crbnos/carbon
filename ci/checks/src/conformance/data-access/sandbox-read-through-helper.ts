// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck } from "../../check";
import { matchViolations } from "../../sources/matches";
import { loadTypescriptFiles } from "../../sources/typescript";

// A sandbox company may reach only its own people. Email, Stripe and, next,
// accounting connects and workflow webhooks all ask getCompanySandbox, so the
// rule has one source. A hand-written select of the columns, or a field of a
// row read with `*`, is where a later exit would read the flag its own way,
// and miss the allowlist or the fail-closed read. The helper names its flag
// `enabled`, so in server code any `.isSandbox` is a raw column read. Browser
// code shows the flag from the app shell and is not scanned for that.
export const sandboxReadThroughHelper = defineCheck({
  files: (root) =>
    loadTypescriptFiles(root, [
      "apps/erp/app",
      "apps/mes/app",
      "packages/api/src",
      "packages/database/src",
      "packages/ee/src",
      "packages/jobs/src",
      "packages/lib/src",
      "packages/stripe/src"
    ]),
  id: "sandbox-read-through-helper",
  description:
    "Read whether a company is a sandbox with getCompanySandbox (@carbon/database/sandbox)",
  provenance: {
    deprecates:
      'a select or a server-side field read of "isSandbox" or "sandboxRecipients"',
    replacedBy: "getCompanySandbox(client, companyId)",
    since: "2026-12-15",
    guards: {
      rule: "packages/database/src/sandbox.ts",
      reason:
        "an exit that reads the sandbox flag its own way can skip the allowlist or read a missing company as live"
    }
  },
  rule() {
    const select =
      /\.select\(\s*(\[[^\]]*|["'`][^"'`]*)\b(isSandbox|sandboxRecipients)\b/g;
    const field = /\.(isSandbox|sandboxRecipients)\b/g;
    const message =
      "Read the sandbox rule with getCompanySandbox (@carbon/database/sandbox)";
    return (file, contents) =>
      ALLOWED.includes(file)
        ? []
        : [
            ...matchViolations(file, contents, select, (match) => ({
              snippet: match[0],
              message
            })),
            ...(isServerFile(file)
              ? matchViolations(file, contents, field, (match) => ({
                  snippet: match[0],
                  message
                }))
              : [])
          ];
  }
});

/** The helper, the one operation that writes the flag, and generated docs. */
const ALLOWED = [
  "packages/database/src/sandbox.ts",
  "apps/erp/app/modules/settings/settings.server.ts",
  "packages/database/src/swagger-docs-schema.ts"
];

/** Code that runs only on the server, where an exit could act on the flag. */
const isServerFile = (file: string) =>
  /\.(server|service)\.tsx?$/.test(file) ||
  /^packages\/(api|database|ee|jobs|lib|stripe)\/src\//.test(file);
