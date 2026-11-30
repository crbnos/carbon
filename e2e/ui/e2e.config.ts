// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";

// The suite tests the built app, in production mode, as it is deployed: the
// run starts `apps/erp/build` on a free port, against this checkout's stack
// (`crbn up`, as its .env.local describes it). The dev server is never tested.
//
// To test another instance, set CARBON_TEST_ERP_URL and the three below:
// nothing is started, and tests reach its data through the API only, as a
// hosted instance allows.
const envFile = resolve(import.meta.dirname, "../../.env.local");
const local = existsSync(envFile)
  ? parseEnv(readFileSync(envFile, "utf8"))
  : {};
// The stack's API on its own port: the URL in .env.local may be a portless
// host, whose certificate Node does not trust.
const localApi = local.PORT_API
  ? `http://localhost:${local.PORT_API}`
  : local.SUPABASE_URL;
process.env.CARBON_TEST_API_URL ??= localApi;
process.env.CARBON_TEST_SERVICE_ROLE_KEY ??= local.SUPABASE_SERVICE_ROLE_KEY;
process.env.CARBON_TEST_EMAIL ??= local.DEV_BYPASS_EMAIL;

const elsewhere = process.env.CARBON_TEST_ERP_URL;
if (!elsewhere && !localApi) {
  throw new Error(
    "CARBON_TEST_ERP_URL is not set and the checkout has no .env.local: is the stack up?"
  );
}

// The built app, where the run puts it. `{port}` is the free port the run
// picks for `http://127.0.0.1:0`.
const SERVED_AT = "http://127.0.0.1:{port}";
const builtApp = {
  url: "http://127.0.0.1:0",
  // The port changes each run; the saved session belongs to the app.
  identity: "carbon-erp",
  command: {
    executable: "node",
    args: [
      // The app's own env files, as its dev server reads them.
      "--env-file-if-exists=.env",
      "--env-file-if-exists=.env.local",
      "./server/node.ts"
    ],
    cwd: "../../apps/erp",
    // These win over the files: the stack's settings, at this address.
    env: {
      NODE_ENV: "production",
      PORT: "{port}",
      ERP_URL: SERVED_AT,
      VERCEL_URL: SERVED_AT,
      // No cookie domain: the session cookie is this host's alone.
      DOMAIN: "",
      ...(localApi ? { SUPABASE_URL: localApi } : {})
    },
    inheritEnv: ["PATH", "HOME"],
    log: ".e2e/app.log"
  }
};

export default {
  tests: ["**/*.e2e.ts"],
  targets: [{ engine: web(), app: elsewhere ? { url: elsewhere } : builtApp }],
  timeout: 120_000
} satisfies E2EConfig;
