// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { AccountingApiError } from "../../../../core/utils";
import { toQboPeriodLockedError } from "../../provider";
import { qboVoidFailure } from "../void";

const refusal = (statusCode: number, providerMessage?: string) =>
  new AccountingApiError("quickbooks", "void invoice", {
    statusCode,
    statusText: "refused",
    providerMessage
  });
const args = { label: "invoice", number: "AR000030", remoteId: "177" };

describe("qboVoidFailure", () => {
  it("parks QuickBooks' own refusal for a person to fix there", () => {
    expect(qboVoidFailure(refusal(400, "A payment is applied"), args)).toEqual({
      errorCode: "REMOTE_VOID_REFUSED",
      warning: true,
      message:
        "QuickBooks Online refused to void invoice AR000030: A payment is applied. If a payment or credit is applied to it in QuickBooks Online, remove it there, then retry.",
      metadata: { remoteId: "177" }
    });
  });

  // A revoked grant told the user to unapply a payment.
  it("records a refused connection as itself", () => {
    expect(qboVoidFailure(refusal(401), args)?.errorCode).toBe("AUTH_REVOKED");
  });

  // Closed books are reopened in QuickBooks; no payment needs removing.
  it("records a void in closed books as PERIOD_LOCKED, not as a refusal to unapply", () => {
    const closed = new AccountingApiError("quickbooks", "delete creditmemo", {
      statusCode: 400,
      statusText: "refused",
      providerErrorCode: "6210"
    });
    const locked = toQboPeriodLockedError(
      "delete creditmemo 177",
      null,
      closed
    );

    expect(qboVoidFailure(locked, args)).toEqual(locked.failure);
    expect(locked.failure.errorCode).toBe("PERIOD_LOCKED");
  });

  it("leaves a server error to fail and be retried", () => {
    expect(qboVoidFailure(refusal(503), args)).toBeNull();
  });
});
