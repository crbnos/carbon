// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { round } from "@carbon/database/precision";
import type { StoredObject } from "@carbon/database/storage-objects";
import { z } from "zod";

type ProcedureStepType = Database["public"]["Enums"]["procedureStepType"];

/**
 * What an Inspection step records for each attempt: named metrics with their
 * limits, named files, and the positions of a unit (screw holes, planes). The
 * engineer sets it; the MES and the API read it. One spec drives the record
 * service, the MES and the ERP, so all three judge a result the same way.
 */

/** Who may record a result: the operator in the MES, a device through the API, or both. */
export const INSPECTION_SOURCES = ["operator", "device", "either"] as const;
export type InspectionSource = (typeof INSPECTION_SOURCES)[number];

export const INSPECTION_FILE_TYPES = [
  "image",
  "csv",
  "json",
  "pdf",
  "any"
] as const;
export type InspectionFileType = (typeof INSPECTION_FILE_TYPES)[number];

export type InspectionMetric = {
  key: string;
  label: string;
  unit: string | null;
  min: number | null;
  max: number | null;
  /** Shown on the MES result; every metric is stored and exported. */
  display: boolean;
};

export type InspectionFile = {
  id: string;
  label: string;
  accept: InspectionFileType;
  required: boolean;
  /** An image shown on the MES result, not only linked. */
  display: boolean;
};

export type InspectionPosition = { key: string; label: string };

export type InspectionSpec = {
  source: InspectionSource;
  metrics: InspectionMetric[];
  files: InspectionFile[];
  positions: InspectionPosition[];
};

export const INSPECTION_SPEC_LIMITS = {
  metrics: 50,
  files: 20,
  positions: 100,
  /** Bytes of a result's `data` as JSON. */
  data: 64 * 1024,
  /** Characters of a failed result's reason. */
  failureReason: 500,
  /** Bytes of one result file. */
  fileSize: 50 * 1024 * 1024
} as const;

/** A key an outside system sends: no spaces, so it survives a URL or a file name. */
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const KEY_MESSAGE =
  "Use up to 64 letters, digits, '.', '_' or '-', starting with a letter or digit";

export const inspectionKeySchema = z
  .string()
  .trim()
  .regex(KEY_PATTERN, KEY_MESSAGE);

/**
 * A step's key: optional, and not unique (a method copied into a job twice
 * shares its keys). A result naming a key that matches several steps is
 * refused unless exactly one of their operations is In Progress.
 */
export const stepKeySchema = inspectionKeySchema.nullable().optional();

const limitSchema = z.number().finite().nullable().default(null);

export const inspectionMetricSchema = z
  .object({
    key: inspectionKeySchema,
    label: z.string().trim().min(1),
    unit: z.string().trim().nullable().default(null),
    min: limitSchema,
    max: limitSchema,
    display: z.boolean().default(true)
  })
  .refine((m) => m.min === null || m.max === null || m.min <= m.max, {
    message: "Min must not be above max",
    path: ["max"]
  });

export const inspectionFileSchema = z.object({
  id: inspectionKeySchema,
  label: z.string().trim().min(1),
  accept: z.enum(INSPECTION_FILE_TYPES).default("any"),
  required: z.boolean().default(false),
  display: z.boolean().default(false)
});

export const inspectionPositionSchema = z.object({
  key: inspectionKeySchema,
  label: z.string().trim().min(1)
});

export const INSPECTION_SPEC_ERRORS = {
  duplicateMetric: "Each metric needs a different key",
  duplicateFile: "Each file needs a different id",
  duplicatePosition: "Each position needs a different key"
} as const;

function unique(values: string[]): boolean {
  return new Set(values.map((v) => v.toLowerCase())).size === values.length;
}

export const inspectionSpecSchema = z
  .object({
    source: z.enum(INSPECTION_SOURCES).default("operator"),
    metrics: z
      .array(inspectionMetricSchema)
      .max(INSPECTION_SPEC_LIMITS.metrics)
      .default([]),
    files: z
      .array(inspectionFileSchema)
      .max(INSPECTION_SPEC_LIMITS.files)
      .default([]),
    positions: z
      .array(inspectionPositionSchema)
      .max(INSPECTION_SPEC_LIMITS.positions)
      .default([])
  })
  .superRefine((spec, ctx) => {
    if (!unique(spec.metrics.map((m) => m.key))) {
      ctx.addIssue({
        code: "custom",
        path: ["metrics"],
        message: INSPECTION_SPEC_ERRORS.duplicateMetric
      });
    }
    if (!unique(spec.files.map((f) => f.id))) {
      ctx.addIssue({
        code: "custom",
        path: ["files"],
        message: INSPECTION_SPEC_ERRORS.duplicateFile
      });
    }
    if (!unique(spec.positions.map((p) => p.key))) {
      ctx.addIssue({
        code: "custom",
        path: ["positions"],
        message: INSPECTION_SPEC_ERRORS.duplicatePosition
      });
    }
  });

