// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A work-instruction step result recorded for one unit (`recordStep`) or
// deleted (`deleteOperatorStepRecord`), with the photos and the correction it
// triggers. One body for the MES's record window
// (`apps/mes/app/services/step-record.server.ts`) and the ERP's
// `production_recordJobOperationStep`. The caller queues the backflush of the
// parts the step owns (the `step-record-backflush` job) once it is recorded.

import type { Database } from "@carbon/database";
import { lockInTransaction } from "@carbon/database/advisory-lock";
import {
  type Kysely,
  type KyselyDatabase,
  type KyselyTx,
  withTransaction
} from "@carbon/database/client";
import { classify } from "@carbon/database/database-error";
import { Result } from "@carbon/database/postgrest";
import { findStoredObjects } from "@carbon/database/storage-objects";
import { getCompanyPrivateBucket } from "@carbon/files";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import { recordsResults } from "@carbon/utils/inspection-spec";
import {
  checkStepFiles,
  isCurrentStepFile,
  type StepFileInput,
  type StepFileToStore,
  submittedStepFiles
} from "@carbon/utils/photo-captures";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import {
  deleteUnitInspectionResults,
  inspectionResultLockKey
} from "./inspection-results";
import {
  abilityRefusal,
  type FloorRefusal,
  floorRefusal,
  unitRefusal
} from "./refusal";
import { inspectionFailedResult } from "./shop-floor";
import { resolveWorkUnit } from "./work-unit-resolve";

const log = getLogger("lib", "step-record");

/**
 * Undoes a step record and, for a result step, the unit's results with it,
 * in one transaction. Only the record's author may undo it. The record's step
 * files go with it (the foreign key cascades); their storage objects are left
 * for the nightly cleanup.
 */
export async function deleteStepRecord(
  db: Kysely<KyselyDatabase>,
  args: { id: string; companyId: string; userId: string }
): Promise<{ deleted: boolean }> {
  return withTransaction(db, async (trx) => {
    // A record's step and unit never change, so they are read before the
    // lock; the delete below re-checks the author where one is required.
    const record = await trx
      .selectFrom("jobOperationStepRecord as r")
      .innerJoin("jobOperationStep as s", (join) =>
        join
          .onRef("s.id", "=", "r.jobOperationStepId")
          .onRef("s.companyId", "=", "r.companyId")
      )
      .select(["r.jobOperationStepId", "r.index", "s.inspectionSpec"])
      .where("r.id", "=", args.id)
      .where("r.companyId", "=", args.companyId)
      .executeTakeFirst();
    if (!record) return { deleted: false };
    // A result step's record is written by the results (often a device's,
    // under its API key's author), never typed by one operator: any operator
    // the operation admits may clear it, to fire the unit again from scratch.
    const anyAuthor = recordsResults(record.inspectionSpec);
    // The lock a result takes to decide this unit's step: an undo waits for a
    // result in flight, and a later result reads what the undo left.
    await lockInTransaction(
      trx,
      inspectionResultLockKey(record.jobOperationStepId, record.index)
    );
    let remove = trx
      .deleteFrom("jobOperationStepRecord")
      .where("id", "=", args.id)
      .where("companyId", "=", args.companyId);
    if (!anyAuthor) remove = remove.where("createdBy", "=", args.userId);
    const deleted = await remove.executeTakeFirst();
    if (deleted.numDeletedRows === 0n) return { deleted: false };
    await deleteUnitInspectionResults(trx, {
      companyId: args.companyId,
      jobOperationStepId: record.jobOperationStepId,
      unitIndex: record.index
    });
    return { deleted: true };
  });
}

type StepRecordFiles = {
  stepRecordId: string;
  files: StepFileToStore[];
  // The step's current list: a file for a view it no longer has is history.
  photoCaptures: unknown;
};

/**
 * Makes each record's step files the list given. A file kept with the same
 * path and photo capture keeps its row, so its createdBy and createdAt stand;
 * the rest are deleted and the new ones inserted. A file for a view the step
 * no longer lists is history and is left alone. A removed file's storage
 * object is left for the nightly cleanup, which removes unreferenced photos.
 * Call it after the records' upsert in the same transaction: the upsert holds
 * each record's row lock, so a second record of the same step waits.
 */
