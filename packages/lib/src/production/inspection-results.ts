// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The one writer of inspection results: the API (a device or a station
// script) and the MES (an operator entering a result) both record through
// `recordInspectionResult`, so the rules cannot drift between them.

import { createHash } from "node:crypto";
import type { Database } from "@carbon/database";
import { lockInTransaction } from "@carbon/database/advisory-lock";
import {
  type Kysely,
  type KyselyDatabase,
  withTransaction
} from "@carbon/database/client";
import { classify } from "@carbon/database/database-error";
import { sendTableChange } from "@carbon/database/realtime-send";
import { findStoredObjects } from "@carbon/database/storage-objects";
import { getCompanyPrivateBucket } from "@carbon/files";
import {
  checkInspectionResult,
  type InspectionOutcome,
  type InspectionVerdict,
  inspectionOutcome,
  parseInspectionSpec,
  type ResultFileInput
} from "@carbon/utils/inspection-spec";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readOperationUnitFacts, resolveWorkUnit } from "./work-unit-resolve";

type Client = SupabaseClient<Database>;

/**
 * Which step a result is for. A station names the unit by serial number and
 * the step by its key; a job without serials names the job and which of its
 * units (`unitIndex`, from 0). The MES names the step and unit it shows, and
 * for a part without serials the record set on screen (`unitIndex`), as every
 * MES step record does.
 */
export type InspectionResultTarget =
  | { serialNumber: string; stepKey: string }
  | { jobId: string; stepKey: string; unitIndex?: number | null }
  | {
      jobOperationStepId: string;
      trackedEntityId?: string | null;
      unitIndex?: number | null;
    };

/**
 * The API's target: a unit's serial number, or a job without serials and the
 * unit's number on it (from 1), plus the step's key.
 */
export function inspectionTargetOf(target: {
  serialNumber?: string;
  jobId?: string;
  unit?: number;
  stepKey: string;
}): InspectionResultTarget {
  return target.serialNumber
    ? { serialNumber: target.serialNumber, stepKey: target.stepKey }
    : {
        jobId: target.jobId ?? "",
        stepKey: target.stepKey,
        unitIndex: target.unit === undefined ? null : target.unit - 1
      };
}

export type RecordInspectionResultInput = {
  idempotencyKey: string;
  target: InspectionResultTarget;
  position?: string | null;
  /** The caller's attempt number (Kolver's `num_#`); else the next one. */
  attempt?: number | null;
  occurredAt?: string | null;
  verdict?: InspectionVerdict | null;
  metrics?: Record<string, number>;
  data?: Record<string, unknown> | null;
  /** Why a failed result failed, for the operator. Only on a Fail. */
  failureReason?: string | null;
  files?: ResultFileInput[];
  /** Who sent it: 'mes', or the station's name such as 'kolver-seating'. */
  source: string;
};

export type InspectionResultRefusal = {
  category: "validation" | "notFound" | "conflict" | "rule";
  message: string;
};

export type InspectionResultRow = {
  id: string;
  jobId: string;
  jobOperationStepId: string;
  unitIndex: number;
  stepKey: string | null;
  trackedEntityId: string | null;
  position: string | null;
  attempt: number;
  verdict: InspectionVerdict;
  verdictSource: "Caller" | "Limits";
  metrics: unknown;
  data: unknown;
  failureReason: string | null;
  source: string;
  idempotencyKey: string;
  occurredAt: string;
  createdAt: string;
  createdBy: string;
};

export type RecordedInspectionResult = {
  result: InspectionResultRow;
  files: {
    id: string;
    captureId: string;
    label: string;
    path: string;
    contentType: string | null;
  }[];
  /** The step's state for this unit after the result. */
  outcome: InspectionOutcome;
  /** True when the idempotency key was already recorded with this request. */
  replayed: boolean;
};

type Outcome<T> =
  | { data: T; error: null }
  | { data: null; error: InspectionResultRefusal };

const refuse = (
  category: InspectionResultRefusal["category"],
  message: string
): Outcome<never> => ({ data: null, error: { category, message } });

class Refusal extends Error {
  readonly refusal: InspectionResultRefusal;
  constructor(refusal: InspectionResultRefusal) {
    super(refusal.message);
    this.refusal = refusal;
  }
}

