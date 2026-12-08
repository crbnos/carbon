// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { entityValue, type RuntimeValue } from "@carbon/ee/workflows";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { runOperation } from "./operations";

// What each calculation answers, from whose rows, is in the ERP's database
// tests (workflows/operations.test.ts).

const UNREADABLE = "We could not read the records this calculation needs.";

/** Runs a calculation, and counts the requests that reached PostgREST. */
async function run(
  operationId: string,
  inputs: Record<string, RuntimeValue>,
  respond: () => Response | Promise<Response> = () => Response.json([])
) {
  let requests = 0;
  const client = createClient<Database>("http://supabase.test", "key", {
    global: {
      fetch: async () => {
        requests++;
        return respond();
      }
    }
  });
  const outcome = await runOperation({
    client,
    companyId: "co1",
    operationId,
    inputs
  });
  return { outcome, requests };
}

const job = { job: entityValue("job", "j1") };

describe("runOperation", () => {
  it.each<[string, string, Record<string, RuntimeValue>, string]>([
    [
      "an id it has no implementation for",
      "purchaseOrder.vibes",
      {},
      "This calculation is no longer available."
    ],
    [
      "a record that was not supplied",
      "purchaseOrder.total",
      { purchaseOrder: { kind: "primitive", of: "null", value: null } },
      "This calculation needs a record to work from."
    ],
    [
      // A quote prices several quantity breaks; no single read can answer it.
      "a quote's total",
      "quote.total",
      { quote: entityValue("quote", "q1") },
      "A quote's total depends on which quantity the customer picks, so we cannot work it out."
    ]
  ])("refuses %s without reading", async (_, operationId, inputs, error) => {
    expect(await run(operationId, inputs)).toEqual({
      outcome: { ok: false, error },
      requests: 0
    });
  });

  it.each([
    "job.operationCount",
    "job.totalScrapQuantity",
    "job.scrapPercentage",
    "job.earliestOperationStart",
    "job.latestOperationEnd"
  ])("fails %s when the read is refused", async (operationId) => {
    const { outcome } = await run(operationId, job, () =>
      Response.json({ message: "denied" }, { status: 403 })
    );
    expect(outcome).toEqual({ ok: false, error: UNREADABLE });
  });

  it("fails rather than throws when a client blows up", async () => {
    const outcome = await runOperation({
      client: {} as never,
      companyId: "co1",
      operationId: "job.operationCount",
      inputs: job
    });
    expect(outcome).toEqual({ ok: false, error: UNREADABLE });
  });
});
