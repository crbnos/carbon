// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { AccountingAuthError, RatelimitError } from "@carbon/ee/accounting";
import { RetryAfterError } from "inngest";
import { describe, expect, it } from "vitest";
import { runIsolatedCompanyStep } from "./accounting-auth-failure";

describe("runIsolatedCompanyStep", () => {
  it("hands a rate limit to Inngest as a wait for the provider's Retry-After", async () => {
    let stepError: unknown;
    // What Inngest sees: the error the step's function throws.
    const step = {
      run: async (_id: string, fn: () => Promise<unknown>) => {
        try {
          return await fn();
        } catch (error) {
          stepError = error;
          throw error;
        }
      }
    };

    const outcome = await runIsolatedCompanyStep({
      step: step as never,
      client: {} as never,
      id: "drain-company-1-xero",
      target: { companyId: "company-1", providerId: "xero" },
      fn: async () => {
        throw new RatelimitError("Rate limit exceeded", {
          retryAfterSeconds: 60
        });
      }
    });

    expect(stepError).toBeInstanceOf(RetryAfterError);
    expect((stepError as RetryAfterError).retryAfter).toBe("60");
    // Retries spent, the tenant reports an error and the run goes on.
    expect(outcome).toEqual({
      error: expect.stringContaining("Rate limit exceeded")
    });
  });

  // A run on every event would bring the auto-disable count to its threshold
  // in minutes: it reports the dead grant and leaves counting to the crons.
  it("leaves a dead grant out of the count when asked to", async () => {
    const step = {
      run: async (_id: string, fn: () => Promise<unknown>) => fn()
    };

    const outcome = await runIsolatedCompanyStep({
      step: step as never,
      client: {} as never,
      id: "drain-company-1-xero",
      target: { companyId: "company-1", providerId: "xero" },
      countAuthFailure: false,
      fn: async () => {
        throw new AccountingAuthError("xero", 400, "invalid_grant");
      }
    });

    expect(outcome).toEqual({
      authFailed: expect.stringContaining("invalid_grant")
    });
  });
});