/** JSON with sorted keys, so the same request always hashes the same. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function inspectionRequestHash(
  input: RecordInspectionResultInput
): string {
  const { idempotencyKey: _key, ...request } = input;
  return createHash("sha256").update(canonicalJson(request)).digest("hex");
}

const RESULT_COLUMNS = [
  "id",
  "jobId",
  "jobOperationStepId",
  "unitIndex",
  "stepKey",
  "trackedEntityId",
  "position",
  "attempt",
  "verdict",
  "verdictSource",
  "metrics",
  "data",
  "failureReason",
  "source",
  "idempotencyKey",
  "requestHash",
  "occurredAt",
  "createdAt",
  "createdBy"
] as const;

type TargetStep = {
  id: string;
  operationId: string;
  jobId: string;
  type: Database["public"]["Enums"]["procedureStepType"];
  key: string | null;
  inspectionSpec: unknown;
  status: string;
};

/**
 * The job step a target names, and the unit it is for. A step key matching
 * more than one step (a rework copy of the operation) takes the one In
 * Progress; when that still leaves several, the caller must say which.
 */
async function resolveTarget(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  target: InspectionResultTarget
): Promise<Outcome<{ step: TargetStep; trackedEntityId: string | null }>> {
  const steps = db
    .selectFrom("jobOperationStep as s")
    .innerJoin("jobOperation as o", "o.id", "s.operationId")
    .select([
      "s.id",
      "s.operationId",
      "s.type",
      "s.key",
      "s.inspectionSpec",
      "o.jobId",
      "o.status"
    ])
    .where("s.companyId", "=", companyId);

  let trackedEntityId: string | null = null;
  let candidates: TargetStep[];
  if ("jobOperationStepId" in target) {
    trackedEntityId = target.trackedEntityId ?? null;
    candidates = await steps
      .where("s.id", "=", target.jobOperationStepId)
      .execute();
  } else if ("serialNumber" in target) {
    const units = await db
      .selectFrom("trackedEntity")
      .select(["id", "attributes"])
      .where("companyId", "=", companyId)
      .where("readableId", "=", target.serialNumber)
      .limit(2)
      .execute();
    if (units.length === 0) {
      return refuse(
        "notFound",
        `Serial number '${target.serialNumber}' not found`
      );
    }
    if (units.length > 1) {
      return refuse(
        "conflict",
        `Serial number '${target.serialNumber}' names more than one unit`
      );
    }
    const unit = units[0]!;
    const makeMethodId = (unit.attributes as Record<string, unknown> | null)?.[
      "Job Make Method"
    ];
    if (typeof makeMethodId !== "string") {
      return refuse(
        "notFound",
        `Serial number '${target.serialNumber}' is not made on a job`
      );
    }
    trackedEntityId = unit.id;
    candidates = await steps
      .where("o.jobMakeMethodId", "=", makeMethodId)
      .where("s.key", "=", target.stepKey)
      .execute();
  } else {
    candidates = await steps
      .where("o.jobId", "=", target.jobId)
      .where("s.key", "=", target.stepKey)
      .execute();
  }

  if (candidates.length === 0) {
    return refuse(
      "notFound",
      "stepKey" in target
        ? `No step with key '${target.stepKey}' on this ${"serialNumber" in target ? "unit's job" : "job"}`
        : "Job operation step not found"
    );
  }
  const inProgress = candidates.filter((c) => c.status === "In Progress");
  const chosen =
    candidates.length === 1
      ? candidates
      : inProgress.length === 1
        ? inProgress
        : candidates;
  if (chosen.length > 1) {
    return refuse(
      "conflict",
      `Step key matches ${chosen.length} steps (operations ${chosen.map((c) => c.operationId).join(", ")}); start the right operation or give each step its own key`
    );
  }
  return { data: { step: chosen[0]!, trackedEntityId }, error: null };
}

/**
 * The unit's place in the axis (step records are keyed by it) and the unit
 * the result is stored against. A unit the caller named is kept only when it
 * is checked: a unit of this operation, or one the serial lookup found in the
 * company. A part without serials has no unit to look up: its index is the
 * one the caller names (the MES's record set on screen, as `recordStep` keys
 * its records; a station's unit number), within the operation's quantity. A
 * station must name it once the operation makes more than one.
 */