async function writeStepFiles(
  trx: KyselyTx,
  args: { companyId: string; userId: string; records: StepRecordFiles[] }
): Promise<void> {
  if (args.records.length === 0) return;
  const key = (stepRecordId: string, path: string, photoCaptureId: unknown) =>
    `${stepRecordId}\n${path}\n${photoCaptureId ?? ""}`;

  const existing = await trx
    .selectFrom("jobOperationStepRecordFile")
    .select(["id", "stepRecordId", "path", "photoCaptureId", "sortOrder"])
    .where(
      "stepRecordId",
      "in",
      args.records.map((record) => record.stepRecordId)
    )
    .where("companyId", "=", args.companyId)
    .execute();
  const photoCapturesByRecord = new Map(
    args.records.map((record) => [record.stepRecordId, record.photoCaptures])
  );
  // Only the files of the step's current views are this record's to change.
  const managed = existing.filter((file) =>
    isCurrentStepFile(
      photoCapturesByRecord.get(file.stepRecordId),
      file.photoCaptureId
    )
  );

  const wanted = new Map(
    args.records.flatMap((record) =>
      record.files.map(
        (file) =>
          [
            key(record.stepRecordId, file.path, file.photoCaptureId),
            file
          ] as const
      )
    )
  );
  const existingKeys = new Set(
    existing.map((file) =>
      key(file.stepRecordId, file.path, file.photoCaptureId)
    )
  );

  const removed = managed.filter(
    (file) =>
      !wanted.has(key(file.stepRecordId, file.path, file.photoCaptureId))
  );
  const renumbered = managed.flatMap((file) => {
    const next = wanted.get(
      key(file.stepRecordId, file.path, file.photoCaptureId)
    );
    return next && next.sortOrder !== file.sortOrder
      ? [{ id: file.id, sortOrder: next.sortOrder }]
      : [];
  });
  const inserted = args.records.flatMap((record) =>
    record.files
      .filter(
        (file) =>
          !existingKeys.has(
            key(record.stepRecordId, file.path, file.photoCaptureId)
          )
      )
      .map((file) => ({
        stepRecordId: record.stepRecordId,
        photoCaptureId: file.photoCaptureId,
        label: file.label,
        path: file.path,
        fileName: file.fileName,
        contentType: file.contentType,
        sortOrder: file.sortOrder,
        companyId: args.companyId,
        createdBy: args.userId
      }))
  );

  // Delete first: a new photo for a photo capture takes the unique slot the
  // replaced one held.
  if (removed.length > 0) {
    await trx
      .deleteFrom("jobOperationStepRecordFile")
      .where(
        "id",
        "in",
        removed.map((file) => file.id)
      )
      .where("companyId", "=", args.companyId)
      .execute();
  }
  const [first, ...rest] = renumbered;
  if (first) {
    await trx
      .updateTable("jobOperationStepRecordFile")
      .set((eb) => {
        const sortOrder = rest
          .reduce(
            (cases, file) =>
              cases.when("id", "=", file.id).then(file.sortOrder),
            eb.case().when("id", "=", first.id).then(first.sortOrder)
          )
          .else(eb.ref("sortOrder"))
          .end();
        return {
          sortOrder,
          updatedBy: args.userId,
          updatedAt: datetime.timestamp()
        };
      })
      .where(
        "id",
        "in",
        renumbered.map((file) => file.id)
      )
      .where("companyId", "=", args.companyId)
      .execute();
  }
  if (inserted.length > 0) {
    await trx
      .insertInto("jobOperationStepRecordFile")
      .values(inserted)
      .execute();
  }
}

