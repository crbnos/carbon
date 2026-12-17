// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { RampBill } from "@carbon/ee/ramp.server";
import { describe, expect, it } from "vitest";
import { paymentVerdict, StandingPayments } from "./ramp-sync-paid-bills";

const paidBy = (
  paymentId: string,
  bill: Partial<RampBill> = {}
): Pick<RampBill, "id" | "remote_id" | "status" | "payment"> => ({
  id: "bill-a",
  remote_id: null,
  status: "PAID",
  payment: { id: paymentId },
  ...bill
});

describe("paymentVerdict", () => {
  it("stands while every bill is paid by it", () => {
    expect(paymentVerdict([paidBy("p1"), paidBy("p1")], "p1")).toBe("stands");
  });

  it("stands when no bill answers: a missing answer is not a reversal", () => {
    expect(paymentVerdict([], "p1")).toBe("stands");
  });

  it.each([
    ["is open again", { status: "OPEN" }],
    ["is paid by another payment", { payment: { id: "p2" } }],
    ["has no payment", { payment: null }]
  ])("is reversed when its one bill %s", (_, change) => {
    expect(paymentVerdict([paidBy("p1", change)], "p1")).toBe("reversed");
  });

  it("is partly reversed when some of its bills are no longer paid by it", () => {
    expect(
      paymentVerdict([paidBy("p1"), paidBy("p1", { status: "OPEN" })], "p1")
    ).toBe("partly-reversed");
  });
});

describe("StandingPayments", () => {
  it("covers the bills a payment paid, by bill id and by remote id", () => {
    const standing = new StandingPayments();
    standing.add(paidBy("p1", { id: "bill-a", remote_id: "request-a" }));
    standing.add(paidBy("p1", { id: "bill-b" }));

    expect(standing.covers("p1", ["bill-a", "bill-b"])).toBe(true);
    expect(standing.covers("p1", ["request-a"])).toBe(true);
    expect(standing.covers("p1", ["bill-a", "bill-c"])).toBe(false);
    expect(standing.covers("p2", [])).toBe(false);
  });

  it("does not count a bill that is not paid", () => {
    const standing = new StandingPayments();
    standing.add(paidBy("p1", { status: "OPEN" }));

    expect(standing.covers("p1", ["bill-a"])).toBe(false);
  });
});