async function resolveUnit(
  client: Client,
  companyId: string,
  operationId: string,
  target: {
    trackedEntityId: string | null;
    foundBySerial: boolean;
    unitIndex: number | null;
  },
  channel: "api" | "mes"
): Promise<Outcome<{ unitIndex: number; trackedEntityId: string | null }>> {
  const { trackedEntityId, foundBySerial } = target;
  const recordSet = target.unitIndex ?? 0;
  if (trackedEntityId) {
    const work = await resolveWorkUnit({
      client,
      companyId,
      operationId,
      requestedUnitId: trackedEntityId,
      // An operator records on a unit open here, as every MES step record
      // does. A device's result may arrive after the unit is complete.
      mode: channel === "mes" ? "require" : "member"
    });
    if (work.kind === "refuse") return refuse("rule", work.message);
    if (work.kind === "unit") {
      return {
        data: { unitIndex: work.unitIndex, trackedEntityId },
        error: null
      };
    }
    return {
      data: {
        unitIndex: recordSet,
        trackedEntityId: foundBySerial ? trackedEntityId : null
      },
      error: null
    };
  }
  const facts = await readOperationUnitFacts(client, {
    companyId,
    operationIds: [operationId]
  });
  const fact = facts?.get(operationId);
  if (!fact) return refuse("notFound", "Job operation not found");
  if (fact.serial) {
    return refuse("validation", "This part is serial: name the serial number");
  }
  const units = fact.operationQuantity ?? 1;
  if (target.unitIndex === null && channel === "api" && units > 1) {
    return refuse(
      "validation",
      `This operation makes ${units} units: name the unit, from 1`
    );
  }
  if (recordSet + 1 > Math.max(units, 1)) {
    return refuse(
      "validation",
      `Unit ${recordSet + 1} is not on this operation: it makes ${units}`
    );
  }
  return { data: { unitIndex: recordSet, trackedEntityId: null }, error: null };
}

async function readRecorded(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  row: InspectionResultRow & { requestHash: string },
  requestHash: string
): Promise<Outcome<RecordedInspectionResult>> {
  if (row.requestHash !== requestHash) {
    return refuse(
      "conflict",
      `Idempotency key '${row.idempotencyKey}' was already used for a different result`
    );
  }
  const [resultFiles, siblings, step] = await Promise.all([
    readResultFiles(db, companyId, [row.id]),
    readUnitResults(db, companyId, row.jobOperationStepId, row.unitIndex),
    db
      .selectFrom("jobOperationStep")
      .select("inspectionSpec")
      .where("id", "=", row.jobOperationStepId)
      .executeTakeFirst()
  ]);
  const { requestHash: _hash, ...result } = row;
  const files = resultFiles.map(({ resultId: _resultId, ...file }) => file);
  return {
    data: {
      result,
      files,
      outcome: inspectionOutcome(
        parseInspectionSpec(step?.inspectionSpec) ?? { positions: [] },
        siblings
      ),
      replayed: true
    },
    error: null
  };
}

function readResultFiles(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  resultIds: string[]
) {
  return db
    .selectFrom("jobOperationStepResultFile")
    .select(["id", "resultId", "captureId", "label", "path", "contentType"])
    .where("companyId", "=", companyId)
    .where("resultId", "in", resultIds)
    .orderBy("sortOrder")
    .execute();
}

function readUnitResults(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  jobOperationStepId: string,
  unitIndex: number
) {
  return db
    .selectFrom("jobOperationStepResult")
    .select(["position", "attempt", "verdict"])
    .where("companyId", "=", companyId)
    .where("jobOperationStepId", "=", jobOperationStepId)
    .where("unitIndex", "=", unitIndex)
    .execute();
}

function findByIdempotencyKey(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  idempotencyKey: string
) {
  return db
    .selectFrom("jobOperationStepResult")
    .select(RESULT_COLUMNS)
    .where("companyId", "=", companyId)
    .where("idempotencyKey", "=", idempotencyKey)
    .executeTakeFirst() as Promise<
    (InspectionResultRow & { requestHash: string }) | undefined
  >;
}

/**
 * Records one attempt at one position of one unit, in one transaction: the
 * result and its files are written, and once every position of the unit has
 * a result its step record is written with the unit's pass/fail. Until then
 * the unit has no step record, so every screen that reads "recorded" from
 * the record keeps reading it right.
 *
 * Safe to retry: the same idempotency key with the same request returns the
 * first answer (`replayed`); with a different request it is refused. Results
 * for one unit's step queue on a transaction lock on that unit and step;
 * results for different units never wait on each other.
 *
 * `channel` says who is calling: the API takes a step whose source is device
 * or either, the MES one whose source is operator or either.
 */
