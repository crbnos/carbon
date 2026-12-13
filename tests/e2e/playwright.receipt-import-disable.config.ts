// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

if (
  !process.env.CARBON_TEST_FLAGS_OFF_ERP_URL ||
  !process.env.CARBON_TEST_ERP_URL
) {
  throw new Error(
    "Run pnpm --filter @carbon/tests e2e:receipt-import-disable for the two ERP instances"
  );
}

export default defineConfig({
  ...base,
  testMatch: "**/inventory/receipt-import-disable.spec.ts"
});
