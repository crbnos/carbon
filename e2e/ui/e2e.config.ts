// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";

// The suite runs against this checkout's stack (`crbn up`), as its .env.local
// describes it. To test another instance, set CARBON_TEST_ERP_URL and the three
// below: tests reach its data through the API only, as a hosted instance allows.
const envFile = resolve(import.meta.dirname, "../../.env.local");
const local = existsSync(envFile)
  ? parseEnv(readFileSync(envFile, "utf8"))
  : {};
process.env.CARBON_TEST_API_URL ??= local.SUPABASE_URL;
process.env.CARBON_TEST_SERVICE_ROLE_KEY ??= local.SUPABASE_SERVICE_ROLE_KEY;
process.env.CARBON_TEST_EMAIL ??= local.DEV_BYPASS_EMAIL;
const erpUrl = process.env.CARBON_TEST_ERP_URL ?? local.ERP_URL;
if (!erpUrl) {
  throw new Error(
    "CARBON_TEST_ERP_URL is not set and the checkout has no .env.local: is the stack up?"
  );
}

export default {
  tests: ["**/*.e2e.ts"],
  targets: [{ engine: web(), app: { url: erpUrl } }],
  timeout: 120_000
} satisfies E2EConfig;