export async function recordInspectionResult(
  deps: { db: Kysely<KyselyDatabase>; client: Client },
  args: {
    companyId: string;
    userId: string;
    channel: "api" | "mes";
    input: RecordInspectionResultInput;
  }
): Promise<Outcome<RecordedInspectionResult>> {
  const { db, client } = deps;
  const { companyId, userId, channel, input } = args;
  const requestHash = inspectionRequestHash(input);

  // A retry of a recorded result answers before anything is checked again:
  // the spec may have changed since.
  const existing = await findByIdempotencyKey(
    db,
    companyId,
    input.idempotencyKey
  );
  if (existing) return readRecorded(db, companyId, existing, requestHash);

  const resolved = await resolveTarget(db, companyId, input.target);
  if (resolved.error) return resolved;
  const { step, trackedEntityId } = resolved.data;

  const spec = parseInspectionSpec(step.inspectionSpec);
  if (step.type !== "Inspection" || !spec) {
    return refuse("rule", "This step does not record results");
  }
  if (channel === "api" && spec.source === "operator") {
    return refuse("rule", "This step takes results from the operator only");
  }
  if (channel === "mes" && spec.source === "device") {
    return refuse("rule", "This step takes results from a device only");
  }
  if (
    input.attempt != null &&
    (!Number.isInteger(input.attempt) || input.attempt < 1)
  ) {
    return refuse("validation", "attempt must be a whole number from 1");
  }

  const unit = await resolveUnit(
    client,
    companyId,
    step.operationId,
    {
      trackedEntityId,
      foundBySerial: "serialNumber" in input.target,
      unitIndex:
        "serialNumber" in input.target ? null : (input.target.unitIndex ?? null)
    },
    channel
  );
  if (unit.error) return unit;
  const { unitIndex } = unit.data;

  const stored = await findStoredObjects(db, {
    bucket: getCompanyPrivateBucket(companyId),
    names: (input.files ?? []).map((file) => file.path)
  });
  const checked = checkInspectionResult({
    spec,
    input,
    stored,
    pathPrefix: `${companyId}/job/${step.operationId}/${step.id}/`
  });
  if (!checked.ok) return refuse("validation", checked.refusal);
  const { result } = checked;

  try {
    const recorded = await withTransaction(db, async (trx) => {
      // One unit's results are decided one at a time: the attempt number
      // and the outcome below read every earlier result of the unit.
      await lockInTransaction(trx, inspectionResultLockKey(step.id, unitIndex));

      // A retry that passed the check above while its first request was
      // still in flight waited on the lock: it is a replay, not a new attempt
      // (with the caller's attempt number it would read as a taken attempt).
      if (await findByIdempotencyKey(trx, companyId, input.idempotencyKey)) {
        return { replayOf: true as const };
      }

      const priors = await readUnitResults(trx, companyId, step.id, unitIndex);
      const atPosition = priors.filter((p) => p.position === result.position);
      const attempt =
        input.attempt ??
        atPosition.reduce((max, p) => Math.max(max, p.attempt), 0) + 1;
      if (
        input.attempt != null &&
        atPosition.some((p) => p.attempt === attempt)
      ) {
        // A different request at a taken attempt; a replay was answered above.
        throw new Refusal({
          category: "conflict",
          message: `Attempt ${attempt}${result.position ? ` at position ${result.position}` : ""} is already recorded`
        });
      }

      const inserted = (await trx
        .insertInto("jobOperationStepResult")
        .values({
          companyId,
          jobOperationStepId: step.id,
          unitIndex,
          jobId: step.jobId,
          stepKey: step.key,
          trackedEntityId: unit.data.trackedEntityId,
          position: result.position,
          attempt,
          verdict: result.verdict,
          verdictSource: result.verdictSource,
          metrics: JSON.stringify(result.metrics),
          data: input.data == null ? null : JSON.stringify(input.data),
          failureReason: result.failureReason,
          source: input.source,
          idempotencyKey: input.idempotencyKey,
          requestHash,
          // Milliseconds, as a JS date holds them: the list's keyset cursor
          // carries this value and must match it exactly.
          occurredAt: (input.occurredAt
            ? new Date(input.occurredAt)
            : new Date()
          ).toISOString(),
          createdBy: userId
        })
        .onConflict((oc) =>
          oc.columns(["companyId", "idempotencyKey"]).doNothing()
        )
        .returning(RESULT_COLUMNS)
        .executeTakeFirst()) as
        | (InspectionResultRow & { requestHash: string })
        | undefined;

      // A concurrent request with the same key won: answer as its replay.
      if (!inserted) return { replayOf: true as const };

      const files =
        result.files.length === 0
          ? []
          : await trx
              .insertInto("jobOperationStepResultFile")
              .values(
                result.files.map((file) => ({
                  companyId,
                  resultId: inserted.id,
                  captureId: file.captureId,
                  label: file.label,
                  path: file.path,
                  fileName: file.fileName,
                  contentType: file.contentType,
                  size: file.size,
                  sortOrder: file.sortOrder,
                  createdBy: userId
                }))
              )
              .returning(["id", "captureId", "label", "path", "contentType"])
              .execute();

      const outcome = inspectionOutcome(spec, [
        ...priors,
        { position: result.position, attempt, verdict: result.verdict }
      ]);
      // Once every position is decided, the unit's step record carries its
      // pass/fail: that write is what marks the step done on every screen,
      // and what the MES listens for. A later attempt updates it.
      if (outcome.passed !== null) {
        const now = new Date().toISOString();
        await trx
          .insertInto("jobOperationStepRecord")
          .values({
            jobOperationStepId: step.id,
            index: unitIndex,
            booleanValue: outcome.passed,
            companyId,
            createdBy: userId
          })
          .onConflict((oc) =>
            oc.columns(["jobOperationStepId", "index"]).doUpdateSet({
              booleanValue: outcome.passed,
              updatedBy: userId,
              updatedAt: now
            })
          )
          .execute();
      } else {
        // Undecided again (the step gained a position since it was decided):
        // a record left behind would still read as done on every screen.
        await trx
          .deleteFrom("jobOperationStepRecord")
          .where("companyId", "=", companyId)
          .where("jobOperationStepId", "=", step.id)
          .where("index", "=", unitIndex)
          .execute();
      }

      // The MES re-reads a step when its records change. A result that does
      // not decide the step writes no record, so it says so itself.
      await sendTableChange(trx, {
        companyId,
        table: "jobOperationStepRecord",
        op: "UPDATE",
        ids: null,
        parents: {
          jobOperationStepId: [step.id],
          operationId: [step.operationId],
          jobId: [step.jobId]
        }
      });

      const { requestHash: _hash, ...row } = inserted;
      return {
        replayOf: false as const,
        recorded: { result: row, files, outcome, replayed: false }
      };
    });

    if (recorded.replayOf) {
      const winner = await findByIdempotencyKey(
        db,
        companyId,
        input.idempotencyKey
      );
      if (!winner) return refuse("conflict", "Try the request again");
      return await readRecorded(db, companyId, winner, requestHash);
    }
    return { data: recorded.recorded, error: null };
  } catch (error) {
    if (error instanceof Refusal) return { data: null, error: error.refusal };
    if (
      isUniqueViolation(error, "jobOperationStepResultFile_companyId_path_key")
    ) {
      return refuse("conflict", "A file already belongs to another result");
    }
    if (
      isUniqueViolation(
        error,
        "jobOperationStepResult_step_unit_position_attempt_key"
      )
    ) {
      return refuse(
        "conflict",
        "That attempt was recorded at the same time; send it again"
      );
    }
    throw error;
  }
}