/**
 * The tracked entities of a make method in UNIT-AXIS order — position `i` here is
 * the `index` every `jobOperationStepRecord` (and inspection result) for unit `i`
 * is stored under (`deriveUnits` in the MES's `~/utils/units`). So this order is not
 * cosmetic: it is the join key between a recorded value and the serial it was
 * recorded for, and it must be the same on every read, forever.
 *
 * `createdAt` alone is NOT that. `assign-serial-numbers` used to mint every
 * serial after the first in one INSERT, so they share a `createdAt`; Postgres
 * returns tied rows in physical order, and any UPDATE moves a row to the end of
 * it. Logging one serial complete therefore reshuffled the others, and the
 * values recorded at position 2 displayed under whichever serial slid into
 * position 2 — and the Assembly view then auto-completed that unit.
 *
 * The tiebreakers make the order a pure function of immutable columns:
 * `readableId` puts tied serials back in the sequence they were minted in
 * (serials are zero-padded, so text order is number order within a batch) and
 * `id` settles anything left. New serials no longer tie at all — the mint now
 * spaces their `createdAt` — so this only decides rows minted before that.
 *
 * ponytail: text order, so a batch whose counter overflowed its pad width
 * (…99 → …100 at size 2) sorts wrong among PRE-EXISTING tied rows. Sort with a
 * numeric collator in JS if that ever turns up.
 *
 * Kept in step with the ERP copy (`inventory.service.ts`), the inline copies
 * (the MES's `getJobOperationBatch` and `getStepRecordSerialNumbers`,
 * `JobHeader.tsx`)
 * and the `issue` edge function's serial-complete branch — they all index into
 * this same axis.
 */
