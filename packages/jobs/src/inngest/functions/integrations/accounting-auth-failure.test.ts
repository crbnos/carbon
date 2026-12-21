// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { AccountingAuthError, RatelimitError } from "@carbon/ee/accounting";
import { InngestTestEngine } from "@inngest/test";
import type { GetStepTools } from "inngest";
import { describe, expect, it } from "vitest";
import { inngest } from "../../client";
import { runIsolatedCompanyStep } from "./accounting-auth-failure";

const STEP = "drain-company-1-xero";

/** A sweep of one tenant, whose work is `work`, run by Inngest's test engine. */
const sweep = (work: () => Promise<never>, countAuthFailure?: boolean) =>
  new InngestTestEngine({
    function: inngest.createFunction(
      { id: "isolated-company-step", triggers: { event: "test/sweep" } },
      ({ step }) =>
        runIsolatedCompanyStep({
          step,
          client: {} as never,
          id: STEP,
          target: { companyId: "company-1", providerId: "xero" },
          countAuthFailure,
          fn: work
        })
    )
  });

const rateLimited = async (): Promise<never> => {
  throw new RatelimitError("Rate limit exceeded", { retryAfterSeconds: 60 });
};

describe("runIsolatedCompanyStep", () => {
  it("hands a rate limit to Inngest as a wait for the provider's Retry-After", async () => {
    const { error } = await sweep(rateLimited).executeStep(STEP);

    expect(error).toMatchObject({
      name: "RetryAfterError",
      message: "Rate limit exceeded; retrying after 60s"
    });
  });

  // The test engine ends a run at a step's first failure (it models no
  // retries), so the step Inngest gives up on is stood in for: its run rejects.
  it("reports a tenant whose retries ran out, and the run goes on", async () => {
    const spent: Pick<GetStepTools<typeof inngest>, "run"> = {
      run: () => Promise.reject(new Error("Rate limit exceeded"))
    };

    const outcome = await runIsolatedCompanyStep({
      step: spent,
      client: {} as never,
      id: STEP,
      target: { companyId: "company-1", providerId: "xero" },
      fn: rateLimited
    });

    expect(outcome).toEqual({
      error: expect.stringContaining("Rate limit exceeded")
    });
  });

  // A run on every event would bring the auto-disable count to its threshold
  // in minutes: it reports the dead grant and leaves counting to the crons.
  it("leaves a dead grant out of the count when asked to", async () => {
    const { result } = await sweep(async () => {
      throw new AccountingAuthError("xero", 400, "invalid_grant");
    }, false).execute();

    expect(result).toEqual({
      authFailed: expect.stringContaining("invalid_grant")
    });
  });
});