/**
 * The transaction lock one unit's step is decided under: every write that
 * reads or changes the unit's results takes it (`lockInTransaction`).
 */
export function inspectionResultLockKey(
  jobOperationStepId: string,
  unitIndex: number
): string {
  return `inspectionResult:${jobOperationStepId}:${unitIndex}`;
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  const failure = classify(error);
  return failure?.kind === "duplicate" && failure.constraint === constraint;
}

export type UnitInspectionResult = {
  id: string;
  jobOperationStepId: string;
  unitIndex: number;
  position: string | null;
  attempt: number;
  verdict: InspectionVerdict;
  verdictSource: "Caller" | "Limits";
  metrics: Record<
    string,
    {
      value: number;
      min: number | null;
      max: number | null;
      unit: string | null;
    }
  >;
  data: Record<string, unknown> | null;
  failureReason: string | null;
  source: string;
  occurredAt: string;
  createdBy: string;
  files: {
    id: string;
    captureId: string;
    label: string;
    path: string;
    contentType: string | null;
  }[];
};

/**
 * Every result of the given steps, each with its files, newest attempt first
 * within a unit and position: what the MES and the ERP show under a step.
 * Two reads, whatever the number of steps. `unitIndex` narrows to one unit.
 */
export async function getUnitInspectionResults(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; jobOperationStepIds: string[]; unitIndex?: number }
): Promise<UnitInspectionResult[]> {
  if (args.jobOperationStepIds.length === 0) return [];
  const results = await db
    .selectFrom("jobOperationStepResult")
    .select([
      "id",
      "jobOperationStepId",
      "unitIndex",
      "position",
      "attempt",
      "verdict",
      "verdictSource",
      "metrics",
      "data",
      "failureReason",
      "source",
      "occurredAt",
      "createdBy"
    ])
    .where("companyId", "=", args.companyId)
    .where("jobOperationStepId", "in", args.jobOperationStepIds)
    .$if(args.unitIndex !== undefined, (q) =>
      q.where("unitIndex", "=", args.unitIndex!)
    )
    .orderBy("jobOperationStepId")
    .orderBy("unitIndex")
    .orderBy("position")
    .orderBy("attempt", "desc")
    .execute();
  if (results.length === 0) return [];
  const files = await readResultFiles(
    db,
    args.companyId,
    results.map((r) => r.id)
  );
  const filesByResult = Map.groupBy(files, (file) => file.resultId);
  return results.map((result) => ({
    ...(result as unknown as Omit<UnitInspectionResult, "files">),
    occurredAt: new Date(result.occurredAt).toISOString(),
    files: (filesByResult.get(result.id) ?? []).map(
      ({ resultId: _resultId, ...file }) => file
    )
  }));
}