/**
 * The stored spec, or null when the step records no results (a plain
 * Inspection: the operator's pass/fail and photos). A stored value that no
 * longer parses is null too: the step falls back to a plain Inspection rather
 * than refuse every record.
 */
export function parseInspectionSpec(value: unknown): InspectionSpec | null {
  if (value === null || value === undefined) return null;
  const parsed = inspectionSpecSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Whether the step records results (attempts) rather than one pass/fail. */
export function recordsResults(value: unknown): boolean {
  return parseInspectionSpec(value) !== null;
}

/**
 * What a step save writes to `inspectionSpec`. `undefined` leaves the stored
 * value: an API update that did not send it must not wipe it. Only an
 * Inspection step keeps a spec; an empty operator spec is stored as null.
 */
export function stepInspectionSpec(
  type: ProcedureStepType | null | undefined,
  value: InspectionSpec | null | undefined
): InspectionSpec | null | undefined {
  if (type != null && type !== "Inspection") return null;
  if (value === undefined) return undefined;
  if (value === null) return null;
  const empty =
    value.metrics.length === 0 &&
    value.files.length === 0 &&
    value.positions.length === 0 &&
    value.source === "operator";
  return empty ? null : value;
}

/** `stepInspectionSpec` as a spread for a step insert or update. */
export function inspectionSpecColumn(
  type: ProcedureStepType | null | undefined,
  value: InspectionSpec | null | undefined
): { inspectionSpec?: InspectionSpec | null } {
  const inspectionSpec = stepInspectionSpec(type, value);
  return inspectionSpec === undefined ? {} : { inspectionSpec };
}

/** The step's key as stored: trimmed, and empty is null. */
export function stepKeyColumn(key: string | null | undefined): {
  key?: string | null;
} {
  if (key === undefined) return {};
  const trimmed = key?.trim() ?? "";
  return { key: trimmed === "" ? null : trimmed };
}

// --- Judging one result --------------------------------------------------

export type InspectionVerdict = "Pass" | "Fail";
export type InspectionVerdictSource = "Caller" | "Limits";

export type MetricReading = {
  value: number;
  min: number | null;
  max: number | null;
  unit: string | null;
};

/**
 * A reading as a screen shows it: at most 4 decimals, no trailing zeros. A
 * device sends a computed value at full float precision (0.9140066221988008);
 * the stored value and the export keep it.
 */
export function metricText(value: number): string {
  return String(round(value, 4) + 0);
}

export function inLimits(reading: {
  value: number;
  min: number | null;
  max: number | null;
}): boolean {
  return (
    (reading.min === null || reading.value >= reading.min) &&
    (reading.max === null || reading.value <= reading.max)
  );
}

export type ResultFileInput = { captureId: string; path: string };

export type { StoredObject } from "@carbon/database/storage-objects";

export type ResultFileToStore = {
  captureId: string;
  label: string;
  path: string;
  fileName: string;
  contentType: string | null;
  size: number | null;
  sortOrder: number;
};

export type ResultInput = {
  position?: string | null;
  verdict?: InspectionVerdict | null;
  metrics?: Record<string, number>;
  data?: Record<string, unknown> | null;
  /** Why the result failed, in words an operator reads. Only on a Fail. */
  failureReason?: string | null;
  files?: ResultFileInput[];
};

export type CheckedResult = {
  position: string | null;
  verdict: InspectionVerdict;
  verdictSource: InspectionVerdictSource;
  metrics: Record<string, MetricReading>;
  failureReason: string | null;
  files: ResultFileToStore[];
};

const EXTENSIONS: Record<Exclude<InspectionFileType, "any">, string[]> = {
  image: [
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".gif",
    ".bmp",
    ".svg",
    ".tif",
    ".tiff"
  ],
  csv: [".csv", ".txt"],
  json: [".json"],
  pdf: [".pdf"]
};

const CONTENT_TYPES: Record<
  Exclude<InspectionFileType, "any">,
  (t: string) => boolean
> = {
  image: (t) => t.startsWith("image/"),
  csv: (t) =>
    t === "text/csv" || t === "text/plain" || t === "application/vnd.ms-excel",
  json: (t) => t === "application/json" || t === "text/json",
  pdf: (t) => t === "application/pdf"
};

/**
 * Whether a stored object is the file type a capture accepts. Storage's
 * content type decides; an upload that stored a generic type
 * (`application/octet-stream`) is judged by its name.
 */
export function acceptsFile(
  accept: InspectionFileType,
  fileName: string,
  contentType: string | null
): boolean {
  if (accept === "any") return true;
  const type = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "" && type !== "application/octet-stream") {
    return CONTENT_TYPES[accept](type);
  }
  const name = fileName.toLowerCase();
  return EXTENSIONS[accept].some((ext) => name.endsWith(ext));
}