export async function getTrackedEntitiesByMakeMethodId(
  client: SupabaseClient<Database>,
  jobMakeMethodId: string,
  companyId: string
): Promise<{
  data: Database["public"]["Tables"]["trackedEntity"]["Row"][] | null;
  error: PostgrestError | null;
}> {
  // A rework job's units are the ones it took from stock, in its own order.
  const method = await client
    .from("jobMakeMethod")
    .select("jobId, parentMaterialId, job!inner(reworkFromStock)")
    .eq("id", jobMakeMethodId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (method.error) return { data: null, error: method.error };
  if (method.data?.job?.reworkFromStock && !method.data.parentMaterialId) {
    const units = await client
      .from("jobReworkUnit")
      .select("trackedEntity(*)")
      .eq("jobId", method.data.jobId)
      .eq("companyId", companyId)
      .not("trackedEntityId", "is", null)
      .order("id", { ascending: true });
    return {
      data:
        units.data?.flatMap((unit) =>
          unit.trackedEntity ? [unit.trackedEntity] : []
        ) ?? null,
      error: units.error
    };
  }
  return client
    .from("trackedEntity")
    .select("*")
    .eq("attributes->>Job Make Method", jobMakeMethodId)
    .eq("companyId", companyId)
    .order("createdAt", { ascending: true })
    .order("readableId", { ascending: true })
    .order("id", { ascending: true });
}

/** PURE. A step's 1-based place among its operation's steps, from the step embedded with them. */
export function targetStepPosition(
  step: {
    id: string;
    jobOperation: {
      jobOperationStep: { id: string; sortOrder: number | null }[];
    } | null;
  } | null
): number | null {
  const steps = [...(step?.jobOperation?.jobOperationStep ?? [])].sort(
    (a, b) =>
      (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id)
  );
  return steps.findIndex((s) => s.id === step?.id) + 1 || null;
}

export type CorrectionSuggestion = {
  jobId: string;
  triggeredAtJobOperationId: string;
  /** The recorded result, stored as the rework's reason. */
  reason: string;
  trackedEntityId: string | null;
  suggestedJobCorrectionId: string;
  corrections: {
    id: string;
    name: string;
    returnTo: string;
    /** "Back to Op N": the target's 1-based place in the part's routing. */
    targetOperationPosition: number | null;
    /** The number of the step the repeated operation starts at; null for its first. */
    targetStepPosition: number | null;
    maxAttempts: number | null;
    /** Earlier uses of this correction by the unit. */
    uses: number;
  }[];
};

/**
 * The correction a just-recorded step result maps to, with the unit's earlier
 * uses of it, or null when the result maps to none. A List value matches a
 * mapped value; a failed Inspection matches `inspectionFailedResult`; a
 * Measurement matches "Below Minimum" or "Above Maximum".
 */
export async function getCorrectionSuggestion(
  client: SupabaseClient<Database>,
  args: {
    jobOperationStepId: string;
    index: number;
    value?: string | null;
    numericValue?: number | null;
    booleanValue?: boolean | null;
    companyId: string;
  }
): Promise<CorrectionSuggestion | null> {
  const triggers = await client
    .from("jobCorrectionTrigger")
    .select("jobCorrectionId, listValue, measurementCondition")
    .eq("jobOperationStepId", args.jobOperationStepId)
    .eq("companyId", args.companyId);
  if (triggers.error || !triggers.data?.length) return null;

  const step = await client
    .from("jobOperationStep")
    .select("type, minValue, maxValue, operationId")
    .eq("id", args.jobOperationStepId)
    .eq("companyId", args.companyId)
    .single();
  if (step.error) return null;

  let match: { jobCorrectionId: string; reason: string } | undefined;
  if (step.data.type === "List") {
    const trigger = triggers.data.find(
      (t) => args.value && t.listValue === args.value
    );
    if (trigger && args.value) {
      match = { jobCorrectionId: trigger.jobCorrectionId, reason: args.value };
    }
  } else if (step.data.type === "Inspection") {
    // An Inspection records pass or fail; its `value` is the attached file.
    const trigger =
      args.booleanValue === false
        ? triggers.data.find((t) => t.listValue === inspectionFailedResult)
        : undefined;
    if (trigger) {
      match = {
        jobCorrectionId: trigger.jobCorrectionId,
        reason: "Failed inspection"
      };
    }
  } else if (
    step.data.type === "Measurement" &&
    args.numericValue !== null &&
    args.numericValue !== undefined
  ) {
    const condition =
      step.data.minValue !== null && args.numericValue < step.data.minValue
        ? "Below Minimum"
        : step.data.maxValue !== null && args.numericValue > step.data.maxValue
          ? "Above Maximum"
          : null;
    const trigger = condition
      ? triggers.data.find((t) => t.measurementCondition === condition)
      : undefined;
    if (trigger) {
      match = {
        jobCorrectionId: trigger.jobCorrectionId,
        reason: `${args.numericValue} (${condition})`
      };
    }
  }
  if (!match) return null;

  const operation = await client
    .from("jobOperation")
    .select("id, jobId, jobMakeMethodId")
    .eq("id", step.data.operationId)
    .eq("companyId", args.companyId)
    .single();
  if (operation.error || !operation.data.jobMakeMethodId) return null;

  const [corrections, jobMakeMethod] = await Promise.all([
    // Only the correction the result maps to: a result names its fix, so
    // the operation's other corrections are not offered here.
    client
      .from("jobCorrection")
      .select(
        "id, name, returnTo, targetJobOperationId, maxAttempts, definition, targetStep:jobOperationStep!jobCorrection_targetJobOperationStepId_fkey(id, jobOperation(jobOperationStep(id, sortOrder)))"
      )
      .eq("id", match.jobCorrectionId)
      .eq("jobMakeMethodId", operation.data.jobMakeMethodId)
      .eq("companyId", args.companyId),
    client
      .from("jobMakeMethod")
      .select("requiresSerialTracking")
      .eq("id", operation.data.jobMakeMethodId)
      .eq("companyId", args.companyId)
      .single()
  ]);
  if (corrections.error || jobMakeMethod.error) return null;
  // A correction that continues with no operations would run nothing, and
  // `triggerCorrection` refuses it: it is not offered, and the record closes
  // as for an unmapped result. Re-inspect and Earlier Operation run copies.
  const startable = corrections.data.filter((correction) => {
    if (correction.returnTo !== "Continue") return true;
    const definition = correction.definition as {
      operations?: unknown[];
    } | null;
    return (definition?.operations?.length ?? 0) > 0;
  });
  if (startable.length === 0) return null;

  // A serial unit is the record's position in the unit axis.
  let trackedEntityId: string | null = null;
  const uses = new Map<string, number>();
  if (jobMakeMethod.data.requiresSerialTracking) {
    const entities = await getTrackedEntitiesByMakeMethodId(
      client,
      operation.data.jobMakeMethodId,
      args.companyId
    );
    trackedEntityId = entities.data?.[args.index]?.id ?? null;
  }
  if (trackedEntityId) {
    const scoped = await client
      .from("jobOperationTrackedEntity")
      .select("jobOperation!inner(reworkId)")
      .eq("trackedEntityId", trackedEntityId)
      .eq("companyId", args.companyId);
    const reworkIds = [
      ...new Set(
        (scoped.data ?? [])
          .map((row) => row.jobOperation?.reworkId)
          .filter((id): id is string => !!id)
      )
    ];
    if (reworkIds.length > 0) {
      const reworks = await client
        .from("rework")
        .select("jobCorrectionId")
        .in("id", reworkIds)
        .eq("companyId", args.companyId);
      for (const rework of reworks.data ?? []) {
        if (!rework.jobCorrectionId) continue;
        uses.set(
          rework.jobCorrectionId,
          (uses.get(rework.jobCorrectionId) ?? 0) + 1
        );
      }
    }
  }

  const positionById = new Map<string, number>();
  if (startable.some((correction) => correction.targetJobOperationId)) {
    const routing = await client
      .from("jobOperation")
      .select("id")
      .eq("jobMakeMethodId", operation.data.jobMakeMethodId)
      .is("reworkId", null)
      .eq("companyId", args.companyId)
      .order("order", { ascending: true });
    if (routing.error) return null;
    for (const [i, row] of routing.data.entries()) {
      positionById.set(row.id, i + 1);
    }
  }

  return {
    jobId: operation.data.jobId,
    triggeredAtJobOperationId: operation.data.id,
    reason: match.reason,
    trackedEntityId,
    suggestedJobCorrectionId: match.jobCorrectionId,
    corrections: startable.map(
      ({
        targetJobOperationId,
        targetStep,
        definition: _definition,
        ...correction
      }) => ({
        ...correction,
        targetOperationPosition: targetJobOperationId
          ? (positionById.get(targetJobOperationId) ?? null)
          : null,
        targetStepPosition: targetStepPosition(targetStep),
        uses: uses.get(correction.id) ?? 0
      })
    )
  };
}

/** A record the operator must fix: the message is shown as it is. */
class StepRecordRefusal extends Error {}

const STEP_NOT_FOUND = "Job operation step not found";

/** One step's result for one unit, as the record window sends it. */
export type StepRecordInput = {
  jobOperationStepId: string;
  index: number;
  value?: string;
  numericValue?: number;
  booleanValue?: boolean;
  userValue?: string;
  files: StepFileInput[];
  /** The page sent every photo the record keeps. An older page sends none. */
  filesSent?: boolean;
};

const RECORD_VALUE_COLUMNS = [
  "value",
  "numericValue",
  "booleanValue",
  "userValue"
] as const;

/**
 * Writes step records and their photos in one transaction, or refuses all of
 * them. The steps are read under a lock here, so the photo list a record is
 * checked against is the one it is written under, and a photo counts only if
 * storage holds it as an image. The ids come from the form and this runs
 * outside RLS: every read and write is scoped to the company.
 */
async function writeStepRecords(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    records: StepRecordInput[];
    /** The batch's member operations: a step outside them is refused. */
    operationIds?: ReadonlySet<string>;
    /** One record: fields the request did not send keep their stored value. */
    keepUnsentValues: boolean;
  }
): Promise<{ error: unknown; refusal: string | null; ids: string[] }> {
  const { companyId, userId, records } = args;
  const written = await Result.tryPromise({
    try: () =>
      withTransaction(db, async (trx) => {
        const steps = await trx
          .selectFrom("jobOperationStep")
          .select([
            "id",
            "type",
            "operationId",
            "photoCaptures",
            "inspectionSpec"
          ])
          .where("id", "in", [
            ...new Set(records.map((r) => r.jobOperationStepId))
          ])
          .where("companyId", "=", companyId)
          .forShare()
          .execute();
        const stepById = new Map(steps.map((step) => [step.id, step]));

        // The records written again, locked before their photos are read: a
        // photo a record already holds stays as it is, wherever it is stored.
        const recordKey = (jobOperationStepId: string, index: number) =>
          `${jobOperationStepId}\n${index}`;
        const existingRecords = await trx
          .selectFrom("jobOperationStepRecord")
          .select(["id", "jobOperationStepId", "index"])
          .where("companyId", "=", companyId)
          .where((eb) =>
            eb.or(
              records.map((record) =>
                eb.and([
                  eb("jobOperationStepId", "=", record.jobOperationStepId),
                  eb("index", "=", record.index)
                ])
              )
            )
          )
          .orderBy("id")
          .forUpdate()
          .execute();
        const heldFiles =
          existingRecords.length === 0
            ? []
            : await trx
                .selectFrom("jobOperationStepRecordFile")
                .select(["stepRecordId", "path", "photoCaptureId"])
                .where(
                  "stepRecordId",
                  "in",
                  existingRecords.map((record) => record.id)
                )
                .where("companyId", "=", companyId)
                .execute();
        const heldByRecord = new Map(
          existingRecords.map((existing) => [
            recordKey(existing.jobOperationStepId, existing.index),
            heldFiles.filter((file) => file.stepRecordId === existing.id)
          ])
        );

        const submitted = records.map((record) =>
          submittedStepFiles(record.files, record.value)
        );
        const stored = await findStoredObjects(trx, {
          bucket: getCompanyPrivateBucket(companyId),
          names: submitted.flat().map((file) => file.path)
        });

        const checked = records.map((record, i) => {
          const step = stepById.get(record.jobOperationStepId);
          if (
            !step ||
            (args.operationIds && !args.operationIds.has(step.operationId))
          ) {
            log.warning(
              "writeStepRecords: step not found in company or batch",
              {
                companyId,
                jobOperationStepId: record.jobOperationStepId
              }
            );
            throw new StepRecordRefusal(
              args.operationIds
                ? "A step is not part of this batch"
                : STEP_NOT_FOUND
            );
          }
          // A result step is decided by its results, one per position
          // (`recordInspectionResult`), never by a pass/fail chosen here.
          if (recordsResults(step.inspectionSpec)) {
            throw new StepRecordRefusal(
              "This step records a result for each position"
            );
          }
          const held =
            heldByRecord.get(
              recordKey(record.jobOperationStepId, record.index)
            ) ?? [];
          const sentFiles = submitted[i] ?? [];
          // An older page sends no photos, or its one photo as the value
          // (`submittedStepFiles`). With neither, its re-record keeps the
          // record's photos; only the record window removes one.
          const keepsHeldFiles =
            args.keepUnsentValues &&
            !record.filesSent &&
            sentFiles.length === 0;
          const files =
            step.type !== "Inspection"
              ? record.files
              : keepsHeldFiles
                ? held.filter((file) =>
                    isCurrentStepFile(step.photoCaptures, file.photoCaptureId)
                  )
                : sentFiles;
          const check = checkStepFiles({
            stepType: step.type,
            photoCaptures: step.photoCaptures,
            files,
            stored,
            held,
            pathPrefix: `${companyId}/job/${step.operationId}/${step.id}/`
          });
          if (!check.ok) throw new StepRecordRefusal(check.refusal);
          // The record window refuses an empty measurement; repeat it here.
          if (
            args.keepUnsentValues &&
            step.type === "Measurement" &&
            record.numericValue === undefined
          ) {
            throw new StepRecordRefusal("Enter the measurement");
          }
          // The operator chooses the result; a missing one is never a fail.
          if (step.type === "Inspection" && record.booleanValue === undefined) {
            throw new StepRecordRefusal("Choose Pass or Fail");
          }
          return { record, step, files: check.files };
        });

        const sent = (column: (typeof RECORD_VALUE_COLUMNS)[number]) =>
          !args.keepUnsentValues ||
          records.some((r) => r[column] !== undefined);
        const written = await trx
          .insertInto("jobOperationStepRecord")
          .values(
            checked.map(({ record, step }) => ({
              jobOperationStepId: record.jobOperationStepId,
              index: record.index,
              // An Inspection photo lives only in its step files.
              value: step.type === "Inspection" ? null : (record.value ?? null),
              numericValue: record.numericValue ?? null,
              booleanValue: record.booleanValue ?? null,
              userValue: record.userValue ?? null,
              companyId,
              createdBy: userId
            }))
          )
          .onConflict((oc) =>
            oc.columns(["jobOperationStepId", "index"]).doUpdateSet((eb) => ({
              ...Object.fromEntries(
                RECORD_VALUE_COLUMNS.filter(sent).map((column) => [
                  column,
                  eb.ref(`excluded.${column}`)
                ])
              ),
              createdBy: eb.ref("excluded.createdBy"),
              updatedBy: eb.ref("excluded.createdBy"),
              updatedAt: datetime.timestamp()
            }))
          )
          .returning(["id", "jobOperationStepId"])
          .execute();
        const recordIdByStep = new Map(
          written.map((row) => [row.jobOperationStepId, row.id])
        );

        await writeStepFiles(trx, {
          companyId,
          userId,
          // Only an Inspection step's photos change: a step whose type has
          // changed since keeps the photos it was recorded with.
          records: checked.flatMap(({ step, files }) => {
            const stepRecordId = recordIdByStep.get(step.id);
            return stepRecordId && step.type === "Inspection"
              ? [{ stepRecordId, files, photoCaptures: step.photoCaptures }]
              : [];
          })
        });
        return written.map((row) => row.id);
      }),
    catch: (error) => error
  });
  if (written.isOk()) return { error: null, refusal: null, ids: written.value };
  const { error } = written;
  if (error instanceof StepRecordRefusal) {
    return { error: null, refusal: error.message, ids: [] };
  }
  // The path is another record's photo.
  if (classify(error)?.kind === "duplicate") {
    return {
      error: null,
      refusal: "A photo is not part of this step",
      ids: []
    };
  }
  return { error, refusal: null, ids: [] };
}