/**
 * Deletes a unit's results for a step, with their files' rows: the undo of
 * a result step. The nightly cleanup deletes the stored objects.
 */
export async function deleteUnitInspectionResults(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; jobOperationStepId: string; unitIndex: number }
): Promise<void> {
  await db
    .deleteFrom("jobOperationStepResult")
    .where("companyId", "=", args.companyId)
    .where("jobOperationStepId", "=", args.jobOperationStepId)
    .where("unitIndex", "=", args.unitIndex)
    .execute();
}

/**
 * The step a target names and its spec, for minting upload links: the same
 * resolution `recordInspectionResult` uses, so an upload lands in the folder
 * the record will accept.
 */
export async function resolveInspectionTarget(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  target: InspectionResultTarget
): Promise<
  Outcome<{
    step: TargetStep;
    spec: NonNullable<ReturnType<typeof parseInspectionSpec>>;
    folder: string;
  }>
> {
  const resolved = await resolveTarget(db, companyId, target);
  if (resolved.error) return resolved;
  const { step } = resolved.data;
  const spec = parseInspectionSpec(step.inspectionSpec);
  if (step.type !== "Inspection" || !spec) {
    return refuse("rule", "This step does not record results");
  }
  return {
    data: {
      step,
      spec,
      folder: `${companyId}/job/${step.operationId}/${step.id}`
    },
    error: null
  };
}

/**
 * Where an uploaded result file is stored: the step's folder, a unique id,
 * then the file's name with anything outside `A-Za-z0-9._-` made `_`.
 */
export function inspectionUploadPath(
  folder: string,
  fileName: string,
  id: string
): string {
  return `${folder}/${id}-${fileName.replace(/[^A-Za-z0-9._-]+/g, "_")}`;
}

// --- Reading results across jobs --------------------------------------------

export type InspectionResultFilters = {
  stepKey?: string | null;
  jobId?: string | null;
  serialNumber?: string | null;
  position?: string | null;
  verdict?: InspectionVerdict | null;
  /** Inclusive lower bound on occurredAt (ISO 8601). */
  from?: string | null;
  /** Exclusive upper bound on occurredAt (ISO 8601). */
  to?: string | null;
};

export type ListedInspectionResult = {
  id: string;
  jobId: string;
  jobReadableId: string | null;
  jobOperationStepId: string;
  stepName: string | null;
  stepKey: string | null;
  trackedEntityId: string | null;
  serialNumber: string | null;
  position: string | null;
  attempt: number;
  verdict: InspectionVerdict;
  verdictSource: "Caller" | "Limits";
  metrics: Record<
    string,
    {
      value: number;
      min: number | null;
      max: number | null;
      unit: string | null;
    }
  >;
  data: Record<string, unknown> | null;
  failureReason: string | null;
  source: string;
  occurredAt: string;
  createdBy: string;
  files?: {
    id: string;
    captureId: string;
    label: string;
    path: string;
    contentType: string | null;
  }[];
};