function isUnderPrefix(path: string, prefix: string): boolean {
  return (
    path.startsWith(prefix) &&
    !path.split("/").some((segment) => segment === ".." || segment === "")
  );
}

/**
 * Checks one result against its step's spec and decides its verdict, or says
 * why it is refused. Pure: `stored` is what storage holds for the submitted
 * paths, read by the caller; `pathPrefix` is the step's upload folder.
 *
 * The verdict is the caller's when sent (a device that runs its own analysis),
 * else every metric in its limits. A metric is stored with the limits in force
 * now, so a later change to the spec never rewrites history.
 */
export function checkInspectionResult(args: {
  spec: InspectionSpec;
  input: ResultInput;
  stored: ReadonlyMap<string, StoredObject>;
  pathPrefix: string;
}): { ok: true; result: CheckedResult } | { ok: false; refusal: string } {
  const { spec, input, stored, pathPrefix } = args;
  const refuse = (refusal: string) => ({ ok: false as const, refusal });

  const position = input.position?.trim() || null;
  if (spec.positions.length > 0) {
    if (position === null) return refuse("Name the position");
    if (!spec.positions.some((p) => p.key === position)) {
      return refuse(`Position '${position}' is not part of this step`);
    }
  } else if (position !== null) {
    return refuse("This step has no positions");
  }

  const sent = input.metrics ?? {};
  const metricByKey = new Map(spec.metrics.map((m) => [m.key, m]));
  const metrics: Record<string, MetricReading> = {};
  for (const [key, value] of Object.entries(sent)) {
    const metric = metricByKey.get(key);
    if (!metric) return refuse(`Metric '${key}' is not part of this step`);
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return refuse(`Metric '${key}' must be a number`);
    }
    metrics[key] = {
      value,
      min: metric.min,
      max: metric.max,
      unit: metric.unit
    };
  }

  if (input.data != null) {
    const bytes = new TextEncoder().encode(JSON.stringify(input.data)).length;
    if (bytes > INSPECTION_SPEC_LIMITS.data) {
      return refuse(
        `'data' is larger than ${INSPECTION_SPEC_LIMITS.data / 1024} KB`
      );
    }
  }

  const fileById = new Map(spec.files.map((f) => [f.id, f]));
  const byCapture = new Map<string, ResultFileInput>();
  for (const file of input.files ?? []) {
    const capture = fileById.get(file.captureId);
    if (!capture)
      return refuse(`File '${file.captureId}' is not part of this step`);
    if (byCapture.has(file.captureId)) {
      return refuse(`Send one file for '${capture.label}'`);
    }
    if (!isUnderPrefix(file.path, pathPrefix)) {
      return refuse(`File '${capture.label}' is not in this step's folder`);
    }
    const object = stored.get(file.path);
    if (!object) return refuse(`File '${capture.label}' was not uploaded`);
    const fileName = file.path.split("/").pop() ?? file.path;
    if (!acceptsFile(capture.accept, fileName, object.contentType)) {
      return refuse(`File '${capture.label}' is not a ${capture.accept} file`);
    }
    if (object.size !== null && object.size > INSPECTION_SPEC_LIMITS.fileSize) {
      return refuse(`File '${capture.label}' is larger than 50 MB`);
    }
    byCapture.set(file.captureId, file);
  }
  const missing = spec.files
    .filter((f) => f.required && !byCapture.has(f.id))
    .map((f) => f.label);
  if (missing.length > 0) return refuse(`Missing file: ${missing.join(", ")}`);

  let verdict: InspectionVerdict;
  let verdictSource: InspectionVerdictSource;
  if (input.verdict) {
    verdict = input.verdict;
    verdictSource = "Caller";
  } else {
    // Without a verdict every limited metric must be sent: a missing reading
    // cannot pass.
    const limited = spec.metrics.filter(
      (m) => m.min !== null || m.max !== null
    );
    // With no limits there is nothing to judge by: a result the caller did
    // not judge passes nothing.
    if (limited.length === 0) {
      return refuse("Send a verdict: this step has no metrics with limits");
    }
    const unread = limited.filter((m) => !(m.key in metrics));
    if (unread.length > 0) {
      return refuse(
        `Send a verdict or every metric with limits (missing: ${unread.map((m) => m.key).join(", ")})`
      );
    }
    verdict = Object.values(metrics).every(inLimits) ? "Pass" : "Fail";
    verdictSource = "Limits";
  }

  const sentReason = input.failureReason?.trim() || null;
  if (sentReason && verdict === "Pass") {
    return refuse("Only a failed result takes a failureReason");
  }
  if (sentReason && sentReason.length > INSPECTION_SPEC_LIMITS.failureReason) {
    return refuse(
      `failureReason is longer than ${INSPECTION_SPEC_LIMITS.failureReason} characters`
    );
  }
  // A result the limits failed says which metric failed it.
  const failureReason =
    sentReason ??
    (verdict === "Fail" && verdictSource === "Limits"
      ? limitsFailureReason(spec, metrics)
      : null);

  const files = spec.files.flatMap((capture, sortOrder) => {
    const file = byCapture.get(capture.id);
    if (!file) return [];
    const object = stored.get(file.path)!;
    return [
      {
        captureId: capture.id,
        label: capture.label,
        path: file.path,
        fileName: file.path.split("/").pop() ?? file.path,
        contentType: object.contentType,
        size: object.size,
        sortOrder
      }
    ];
  });

  return {
    ok: true,
    result: { position, verdict, verdictSource, metrics, failureReason, files }
  };
}