/**
 * `refusal` is a message for the operator: a Measurement step was sent with no
 * value, or an Inspection step without its required photos.
 */
export async function insertAttributeRecord(
  db: Kysely<KyselyDatabase>,
  data: StepRecordInput & { companyId: string; createdBy: string }
) {
  const { companyId, createdBy, ...record } = data;
  return writeStepRecords(db, {
    companyId,
    userId: createdBy,
    records: [record],
    keepUnsentValues: true
  });
}

/**
 * The batch view's Record: one step written for several members in one upsert,
 * at record set 0 (batch members are never serial-tracked, so each job has one
 * set). A step outside the batch's member operations is refused.
 */
export async function insertBatchStepRecords(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: {
    batchId: string;
    companyId: string;
    createdBy: string;
    records: Omit<StepRecordInput, "index" | "filesSent">[];
  }
) {
  const members = await client
    .from("jobOperation")
    .select("id")
    .eq("jobOperationBatchId", args.batchId)
    .eq("companyId", args.companyId);
  if (members.error) return { error: members.error, refusal: null, ids: [] };

  return writeStepRecords(db, {
    companyId: args.companyId,
    userId: args.createdBy,
    records: args.records.map((record) => ({ ...record, index: 0 })),
    operationIds: new Set((members.data ?? []).map((m) => m.id)),
    keepUnsentValues: false
  });
}

