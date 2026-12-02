// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, test } from "vitest";
import { movingAverageUnitCost } from "~/modules/shared/shared.service";

describe("movingAverageUnitCost", () => {
  test("blends a receipt into the stock on hand", () => {
    // 10 on hand at 10, 10 received for 200.
    expect(
      movingAverageUnitCost({
        onHand: 10,
        unitCost: 10,
        quantity: 10,
        value: 200
      })
    ).toBe(15);
  });

  test("takes the receipt's own cost when nothing is on hand", () => {
    expect(
      movingAverageUnitCost({
        onHand: 0,
        unitCost: 10,
        quantity: 10,
        value: 200
      })
    ).toBe(20);
  });

  test("spreads a price variance over the units on hand", () => {
    // 4 on hand at 10 take an 8 write-up: 12 a unit.
    expect(
      movingAverageUnitCost({ onHand: 4, unitCost: 10, quantity: 0, value: 8 })
    ).toBe(12);
  });

  test("takes units out at their own cost", () => {
    // A voided receipt of 10 for 200 out of 20 on hand at 15.
    expect(
      movingAverageUnitCost({
        onHand: 20,
        unitCost: 15,
        quantity: -10,
        value: -200
      })
    ).toBe(10);
  });

  test("takes the receipt's own cost into negative stock", () => {
    // 5 shipped before any were received, then 10 received for 200. Blending
    // the -5 at 10 read 30; for 20, (−50 + 20) / 5 read a negative cost.
    expect(
      movingAverageUnitCost({
        onHand: -5,
        unitCost: 10,
        quantity: 10,
        value: 200
      })
    ).toBe(20);
    expect(
      movingAverageUnitCost({
        onHand: -5,
        unitCost: 10,
        quantity: 10,
        value: 20
      })
    ).toBe(2);
  });

  test("keeps the cost when units leave negative stock", () => {
    expect(
      movingAverageUnitCost({
        onHand: -5,
        unitCost: 10,
        quantity: -2,
        value: -20
      })
    ).toBe(10);
  });

  test("keeps the cost when nothing is left on hand", () => {
    expect(
      movingAverageUnitCost({
        onHand: 10,
        unitCost: 15,
        quantity: -10,
        value: -200
      })
    ).toBe(15);
    expect(
      movingAverageUnitCost({ onHand: 0, unitCost: 15, quantity: 0, value: 8 })
    ).toBe(15);
  });

  test("reverses all of a return's value at the precision of the stored rate", () => {
    const change = {
      onHand: 3,
      unitCost: 33.33333,
      value: -100,
      reversingSalesReturn: true
    };
    expect(movingAverageUnitCost({ ...change, quantity: -3 })).toBe(33.33333);
    expect(movingAverageUnitCost({ ...change, quantity: -2 })).toBe(0);
    expect(() =>
      movingAverageUnitCost({ ...change, quantity: -3, value: -100.0001 })
    ).toThrow(/no stock/);
    expect(() =>
      movingAverageUnitCost({ ...change, quantity: -2, value: -100.0001 })
    ).toThrow(/negative Average cost/);
  });

  test("retains the established rate when voiding into negative on-hand", () => {
    expect(
      movingAverageUnitCost({
        onHand: -1,
        unitCost: 12,
        quantity: -1,
        value: -20,
        reversingSalesReturn: true
      })
    ).toBe(12);
  });
});
