// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  metricText,
  acceptsFile,
  checkInspectionResult,
  type InspectionSpec,
  inspectionOutcome,
  inspectionSpecSchema,
  parseInspectionSpec,
  type StoredObject,
  stepInspectionSpec,
  stepKeyColumn
} from "./inspection-spec";

const prefix = "co_1/job/op_1/step_1/";

// The Kolver seating check: 2 screws, a script that decides pass/fail.
const torque: InspectionSpec = inspectionSpecSchema.parse({
  source: "device",
  metrics: [
    {
      key: "max_torque",
      label: "Max Torque",
      unit: "N·m",
      min: 1.14,
      max: 1.26
    },
    { key: "clamp_torque", label: "Clamp Torque", unit: "N·m" },
    { key: "friction_integral", label: "Friction", max: 0.5, display: false }
  ],
  files: [
    { id: "raw", label: "Raw curve", accept: "csv", required: true },
    {
      id: "curve",
      label: "Torque curve",
      accept: "image",
      required: true,
      display: true
    },
    { id: "analysis", label: "Analysis", accept: "json" }
  ],
  positions: [
    { key: "1", label: "Screw 1" },
    { key: "2", label: "Screw 2" }
  ]
});

const stored = new Map<string, StoredObject>([
  [`${prefix}raw.csv`, { contentType: "text/csv", size: 12_000 }],
  [`${prefix}curve.png`, { contentType: "image/png", size: 40_000 }],
  [
    `${prefix}analysis.json`,
    { contentType: "application/octet-stream", size: 900 }
  ]
]);

const files = [
  { captureId: "raw", path: `${prefix}raw.csv` },
  { captureId: "curve", path: `${prefix}curve.png` }
];

describe("inspectionSpecSchema", () => {
  it("fills defaults and keeps the engineer's order", () => {
    const spec = inspectionSpecSchema.parse({
      metrics: [{ key: "a", label: "A" }]
    });
    expect(spec).toEqual({
      source: "operator",
      metrics: [
        {
          key: "a",
          label: "A",
          unit: null,
          min: null,
          max: null,
          display: true
        }
      ],
      files: [],
      positions: []
    });
  });

  it("refuses duplicate keys, a key with spaces and min above max", () => {
    const dup = inspectionSpecSchema.safeParse({
      positions: [
        { key: "P1", label: "One" },
        { key: "p1", label: "Again" }
      ]
    });
    expect(dup.success).toBe(false);
    expect(
      inspectionSpecSchema.safeParse({
        metrics: [{ key: "max torque", label: "M" }]
      }).success
    ).toBe(false);
    expect(
      inspectionSpecSchema.safeParse({
        metrics: [{ key: "m", label: "M", min: 2, max: 1 }]
      }).success
    ).toBe(false);
  });
});

describe("parseInspectionSpec / stepInspectionSpec", () => {
  it("is null for no spec and for a spec that no longer parses", () => {
    expect(parseInspectionSpec(null)).toBeNull();
    expect(parseInspectionSpec({ source: "robot" })).toBeNull();
    expect(parseInspectionSpec(torque)).toEqual(torque);
  });

  it("keeps a spec only on an Inspection step, and stores an empty operator spec as null", () => {
    expect(stepInspectionSpec("Measurement", torque)).toBeNull();
    expect(stepInspectionSpec("Inspection", undefined)).toBeUndefined();
    expect(
      stepInspectionSpec("Inspection", {
        source: "operator",
        metrics: [],
        files: [],
        positions: []
      })
    ).toBeNull();
    expect(stepInspectionSpec("Inspection", torque)).toBe(torque);
  });

  it("stores an empty key as null and leaves an unsent key alone", () => {
    expect(stepKeyColumn(undefined)).toEqual({});
    expect(stepKeyColumn("  ")).toEqual({ key: null });
    expect(stepKeyColumn(" seating ")).toEqual({ key: "seating" });
  });
});

