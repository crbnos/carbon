// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The result shape and the closed-lot rules every part of the inspection
// engine (`./quality.ts`) shares.
import { sql, type Transaction } from "kysely";
import type { KyselyDatabase } from "./client.ts";

type Ok<T> = { data: T; error: null };
type Err = {
  data: null;
  error: { message: string; blockers?: unknown; cause?: unknown };
};
export type Result<T> = Ok<T> | Err;

export function errResult(message: string, blockers?: unknown): Err {
  return { data: null, error: { message, ...(blockers ? { blockers } : {}) } };
}

export function isDatabaseError(err: unknown): boolean {
  const e = err as { code?: unknown; severity?: unknown } | null;
  return typeof e?.code === "string" && typeof e?.severity === "string";
}

export function engineErrResult(err: unknown, fallback: string): Err {
  const code = (err as { code?: unknown } | null)?.code;
  if (isDatabaseError(err) && code !== "P0001") {
    const message =
      code === "40P01" || code === "40001"
        ? "Another change was saved at the same time. Try again."
        : fallback;
    return { data: null, error: { message, cause: err } };
  }
  return errResult(err instanceof Error ? err.message : fallback);
}

export type InspectionSource = "Receipt" | "Job Operation" | "Manual";

// Terminal lot statuses. Passed/Failed/Partial are all hard-terminal: once
// dispositioned, samples and measurements are immutable (Partial is the mixed
// close — some units passed, some failed, each already routed to its outcome).
// Cancelled is a manual lot taken off the queue with no verdict, or the lot
// of a voided receipt.
export const INSPECTION_CLOSED_STATUSES = [
  "Passed",
  "Failed",
  "Partial",
  "Cancelled"
] as const;

export function isInspectionClosed(status: string): boolean {
  return (INSPECTION_CLOSED_STATUSES as readonly string[]).includes(status);
}

// A receipt lot is closed once its receipt is voided: the stock it inspects was
// never received. Accepting it made the voided serials and batches Available
// again, and rejecting an untracked lot wrote the reversed stock off a second
// time. FOR SHARE waits for a void that is running, which locks the receipt.
export async function lockInspectionSource(
  trx: Transaction<KyselyDatabase>,
  companyId: string,
  inspection: { sourceDocument: string; sourceDocumentId: string | null },
  lock: "share" | "noKeyUpdate" = "share"
): Promise<void> {
  // A pack-out posting locks its job before its production row references the
  // lot. Take that same order when saving or clearing inspection evidence.
  if (
    inspection.sourceDocument === "Job Operation" &&
    inspection.sourceDocumentId
  ) {
    await trx
      .selectFrom("job")
      .select("id")
      .where("companyId", "=", companyId)
      .where("id", "=", inspection.sourceDocumentId)
      .where(sql<boolean>`job_requires_serial_pairing(id, "companyId")`)
      .forShare()
      .execute();
    return;
  }
  if (inspection.sourceDocument !== "Receipt" || !inspection.sourceDocumentId)
    return;
  const query = trx
    .selectFrom("receipt")
    .select("status")
    .where("id", "=", inspection.sourceDocumentId)
    .where("companyId", "=", companyId);
  const receipt = await (
    lock === "share" ? query.forShare() : query.forNoKeyUpdate()
  ).executeTakeFirst();
  if (receipt?.status === "Voided") {
    throw new Error("The receipt of this inspection was voided");
  }
}