/** "Max Torque 1.31 N·m is above 1.26; …" for each metric outside its limits. */
export function limitsFailureReason(
  spec: Pick<InspectionSpec, "metrics">,
  metrics: Record<string, MetricReading>
): string {
  const label = new Map(spec.metrics.map((m) => [m.key, m.label]));
  return Object.entries(metrics)
    .filter(([, reading]) => !inLimits(reading))
    .map(([key, r]) => {
      const value = r.unit ? `${r.value} ${r.unit}` : `${r.value}`;
      const limit =
        r.min !== null && r.value < r.min ? `below ${r.min}` : `above ${r.max}`;
      return `${label.get(key) ?? key} ${value} is ${limit}`;
    })
    .join("; ")
    .slice(0, INSPECTION_SPEC_LIMITS.failureReason);
}

// --- The step's outcome for a unit ----------------------------------------

export type PositionState = "Waiting" | "Pass" | "Fail";

export type PositionOutcome = {
  /** Null for a step with no positions. */
  key: string | null;
  label: string;
  state: PositionState;
  attempts: number;
};

export type InspectionOutcome = {
  positions: PositionOutcome[];
  /** Null while a position waits; else whether every position passed. */
  passed: boolean | null;
};

/**
 * The step's state for one unit from its results: each position is decided
 * by its latest attempt. A result at a position the spec no longer lists is
 * history and does not count.
 */
export function inspectionOutcome(
  spec: Pick<InspectionSpec, "positions">,
  results: readonly {
    position: string | null;
    attempt: number;
    verdict: InspectionVerdict;
  }[]
): InspectionOutcome {
  const slots: { key: string | null; label: string }[] =
    spec.positions.length > 0
      ? spec.positions
      : [{ key: null, label: "Result" }];

  const latest = new Map<
    string | null,
    { attempt: number; verdict: InspectionVerdict }
  >();
  const counts = new Map<string | null, number>();
  for (const r of results) {
    counts.set(r.position, (counts.get(r.position) ?? 0) + 1);
    const seen = latest.get(r.position);
    if (!seen || r.attempt > seen.attempt) latest.set(r.position, r);
  }

  const positions = slots.map((slot) => {
    const last = latest.get(slot.key);
    return {
      key: slot.key,
      label: slot.label,
      state: (last ? last.verdict : "Waiting") as PositionState,
      attempts: counts.get(slot.key) ?? 0
    };
  });
  const passed = positions.some((p) => p.state === "Waiting")
    ? null
    : positions.every((p) => p.state === "Pass");
  return { positions, passed };
}