export type StepRecordDeps = {
  /** Reads and writes outside RLS: every one is scoped to the company. */
  serviceRole: SupabaseClient<Database>;
  db: () => Kysely<KyselyDatabase>;
};

export type RecordedStep = {
  ok: true;
  /** The record written, or rewritten for a step already recorded for the unit. */
  id: string;
  /** The unit's place in the make method's unit axis: the record's key. */
  index: number;
  /** A result mapped to a correction asks the operator to confirm it. */
  correction: CorrectionSuggestion | null;
};

/**
 * Records one step's result for one unit. A serial step is recorded for the
 * open unit the caller names, keyed by its place in the unit axis; a caller
 * that sends only the index (an older tablet) still names the unit on a first
 * operation. Then the ability gate, the record and its photos, and the
 * correction the result maps to. The caller then queues the backflush of the
 * untracked parts the step owns.
 */
export async function recordStep(
  deps: StepRecordDeps,
  input: StepRecordInput & {
    /** The serial unit the step is recorded for. */
    trackedEntityId?: string | null;
    companyId: string;
    userId: string;
  }
): Promise<RecordedStep | FloorRefusal> {
  const { serviceRole } = deps;
  const { trackedEntityId, companyId, userId, ...record } = input;

  // A missing step is left to insertAttributeRecord's not-found refusal.
  const step = await serviceRole
    .from("jobOperationStep")
    .select("operationId")
    .eq("id", record.jobOperationStepId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (step.error) {
    return floorRefusal("internal", "Failed to read the step", {
      cause: step.error
    });
  }

  const work = step.data
    ? await resolveWorkUnit({
        client: serviceRole,
        companyId,
        operationId: step.data.operationId,
        requestedUnitId: trackedEntityId,
        legacyUnitIndex: trackedEntityId ? undefined : record.index,
        mode: "require"
      })
    : null;
  if (work?.kind === "refuse") return unitRefusal(work);
  const index = work?.kind === "unit" ? work.unitIndex : record.index;

  const refusal = step.data
    ? await abilityRefusal(serviceRole, {
        operationId: step.data.operationId,
        employeeId: userId,
        companyId
      })
    : null;
  if (refusal) return refusal;

  const written = await insertAttributeRecord(deps.db(), {
    ...record,
    index,
    companyId,
    createdBy: userId
  });
  if (written.refusal) {
    return floorRefusal(
      written.refusal === STEP_NOT_FOUND ? "notFound" : "validation",
      written.refusal
    );
  }
  const [id] = written.ids;
  if (written.error || !id) {
    return floorRefusal("internal", "Failed to record attribute", {
      cause: written.error
    });
  }

  const correction = await getCorrectionSuggestion(serviceRole, {
    jobOperationStepId: record.jobOperationStepId,
    index,
    value: record.value,
    numericValue: record.numericValue,
    booleanValue: record.booleanValue,
    companyId
  });

  return { ok: true, id, index, correction };
}

/**
 * Deletes a step record, after the ability gate of its operation, with a
 * result step's results for the unit. Only its author may delete a typed
 * record; another person's record, or one that is gone, is not found.
 */
export async function deleteOperatorStepRecord(
  deps: StepRecordDeps,
  input: { id: string; companyId: string; userId: string }
): Promise<{ ok: true; id: string } | FloorRefusal> {
  const { serviceRole } = deps;
  const record = await serviceRole
    .from("jobOperationStepRecord")
    .select("jobOperationStep(operationId)")
    .eq("id", input.id)
    .eq("companyId", input.companyId)
    .maybeSingle();
  if (record.error) {
    return floorRefusal("internal", "Failed to delete step", {
      cause: record.error
    });
  }
  const operationId = record.data?.jobOperationStep?.operationId;
  const refusal = operationId
    ? await abilityRefusal(serviceRole, {
        operationId,
        employeeId: input.userId,
        companyId: input.companyId
      })
    : null;
  if (refusal) return refusal;

  const deleted = await Result.tryPromise({
    try: () => deleteStepRecord(deps.db(), input),
    catch: (cause) => cause
  });
  if (deleted.isErr()) {
    return floorRefusal("internal", "Failed to delete step", {
      cause: deleted.error
    });
  }
  if (!deleted.value.deleted) {
    return floorRefusal("notFound", "Failed to delete step");
  }
  return { ok: true, id: input.id };
}
