// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";
import { testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import {
  createRisk,
  insertGauge,
  saveInspectionDocument,
  setIssueStatus,
  updateGauge,
  updateIssueItemField,
  updateQualityDocumentField
} from "~/modules/quality/quality.server";
import { gaugeCalibrationPatch } from "~/modules/quality/quality.service";

// The system actor passes every gate and no handle is reachable: each refusal
// comes before anything is read or written.
const ctx = () =>
  testContext({ actor: { type: "system", onBehalfOf: "user-1" } });

const risk = {
  title: "Single-source bearing",
  source: "General",
  status: "Open",
  type: "Risk",
  severity: 3,
  likelihood: 2
} as const;

describe("a quality operation", () => {
  it.each<
    [string, () => Promise<{ isOk(): boolean; error?: { category: string } }>]
  >([
    [
      "closing an issue by its status: closing posts its dispositions",
      () => setIssueStatus(ctx(), { id: "nc-1", status: "Closed" as never })
    ],
    [
      "a negative quantity on an issue",
      () =>
        updateIssueItemField(ctx(), {
          id: "nci-1",
          field: "quantity",
          value: -3,
          expectedQuantity: 0
        })
    ],
    [
      "a document status that is not one",
      () =>
        updateQualityDocumentField(ctx(), {
          ids: ["qd-1"],
          field: "status",
          value: "Published"
        })
    ],
    [
      "legacy balloons sent without their anchors",
      () =>
        saveInspectionDocument(ctx(), {
          inspectionDocumentId: "doc-1",
          balloons: {
            create: [
              {
                tempBalloonAnchorId: "anchor-1",
                label: "1",
                xCoordinate: 0.5,
                yCoordinate: 0.5
              }
            ],
            update: [],
            delete: []
          }
        })
    ],
    [
      "a new gauge's date that is not one",
      () =>
        insertGauge(ctx(), {
          gaugeTypeId: "type-1",
          gaugeRole: "Standard",
          nextCalibrationDate: "next June"
        })
    ],
    [
      "a gauge update's date that is not one",
      () =>
        updateGauge(ctx(), { id: "g-1", lastCalibrationDate: "2026-02-30x" })
    ],
    [
      "a severity below the form's scale",
      () => createRisk(ctx(), { ...risk, severity: 0 })
    ],
    [
      "a severity above the form's scale",
      () => createRisk(ctx(), { ...risk, severity: 6 })
    ]
  ])("refuses %s", async (_case, call) => {
    expect((await call()).error?.category).toBe("validation");
  });
});

// The record and the gauge are saved in one transaction through Kysely; the
// saves, their locks and refusals are tested against the database
// (`tests/integration/quality/gauge-calibration-record.test.ts`). This is the decision
// what a calibration does to its gauge.
describe("gaugeCalibrationPatch", () => {
  const today = parseDate("2026-11-25");
  const gauge = {
    lastCalibrationDate: "2026-06-01",
    calibrationIntervalInMonths: 6,
    lastCalibrationStatus: "Out-of-Calibration" as const
  };

  it("leaves the gauge alone for a calibration older than its last", () => {
    expect(
      gaugeCalibrationPatch(
        gauge,
        { dateCalibrated: "2026-05-31", inspectionStatus: "Pass" },
        today
      )
    ).toBeNull();
  });

  it("moves the gauge's dates on a Pass, and resets its notified status", () => {
    expect(
      gaugeCalibrationPatch(
        gauge,
        { dateCalibrated: "2026-06-01", inspectionStatus: "Pass" },
        today
      )
    ).toEqual({
      gaugeCalibrationStatus: "In-Calibration",
      lastCalibrationDate: "2026-06-01",
      nextCalibrationDate: "2026-12-01",
      lastCalibrationStatus: "In-Calibration"
    });
  });

  // Six months after 2026-01-15 is 2026-07-15, before today.
  it("puts a Pass whose next date has passed out of calibration", () => {
    expect(
      gaugeCalibrationPatch(
        { ...gauge, lastCalibrationDate: null },
        { dateCalibrated: "2026-01-15", inspectionStatus: "Pass" },
        today
      )
    ).toMatchObject({
      gaugeCalibrationStatus: "Out-of-Calibration",
      nextCalibrationDate: "2026-07-15",
      lastCalibrationStatus: "In-Calibration"
    });
  });

  it("puts a Fail out of calibration and keeps the notified status", () => {
    expect(
      gaugeCalibrationPatch(
        { ...gauge, lastCalibrationStatus: "In-Calibration" },
        { dateCalibrated: "2026-11-01", inspectionStatus: "Fail" },
        today
      )
    ).toEqual({
      gaugeCalibrationStatus: "Out-of-Calibration",
      lastCalibrationDate: "2026-11-01",
      nextCalibrationDate: "2027-05-01",
      lastCalibrationStatus: "In-Calibration"
    });
  });
});
