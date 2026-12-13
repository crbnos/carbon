// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  type BillTaxLine,
  planBillTaxLines,
  planMemoRecoverableLines
} from "./bill-tax-plan";
import { type BillTaxLedgerRow, type CostingLine } from "./document-costing";

describe("planBillTaxLines", () => {
  const document = { id: "pi_1", label: "bill PI-1" };
  const leg = (
    id: string,
    amount: number,
    tax: CostingLine["tax"] = { taxCodeId: "uk20", taxPercent: 0.2 }
  ): CostingLine => ({
    id,
    accountId: `acct-${id}`,
    amount,
    description: id,
    tax
  });
  const taxPaid = (id: string, amount: number): CostingLine => ({
    id,
    accountId: "tax-paid",
    amount,
    description: "Tax Paid",
    taxLeg: true,
    tax: null
  });
  const ledger = (
    taxCodeId: string | null,
    taxPercent: number,
    taxAmount: number,
    recoverableAmount: number,
    taxableAmount = taxPercent === 0 ? 0 : taxAmount / taxPercent,
    documentLineId = "pil-1"
  ): BillTaxLedgerRow => ({
    documentLineId,
    taxCodeId,
    taxCodeComponentId: null,
    taxPercent,
    taxableAmount,
    taxAmount,
    recoverableAmount
  });
  const plan = (
    legs: CostingLine[],
    taxLedger: BillTaxLedgerRow[],
    documentTotal: number,
    exchangeRate = 1
  ) =>
    planBillTaxLines(
      { lines: legs, taxLedger, exchangeRate, documentTotal, decimalPlaces: 2 },
      document
    );
  const summary = (lines: BillTaxLine[]) =>
    lines.map((line) => [
      line.leg.id,
      line.amount,
      line.tax?.taxCodeId ?? null,
      line.tax?.taxAmount ?? null
    ]);

  it("sends a leg it cannot tie to one code untaxed when the code's other legs absorb its tax", () => {
    const result = plan(
      [
        leg("cost", 1000),
        { ...leg("untied", 50), tax: null },
        taxPaid("paid", 200)
      ],
      [ledger("uk20", 0.2, 200, 200)],
      1250
    );
    expect(summary(result.lines)).toEqual([
      ["cost", 1000, "uk20", 200],
      ["untied", 50, null, null]
    ]);
  });

  it("fills a code's largest legs first, never past a leg's own amount", () => {
    // 1,000 of net at 20% across a 700 leg and a 400 leg; a credit variance
    // takes none of it.
    const result = plan(
      [
        leg("small", 400),
        leg("large", 700),
        leg("ppv", -50),
        taxPaid("paid", 200)
      ],
      [ledger("uk20", 0.2, 200, 200)],
      1250
    );
    expect(summary(result.lines)).toEqual([
      ["small", 300, "uk20", 60],
      ["small", 100, null, null],
      ["large", 700, "uk20", 140],
      ["ppv", -50, null, null]
    ]);
  });

  it("sends a reverse-charge bill tax-neutral, its Tax Paid and reverse-charge legs included", () => {
    const legs: CostingLine[] = [
      leg("cost", 1000),
      taxPaid("paid", 200),
      {
        id: "rc",
        accountId: "rc",
        amount: -200,
        description: "Reverse Charge Tax",
        reverseChargeLeg: true,
        tax: null
      }
    ];
    const result = plan(legs, [ledger("uk20", 0.2, 200, 200)], 1000);
    expect(result.sendsTax).toBe(false);
    expect(summary(result.lines)).toEqual([
      ["cost", 1000, null, null],
      ["paid", 200, null, null],
      ["rc", -200, null, null]
    ]);
  });

  // Per-line VAT is rounded to pence, so tax ÷ rate overshoots or undershoots
  // the net. The net comes from the ledger's taxable amount instead.
  it("syncs ten lines of 1.03 with VAT 0.21 each, no stray untaxed line", () => {
    const legs = Array.from({ length: 10 }, (_, index) =>
      leg(`cost-${index}`, 1.03)
    );
    const result = plan(
      [...legs, ...legs.map((_, index) => taxPaid(`paid-${index}`, 0.21))],
      legs.map((_, index) =>
        ledger("uk20", 0.2, 0.21, 0.21, 1.03, `pil-${index}`)
      ),
      12.4
    );
    expect(summary(result.lines)).toEqual(
      legs.map((_, index) => [`cost-${index}`, 1.03, "uk20", 0.21])
    );
  });

  /** Every taxed line within one minor unit of net × rate: the provider check. */
  // One large line plus small lines whose VAT rounded up: R ÷ N is not
  // exactly 20%, so splitting R in proportion to net moves pence onto the
  // large line and parks the bill.

  it("marks a fully recoverable code's untaxed rest and offsetting variance as untaxed purchase", () => {
    const flagged = (result: ReturnType<typeof plan>) =>
      result.lines.map((line) => [
        line.leg.id,
        line.amount,
        line.untaxedPurchase ?? false
      ]);
    // Receipt at 1,050, invoice at 1,000: a -50 price variance on the code.
    expect(
      flagged(
        plan(
          [leg("grir", 1050), leg("ppv", -50), taxPaid("paid", 200)],
          [ledger("uk20", 0.2, 200, 200, 1000)],
          1200
        )
      )
    ).toEqual([
      ["grir", 1000, false],
      ["grir", 50, true],
      ["ppv", -50, true]
    ]);
    // Half recoverable: the rest holds tax in cost, so it is not flagged.
    expect(
      flagged(
        plan(
          [leg("cost", 1150), taxPaid("paid", 100)],
          [ledger("uk20", 0.2, 200, 100, 1000)],
          1250
        )
      )
    ).toEqual([
      ["cost", 500, false],
      ["cost", 650, false]
    ]);
  });
});

describe("planMemoRecoverableLines", () => {
  const memo = (amount: number, taxAmount: number) => ({
    id: "memo_1",
    label: "memo M-1",
    amount,
    taxAmount,
    taxCodeId: "uk20"
  });
  const summary = (lines: BillTaxLine[]) =>
    lines.map((line) => [line.amount, line.tax?.taxAmount ?? null]);

  it("splits a 50% recoverable memo into the recoverable net and the rest", () => {
    expect(
      summary(
        planMemoRecoverableLines({
          memo: memo(1200, 200),
          share: 0.5,
          decimalPlaces: 2
        })
      )
    ).toEqual([
      [500, 100],
      [600, null]
    ]);
  });

  it("sends a memo with nothing recoverable as one untaxed line for the gross", () => {
    expect(
      summary(
        planMemoRecoverableLines({
          memo: memo(1200, 200),
          share: 0,
          decimalPlaces: 2
        })
      )
    ).toEqual([[1200, null]]);
  });
});