describe("acceptsFile", () => {
  it("trusts storage's type, and the name only for a generic type", () => {
    expect(acceptsFile("csv", "a.csv", "text/csv")).toBe(true);
    expect(acceptsFile("image", "a.png", "text/csv")).toBe(false);
    expect(acceptsFile("json", "a.json", "application/octet-stream")).toBe(
      true
    );
    expect(acceptsFile("json", "a.bin", null)).toBe(false);
    expect(acceptsFile("any", "a.bin", null)).toBe(true);
  });
});

describe("checkInspectionResult", () => {
  const check = (input: Parameters<typeof checkInspectionResult>[0]["input"]) =>
    checkInspectionResult({ spec: torque, input, stored, pathPrefix: prefix });

  it("takes the caller's verdict and snapshots each metric's limits", () => {
    const out = check({
      position: "2",
      verdict: "Fail",
      metrics: { max_torque: 1.2026 },
      files: [
        ...files,
        { captureId: "analysis", path: `${prefix}analysis.json` }
      ]
    });
    expect(out).toEqual({
      ok: true,
      result: {
        position: "2",
        verdict: "Fail",
        verdictSource: "Caller",
        failureReason: null,
        metrics: {
          max_torque: { value: 1.2026, min: 1.14, max: 1.26, unit: "N·m" }
        },
        files: [
          expect.objectContaining({
            captureId: "raw",
            label: "Raw curve",
            fileName: "raw.csv",
            sortOrder: 0
          }),
          expect.objectContaining({ captureId: "curve", sortOrder: 1 }),
          expect.objectContaining({ captureId: "analysis", sortOrder: 2 })
        ]
      }
    });
  });

  it("decides the verdict from the limits when none is sent", () => {
    const pass = check({
      position: "1",
      metrics: { max_torque: 1.2, friction_integral: 0.4 },
      files
    });
    expect(pass.ok && pass.result).toMatchObject({
      verdict: "Pass",
      verdictSource: "Limits"
    });
    const fail = check({
      position: "1",
      metrics: { max_torque: 1.2, friction_integral: 0.57 },
      files
    });
    expect(fail.ok && fail.result).toMatchObject({
      verdict: "Fail",
      // The limits name the metric that failed the result.
      failureReason: "Friction 0.57 is above 0.5"
    });
    expect(pass.ok && pass.result.failureReason).toBeNull();
  });

  it("keeps the caller's failure reason on a failed result", () => {
    const fail = check({
      position: "2",
      verdict: "Fail",
      failureReason: "  cross_thread: once-per-rev oscillation 7.11% > 2%  ",
      files
    });
    expect(fail.ok && fail.result.failureReason).toBe(
      "cross_thread: once-per-rev oscillation 7.11% > 2%"
    );
  });

  it("refuses a failure reason on a passing result", () => {
    expect(
      check({ position: "1", verdict: "Pass", failureReason: "no", files })
    ).toEqual({
      ok: false,
      refusal: "Only a failed result takes a failureReason"
    });
  });

  it("refuses a limits verdict while a limited metric is missing", () => {
    expect(
      check({ position: "1", metrics: { max_torque: 1.2 }, files })
    ).toEqual({
      ok: false,
      refusal:
        "Send a verdict or every metric with limits (missing: friction_integral)"
    });
  });

  it("refuses a result without a verdict when no metric has limits", () => {
    const unlimited = inspectionSpecSchema.parse({
      source: "device",
      metrics: [{ key: "clamp_torque", label: "Clamp Torque" }],
      files: [{ id: "curve", label: "Torque curve", accept: "image" }]
    });
    expect(
      checkInspectionResult({
        spec: unlimited,
        input: { files: [files[1]!] },
        stored,
        pathPrefix: prefix
      })
    ).toEqual({
      ok: false,
      refusal: "Send a verdict: this step has no metrics with limits"
    });
  });

  it.each([
    [{ verdict: "Pass" as const, files }, "Name the position"],
    [
      { position: "9", verdict: "Pass" as const, files },
      "Position '9' is not part of this step"
    ],
    [
      {
        position: "1",
        verdict: "Pass" as const,
        metrics: { torque: 1 },
        files
      },
      "Metric 'torque' is not part of this step"
    ],
    [
      { position: "1", verdict: "Pass" as const, files: files.slice(0, 1) },
      "Missing file: Torque curve"
    ],
    [
      {
        position: "1",
        verdict: "Pass" as const,
        files: [...files, { captureId: "raw", path: `${prefix}raw.csv` }]
      },
      "Send one file for 'Raw curve'"
    ],
    [
      {
        position: "1",
        verdict: "Pass" as const,
        files: [
          { captureId: "raw", path: "co_1/job/op_1/other/raw.csv" },
          files[1]!
        ]
      },
      "File 'Raw curve' is not in this step's folder"
    ],
    [
      {
        position: "1",
        verdict: "Pass" as const,
        files: [
          { captureId: "raw", path: `${prefix}../step_2/raw.csv` },
          files[1]!
        ]
      },
      "File 'Raw curve' is not in this step's folder"
    ],
    [
      {
        position: "1",
        verdict: "Pass" as const,
        files: [{ captureId: "raw", path: `${prefix}missing.csv` }, files[1]!]
      },
      "File 'Raw curve' was not uploaded"
    ],
    [
      {
        position: "1",
        verdict: "Pass" as const,
        files: [{ captureId: "raw", path: `${prefix}curve.png` }, files[1]!]
      },
      "File 'Raw curve' is not a csv file"
    ]
  ])("refuses %j", (input, refusal) => {
    expect(check(input)).toEqual({ ok: false, refusal });
  });

  it("refuses a position on a step without positions, and oversized data", () => {
    const flat: InspectionSpec = { ...torque, positions: [], files: [] };
    expect(
      checkInspectionResult({
        spec: flat,
        input: { position: "1", verdict: "Pass" },
        stored,
        pathPrefix: prefix
      })
    ).toEqual({ ok: false, refusal: "This step has no positions" });
    expect(
      checkInspectionResult({
        spec: flat,
        input: { verdict: "Pass", data: { blob: "x".repeat(70_000) } },
        stored,
        pathPrefix: prefix
      })
    ).toEqual({ ok: false, refusal: "'data' is larger than 64 KB" });
  });
});

