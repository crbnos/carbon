// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { round } from "@carbon/database/precision";
import { describe, expect, it } from "vitest";
import {
  bookedAmounts,
  buildBillAdjustmentLines,
  isBookedBillCurrent,
  readExternalBillCoding,
  remoteAccountKey
} from "./bill-adjustment";

/** Carbon account → the account it is in the accounting system. */
const REMOTE: Record<string, string> = {
  grni: "85",
  stock: "30",
  variance: "61",
  payables: "33",
  gain: "70",
  loss: "71"
};

const line = (accountId: string, amount: number, id = accountId) => ({
  id,
  accountId,
  amount,
  description: accountId
});

const adjust = (
  lines: ReturnType<typeof line>[],
  booked: [string, number][],
  exchange = false,
  decimalPlaces = 2
) =>
  buildBillAdjustmentLines({
    lines,
    payablesAccountIds: new Set(["payables"]),
    remoteAccountOf: (accountId) => REMOTE[accountId],
    booked: booked.map(([accountId, amount]) => ({
      accountId,
      amount,
      description: "as coded"
    })),
    exchange: exchange
      ? { gainAccountId: "gain", lossAccountId: "loss" }
      : null,
    decimalPlaces
  }).map(({ accountId, amount }) => [accountId, amount]);

const total = (lines: ReturnType<typeof adjust>) =>
  lines.reduce((sum, [, amount]) => sum + Number(amount), 0);

describe("buildBillAdjustmentLines", () => {
  it("sends nothing when both sides booked the bill alike", () => {
    expect(
      adjust([line("grni", 100), line("payables", -100)], [["85", 100]])
    ).toEqual([]);
  });

  it("moves a price difference off the coded account to where Carbon put it", () => {
    expect(
      adjust(
        [
          line("grni", 100),
          line("stock", 6),
          line("variance", 4),
          line("payables", -110)
        ],
        [["85", 110]]
      )
    ).toEqual([
      ["stock", 6],
      ["variance", 4],
      [remoteAccountKey("85"), -10]
    ]);
  });

  it("moves a bill coded to another account onto received-not-invoiced", () => {
    expect(
      adjust([line("grni", 100), line("payables", -100)], [["62", 100]])
    ).toEqual([
      ["grni", 100],
      [remoteAccountKey("62"), -100]
    ]);
  });

  it("takes a price below the order's back out of stock", () => {
    expect(
      adjust(
        [line("grni", 100), line("stock", -10), line("payables", -90)],
        [["85", 90]]
      )
    ).toEqual([
      ["grni", 10],
      ["stock", -10]
    ]);
  });

  it("reverses itself for the void, whose lines are the other way round", () => {
    const lines = [
      line("grni", 100),
      line("stock", 10),
      line("payables", -110)
    ];
    const posted = adjust(lines, [["62", 110]]);
    const voided = adjust(
      lines.map((row) => ({ ...row, amount: -row.amount })),
      [["62", 110]]
    );
    expect(voided).toEqual(
      posted.map(([account, amount]) => [account, -Number(amount)])
    );
    expect(total(voided)).toBe(0);
  });

  it("nets Carbon accounts that are one account in the accounting system", () => {
    expect(
      buildBillAdjustmentLines({
        lines: [line("a", 60), line("b", 40), line("payables", -100)],
        payablesAccountIds: new Set(["payables"]),
        remoteAccountOf: () => "85",
        booked: [{ accountId: "85", amount: 100, description: "" }],
        exchange: null,
        decimalPlaces: 2
      })
    ).toEqual([]);
  });

  it("nets a credit line of the bill, such as a rebate, with its own sign", () => {
    expect(
      adjust(
        [line("grni", 100), line("variance", -5), line("payables", -95)],
        [
          ["85", 100],
          ["61", -5]
        ]
      )
    ).toEqual([]);
  });

  it("keeps an account with no mapping, so the push can name it", () => {
    expect(
      adjust([line("unmapped", 100), line("payables", -100)], [["85", 100]])
    ).toEqual([
      ["unmapped", 100],
      [remoteAccountKey("85"), -100]
    ]);
  });

  it("balances to the cent when Carbon's lines carry more decimals", () => {
    const lines = adjust(
      [
        line("grni", 33.33333, "1"),
        line("grni", 33.33333, "2"),
        line("stock", 33.33334),
        line("payables", -100)
      ],
      [["62", 100]]
    );
    expect(total(lines)).toBeCloseTo(0, 10);
  });

  it("sends nothing for a difference below the base currency's smallest unit", () => {
    const lines = [line("grni", 100.4), line("payables", -100.4)];
    expect(adjust(lines, [["85", 100]], false, 0)).toEqual([]);
    expect(adjust(lines, [["85", 100]], false, 2)).toEqual([["grni", 0.4]]);
  });

  it.each([
    ["more than Carbon", 112, "loss", 2],
    ["less than Carbon", 108, "gain", -2]
  ])(
    "gives the exchange account the difference when the bill was booked at %s",
    (_, booked, account, amount) => {
      const lines = [line("grni", 110), line("payables", -110)];
      const posted = adjust(lines, [["85", booked]], true);
      expect(posted).toContainEqual([account, amount]);
      expect(total(posted)).toBeCloseTo(0, 10);

      const voided = adjust(
        lines.map((row) => ({ ...row, amount: -row.amount })),
        [["85", booked]],
        true
      );
      expect(voided).toContainEqual([account, -amount]);
    }
  );
});