// Pack-out and inspection share the job lock. Keep the component, its costed
// source unit and the serial on the output consistent at decision and posting.
export async function operationPairingError(
  trx: Transaction<KyselyDatabase>,
  companyId: string,
  operationId: string,
  unitIds: string[],
  options: {
    expected?: Record<string, string>;
    expectedSerial?: string;
    identifyOnly?: boolean;
    inspectionId?: string;
    allowHeld?: boolean;
    quantity?: number;
  }
) {
  const {
    rows: [job]
  } = await sql<{
    id: string;
    materialId: string | null;
    itemId: string | null;
  }>`
    SELECT j.id, m.id AS "materialId", m."itemId"
    FROM "jobOperation" op
    JOIN "jobMakeMethod" mm ON mm.id = op."jobMakeMethodId" AND mm."companyId" = op."companyId"
    JOIN job j ON j.id = op."jobId" AND j."companyId" = op."companyId"
    LEFT JOIN "jobMaterial" m ON m."companyId" = j."companyId" AND m."jobId" = j.id
      AND m."jobMakeMethodId" = mm.id AND m."requiresSerialTracking" AND m.quantity = 1
      AND (m."jobOperationId" IS NULL OR m."jobOperationId" = op.id)
    WHERE op.id = ${operationId} AND op."companyId" = ${companyId}
      AND mm."parentMaterialId" IS NULL AND job_requires_serial_pairing(j.id, j."companyId")
  `.execute(trx);
  if (!job) return null;
  const invalid = await sql`
    SELECT 1 FROM unnest(${unitIds}::text[]) AS selected(id)
    LEFT JOIN "jobUnitPairing" p ON p."outputId" = selected.id AND p."jobId" = ${job.id}
      AND p."companyId" = ${companyId} AND p."releasedAt" IS NULL
    LEFT JOIN "trackedEntity" output ON output.id = selected.id AND output."companyId" = ${companyId}
    LEFT JOIN "trackedEntity" source ON source.id = p."sourceId" AND source."companyId" = p."companyId"
    WHERE (${job.materialId !== null && !options.identifyOnly} AND NOT coalesce((
      p."jobMaterialId" = ${job.materialId} AND ${options.quantity ?? 1}::numeric = 1
      AND source.status = 'Consumed' AND source.quantity = 1 AND source."readableId" = p.serial
      AND coalesce(source."itemId", CASE WHEN source."sourceDocument" = 'Item' THEN source."sourceDocumentId" END) = ${job.itemId}
      AND output.quantity = 1 AND output."readableId" = p.serial
      AND (output.status IN ('Reserved', 'Available') OR (${options.allowHeld === true} AND output.status = 'Rejected'
        AND EXISTS (SELECT 1 FROM "unitQualityHold" h WHERE h."companyId" = output."companyId" AND h."trackedEntityId" = output.id)))
    ), false))
      OR (${options.expectedSerial !== undefined} AND output."readableId" IS DISTINCT FROM nullif(${options.expectedSerial ?? null}::text, ''))
      OR (${options.expected !== undefined} AND p.id IS DISTINCT FROM nullif(${JSON.stringify(options.expected ?? {})}::jsonb ->> selected.id, ''))
      OR ((${job.materialId !== null} OR EXISTS (
        SELECT 1 FROM "jobUnitPairing" old WHERE old."companyId" = p."companyId"
          AND old."outputId" = p."outputId" AND old."releasedAt" IS NOT NULL
      )) AND (EXISTS (
        SELECT 1 FROM inspection i WHERE i.id = ${options.inspectionId ?? null} AND i."companyId" = ${companyId}
          AND selected.id = ANY(i."acceptedUnitIds") AND i."dispositionedAt" < p."createdAt"
      ) OR EXISTS (
        SELECT 1 FROM "inspectionSample" s
        WHERE s."companyId" = ${companyId} AND s."inspectionId" = ${options.inspectionId ?? null} AND s."trackedEntityId" = selected.id
          AND ((s.status <> 'Pending' AND coalesce(s."inspectedAt", s."createdAt") < p."createdAt")
            OR EXISTS (SELECT 1 FROM "inspectionMeasurement" m WHERE m."companyId" = s."companyId"
              AND m."inspectionSampleId" = s.id AND m.status <> 'Pending'
              AND coalesce(m."inspectedAt", m."createdAt") < p."createdAt"))
      )))
    LIMIT 1
  `.execute(trx);
  return invalid.rows.length
    ? "Confirm the fitted component and inspect the current unit before recording this result."
    : null;
}

export async function assertInspectionPairings(
  trx: Transaction<KyselyDatabase>,
  companyId: string,
  lot: {
    id: string;
    sourceDocument: string;
    sourceDocumentLineId: string | null;
  },
  unitIds: string[],
  options: {
    expected?: Record<string, string>;
    expectedSerial?: string;
    identifyOnly?: boolean;
    inspectionId?: string;
  }
) {
  if (
    lot.sourceDocument !== "Job Operation" ||
    !lot.sourceDocumentLineId ||
    !unitIds.length
  )
    return;
  const error = await operationPairingError(
    trx,
    companyId,
    lot.sourceDocumentLineId,
    unitIds,
    {
      ...options,
      allowHeld: true
    }
  );
  if (error) throw new Error(error);
}