describe("inspectionOutcome", () => {
  it("waits until every position has a result, then the latest attempts decide", () => {
    const first = inspectionOutcome(torque, [
      { position: "1", attempt: 1, verdict: "Pass" }
    ]);
    expect(first.passed).toBeNull();
    expect(first.positions.map((p) => p.state)).toEqual(["Pass", "Waiting"]);

    const retried = inspectionOutcome(torque, [
      { position: "1", attempt: 1, verdict: "Pass" },
      { position: "2", attempt: 2, verdict: "Pass" },
      { position: "2", attempt: 1, verdict: "Fail" }
    ]);
    expect(retried.passed).toBe(true);
    expect(retried.positions[1]).toEqual({
      key: "2",
      label: "Screw 2",
      state: "Pass",
      attempts: 2
    });

    const failed = inspectionOutcome(torque, [
      { position: "1", attempt: 1, verdict: "Pass" },
      { position: "2", attempt: 1, verdict: "Fail" }
    ]);
    expect(failed.passed).toBe(false);
  });

  it("treats a step without positions as one slot and ignores history at removed positions", () => {
    expect(inspectionOutcome({ positions: [] }, []).passed).toBeNull();
    expect(
      inspectionOutcome({ positions: [] }, [
        { position: null, attempt: 1, verdict: "Pass" }
      ]).passed
    ).toBe(true);
    expect(
      inspectionOutcome({ positions: [{ key: "1", label: "One" }] }, [
        { position: "1", attempt: 1, verdict: "Pass" },
        { position: "old", attempt: 1, verdict: "Fail" }
      ]).passed
    ).toBe(true);
  });
});

describe("metricText", () => {
  it("shows a reading to at most 4 decimals, without trailing zeros", () => {
    expect(metricText(0.9140066221988008)).toBe("0.914");
    expect(metricText(1.2026)).toBe("1.2026");
    expect(metricText(1693)).toBe("1693");
    expect(metricText(0.00004)).toBe("0");
  });
});
