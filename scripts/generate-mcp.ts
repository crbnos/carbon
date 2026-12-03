// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Writes the generated operation facts (what only the type checker knows of
 * each published service function), then the manifest and its committed
 * digest from the runtime catalog the API serves (`tool-manifest.test.ts`), so
 * the digest a reviewer reads is what is published.
 *
 * Usage: pnpm generate:mcp
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { buildOperationFacts } from "./lib/operation-facts";

const ROOT = path.resolve(import.meta.dirname, "..");
const FACTS_FILE = path.join(
  ROOT,
  "apps/erp/app/routes/api+/v1+/lib/operation-facts.generated.server.ts"
);

console.log("Generating the operation facts from the service functions...");
const { operations, source } = await buildOperationFacts();
fs.writeFileSync(FACTS_FILE, source);
console.log(`✓ ${operations} operations: ${path.relative(ROOT, FACTS_FILE)}`);

execFileSync(
  "pnpm",
  [
    "--filter",
    "erp",
    "exec",
    "vitest",
    "run",
    "app/routes/api+/mcp+/lib/tool-manifest.test.ts",
    "--update"
  ],
  { cwd: ROOT, stdio: "inherit", env: { ...process.env, CARBON_WRITE_MANIFEST: "1" } }
);
