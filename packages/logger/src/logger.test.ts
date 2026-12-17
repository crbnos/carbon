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

const SERVICE_FRAME =
  "    at updateTracking (/repo/apps/erp/app/modules/inventory/inventory.service.ts:1643:5)";
const CLIENT_FRAME =
  "    at PostgresConnection.executeQuery (/repo/packages/database/src/client.ts:188:14)";

describe("a test's log", () => {
  it("shows an error and its cause once: message, code, detail and app frames", () => {
    const refusal = Object.assign(
      new Error('new row violates check option for view "trackedEntity"'),
      {
        name: "error",
        code: "44000",
        detail: "Failing row contains (SN-1, On Hold).",
        hint: undefined,
        table: undefined
      }
    );
    refusal.stack = [
      'error: new row violates check option for view "trackedEntity"',
      "    at file:///repo/node_modules/.pnpm/pg@8.16.0/node_modules/pg/lib/client.js:545:17",
      CLIENT_FRAME,
      SERVICE_FRAME,
      CLIENT_FRAME,
      SERVICE_FRAME,
      "    at processTicksAndRejections (node:internal/process/task_queues:104:5)"
    ].join("\n");
    const error = Object.assign(
      new Error("The database could not complete the request.", {
        cause: refusal
      }),
      { name: "DatabaseError", code: "44000", reason: null }
    );
    error.stack = [
      "DatabaseError: The database could not complete the request.",
      CLIENT_FRAME,
      SERVICE_FRAME
    ].join("\n");

    const lines = testFormatter(recordOf(error)).trimEnd().split("\n");

    expect(lines).toEqual([
      expect.stringMatching(
        /^\d\d:\d\d:\d\d\.\d{3} ERR carbon·api·service-fn Service function failed: DatabaseError: The database could not complete the request\. \[44000\]$/
      ),
      CLIENT_FRAME,
      SERVICE_FRAME,
      'Caused by: error: new row violates check option for view "trackedEntity" [44000]',
      "    detail: Failing row contains (SN-1, On Hold)."
    ]);
  });
});
