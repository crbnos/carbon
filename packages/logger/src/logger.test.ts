// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { LogRecord } from "@logtape/logtape";
import { describe, expect, it } from "vitest";
import { testFormatter } from "./logger";

const recordOf = (error: Error): LogRecord => ({
  category: ["carbon", "api", "service-fn"],
  level: "error",
  message: ["Service function failed: ", error, ""],
  rawMessage: "Service function failed: {error}",
  timestamp: 0,
  properties: { error }
});

describe("a test's log", () => {
  it("shows an error once, with its own frames and none of a dependency's or Node's", () => {
    const error = new Error("The database could not complete the request.");
    error.stack = [
      "Error: The database could not complete the request.",
      "    at insertCurrency (/repo/apps/erp/app/modules/settings/settings.service.ts:1829:7)",
      "    at InsertQueryBuilder.execute (file:///repo/node_modules/.pnpm/kysely@0.28.17/node_modules/kysely/dist/esm/query-builder/insert-query-builder.js:1106:24)",
      "    at processTicksAndRejections (node:internal/process/task_queues:104:5)"
    ].join("\n");

    const lines = testFormatter(recordOf(error)).trimEnd().split("\n");

    expect(lines).toEqual([
      expect.stringMatching(
        /^\d\d:\d\d:\d\d\.\d{3} ERR carbon·api·service-fn Service function failed: Error: The database could not complete the request\.$/
      ),
      "    at insertCurrency (/repo/apps/erp/app/modules/settings/settings.service.ts:1829:7)"
    ]);
  });
});