function encodeCursor(row: { occurredAt: string; id: string }): string {
  return Buffer.from(JSON.stringify([row.occurredAt, row.id])).toString(
    "base64url"
  );
}

function decodeResultCursor(cursor: string): [string, string] | null {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString());
    return Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === "string" &&
      typeof value[1] === "string"
      ? [value[0], value[1]]
      : null;
  } catch {
    return null;
  }
}

/**
 * Results across jobs, oldest first, a page at a time. Keyset paging on
 * (occurredAt, id), so a page deep in the history costs the same as the
 * first, and each filter leads with an index (step key, job, serial).
 */
export async function listInspectionResults(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    filters: InspectionResultFilters;
    limit: number;
    cursor?: string | null;
    includeFiles?: boolean;
  }
): Promise<
  Outcome<{ data: ListedInspectionResult[]; nextCursor: string | null }>
> {
  const { companyId, filters } = args;
  const after = args.cursor ? decodeResultCursor(args.cursor) : null;
  if (args.cursor && !after) return refuse("validation", "cursor is not valid");

  const rows = await db
    .selectFrom("jobOperationStepResult as r")
    .innerJoin("job as j", "j.id", "r.jobId")
    .innerJoin("jobOperationStep as s", "s.id", "r.jobOperationStepId")
    .leftJoin("trackedEntity as t", (join) =>
      join
        .onRef("t.id", "=", "r.trackedEntityId")
        .onRef("t.companyId", "=", "r.companyId")
    )
    .select([
      "r.id",
      "r.jobId",
      "j.jobId as jobReadableId",
      "r.jobOperationStepId",
      "s.name as stepName",
      "r.stepKey",
      "r.trackedEntityId",
      "t.readableId as serialNumber",
      "r.position",
      "r.attempt",
      "r.verdict",
      "r.verdictSource",
      "r.metrics",
      "r.data",
      "r.failureReason",
      "r.source",
      "r.occurredAt",
      "r.createdBy"
    ])
    .where("r.companyId", "=", companyId)
    .$if(!!filters.stepKey, (q) => q.where("r.stepKey", "=", filters.stepKey!))
    .$if(!!filters.jobId, (q) => q.where("r.jobId", "=", filters.jobId!))
    // A serial number is not unique: every unit that carries it.
    .$if(!!filters.serialNumber, (q) =>
      q.where("r.trackedEntityId", "in", (eb) =>
        eb
          .selectFrom("trackedEntity")
          .select("id")
          .where("companyId", "=", companyId)
          .where("readableId", "=", filters.serialNumber!)
      )
    )
    .$if(!!filters.position, (q) =>
      q.where("r.position", "=", filters.position!)
    )
    .$if(!!filters.verdict, (q) => q.where("r.verdict", "=", filters.verdict!))
    .$if(!!filters.from, (q) => q.where("r.occurredAt", ">=", filters.from!))
    .$if(!!filters.to, (q) => q.where("r.occurredAt", "<", filters.to!))
    .$if(!!after, (q) =>
      q.where((eb) =>
        eb.or([
          eb("r.occurredAt", ">", after![0]),
          eb.and([
            eb("r.occurredAt", "=", after![0]),
            eb("r.id", ">", after![1])
          ])
        ])
      )
    )
    .orderBy("r.occurredAt")
    .orderBy("r.id")
    .limit(args.limit + 1)
    .execute();

  const page = rows.slice(0, args.limit) as unknown as ListedInspectionResult[];
  for (const row of page) {
    // The driver hands timestamps over as Date.
    row.occurredAt = new Date(row.occurredAt).toISOString();
  }
  if (args.includeFiles && page.length > 0) {
    const files = await readResultFiles(
      db,
      companyId,
      page.map((r) => r.id)
    );
    const byResult = Map.groupBy(files, (file) => file.resultId);
    for (const row of page) {
      row.files = (byResult.get(row.id) ?? []).map(
        ({ resultId: _resultId, ...file }) => file
      );
    }
  }
  const last = page[page.length - 1];
  return {
    data: {
      data: page,
      nextCursor: rows.length > args.limit && last ? encodeCursor(last) : null
    },
    error: null
  };
}
