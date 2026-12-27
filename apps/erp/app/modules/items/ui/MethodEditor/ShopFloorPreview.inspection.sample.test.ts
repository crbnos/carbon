// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  NO_ROWS,
  type PlanFeature,
  recordReading,
  recordSampleVerdict,
  samplingPlans
} from "./ShopFloorPreview.inspection.sample";

const feature = (overrides: Partial<PlanFeature>): PlanFeature => ({
  id: "f1",
  label: "1",
  description: null,
  pageNumber: 1,
  nominalValue: null,
  tolerancePlus: null,
  toleranceMinus: null,
  unit: null,
  ...overrides
});

const form = (entries: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
};

describe("samplingPlans", () => {
  it("measures a feature whose nominal is a number and passes or fails any other", () => {
    const plans = samplingPlans([
      feature({ id: "bore", nominalValue: "12.5" }),
      feature({ id: "finish", nominalValue: "No burrs" })
    ]);
    expect(plans.map((plan) => plan.inspectionFeature?.type)).toEqual([
      "Measurement",
      "Checkbox"
    ]);
  });
});

describe("recordReading", () => {
  const plans = samplingPlans([
    feature({
      id: "bore",
      nominalValue: "10",
      tolerancePlus: "0.1",
      toleranceMinus: "0.1"
    }),
    feature({ id: "finish" })
  ]);

  it("starts a sample at the position the matrix sent and judges the value against the tolerance", () => {
    const { rows, body } = recordReading(
      NO_ROWS,
      plans,
      form({ position: "2", inspectionFeatureId: "bore", value: "10.05" })
    );
    expect(rows.samples).toHaveLength(1);
    expect(rows.samples[0]?.position).toBe(2);
    expect(body.data.measurementStatus).toBe("Passed");
    expect(body.data.sampleStatus).toBe("Pending");
  });

  it("passes the sample once every feature passes and fails it on any failure", () => {
    const first = recordReading(
      NO_ROWS,
      plans,
      form({ position: "0", inspectionFeatureId: "bore", value: "10" })
    );
    const sampleId = first.body.data.sampleId;
    const passed = recordReading(
      first.rows,
      plans,
      form({ sampleId, inspectionFeatureId: "finish", passed: "true" })
    );
    expect(passed.body.data.sampleStatus).toBe("Passed");
    expect(passed.rows.samples[0]?.status).toBe("Passed");

    const failed = recordReading(
      passed.rows,
      plans,
      form({ sampleId, inspectionFeatureId: "bore", value: "10.2" })
    );
    expect(failed.body.data.sampleStatus).toBe("Failed");
    expect(failed.rows.measurements).toHaveLength(2);
  });
});

describe("recordSampleVerdict", () => {
  it("sets a whole sample's verdict when the lot has no plan", () => {
    const { rows, body } = recordSampleVerdict(
      NO_ROWS,
      form({ position: "0", status: "Failed" })
    );
    expect(body.sampleId).toBe(rows.samples[0]?.id);
    expect(rows.samples[0]?.status).toBe("Failed");
  });
});
