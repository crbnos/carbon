// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A transfer shipment posted before shipments took a posting date: the void's
// date comes from the days its stock may have left, judged at the cutover the
// void read.

import { InvalidInputError } from "@carbon/api/errors";
import { describe, expect, test } from "vitest";
import { legacyShipmentVoidDate } from "~/modules/inventory/inventory.service";

const CUTOVER = "2026-11-01";

describe("legacyShipmentVoidDate", () => {
  test("takes the one day the stock left, with or without a cutover", () => {
    expect(legacyShipmentVoidDate(["2026-10-30"], null)).toBe("2026-10-30");
    expect(legacyShipmentVoidDate(["2026-10-30"], CUTOVER)).toBe("2026-10-30");
  });

  test("refuses a shipment whose movements cannot be found", () => {
    expect(() => legacyShipmentVoidDate([], null)).toThrow(InvalidInputError);
    expect(() => legacyShipmentVoidDate([], CUTOVER)).toThrow(
      InvalidInputError
    );
  });

  test("allows two days on or after the cutover, which both void today", () => {
    expect(legacyShipmentVoidDate(["2026-11-06", "2026-11-04"], CUTOVER)).toBe(
      "2026-11-04"
    );
    expect(legacyShipmentVoidDate([CUTOVER, "2026-11-04"], CUTOVER)).toBe(
      CUTOVER
    );
  });

  test("refuses two days that straddle the cutover", () => {
    expect(() =>
      legacyShipmentVoidDate(["2026-10-30", "2026-11-04"], CUTOVER)
    ).toThrow(InvalidInputError);
  });

  test("refuses two days before a cutover is set, when the void takes the exact date", () => {
    expect(() =>
      legacyShipmentVoidDate(["2026-10-28", "2026-10-30"], null)
    ).toThrow(InvalidInputError);
  });

  // The void then refuses it as a document dated before the cutover.
  test("gives a day before the cutover when every day is before it", () => {
    expect(legacyShipmentVoidDate(["2026-10-30", "2026-10-28"], CUTOVER)).toBe(
      "2026-10-28"
    );
  });
});