describe("bookedAmounts", () => {
  const coding = [40, 60].map((amount) => ({
    accountId: "85",
    accountName: null,
    amount
  }));

  it("takes a bill's amounts as they are", () => {
    expect(bookedAmounts(coding, 100, 2)).toEqual([40, 60]);
  });

  it("rounds to a base currency without decimals", () => {
    const thirds = [33.3, 33.3, 33.4].map((amount) => ({
      accountId: "85",
      accountName: null,
      amount
    }));
    expect(bookedAmounts(thirds, 100, 0)).toEqual([33, 33, 34]);
  });
});

describe("isBookedBillCurrent", () => {
  const coded = (...amounts: number[]) =>
    amounts.map((amount) => ({ accountId: "85", accountName: null, amount }));

  // Carbon converted the bill at its own rate of 1.08.
  describe("a bill held in its own currency", () => {
    const current = (
      held: number,
      exchangeRate: number,
      coding: number[],
      decimalPlaces = 2
    ) =>
      isBookedBillCurrent({
        held,
        exchangeRate,
        coding: coded(...coding),
        payables: round(
          coding.reduce((sum, amount) => sum + amount, 0) * 1.08,
          decimalPlaces
        ),
        decimalPlaces
      });

    it("is current at the coded amount, whatever Carbon's rate", () => {
      expect(current(110, 1.1, [60, 50])).toBe(true);
    });

    // 100 held against 110 coded is 110.00 against Carbon's 118.80, 7% off:
    // the old bill before an edit.
    it("is not current when an edit changed it by less than a quarter", () => {
      expect(current(100, 1.1, [110])).toBe(false);
    });

    // 100.01 × 0.9 = 90.009 and 100 × 0.9 = 90: the same in whole units.
    it("compares at the base currency's decimals when it has none", () => {
      expect(current(100.01, 0.9, [100], 0)).toBe(true);
      expect(current(100.01, 0.9, [100], 2)).toBe(false);
    });

    // 100.01 × 0.307 = 30.703 and 100 × 0.307 = 30.700.
    it("compares at the base currency's decimals when it has three", () => {
      expect(current(100.01, 0.307, [100], 3)).toBe(false);
      expect(current(100.01, 0.307, [100], 2)).toBe(true);
    });
  });

  // No rate to check against: only a gap no exchange rate explains shows an
  // older bill.
  describe("a bill held in the base currency", () => {
    it.each([
      ["the same bill at another rate", 85.4, 86.81, true],
      ["a bill before its quantity was raised", 8.54, 86.81, false],
      ["no amount", 0, 86.81, false]
    ])("%s", (_, held, payables, current) => {
      expect(
        isBookedBillCurrent({
          held,
          exchangeRate: null,
          coding: coded(payables),
          payables,
          decimalPlaces: 2
        })
      ).toBe(current);
    });
  });
});

describe("readExternalBillCoding", () => {
  it.each([
    ["no metadata", null],
    ["a bill Carbon sent", { pushed: true }],
    ["a damaged record", { importedBill: { coding: "all of it" } }]
  ])("reads nothing from %s", (_, metadata) => {
    expect(readExternalBillCoding(metadata)).toBeNull();
  });
});
