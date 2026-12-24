// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { sql, type Transaction } from "kysely";
import type { KyselyDatabase } from "./client.ts";
import { round } from "./precision.ts";

type Load = {
  transferId: string;
  trackedEntityId: string | null;
  projectId: string | null;
  loaded: number;
  loadedAt: number;
  complete: boolean;
  matchesJob: boolean;
  picked: number | null;
  singleLot: boolean;
  present: boolean;
};

type Balance = {
  trackedEntityId: string | null;
  projectId: string | null;
  remaining: number;
  opening: number;
  otherMovements: number;
};

type Refill =
  | { kind: "skip"; message: string }
  | { kind: "refuse"; message: string }
  | {
      kind: "ready";
      trackedEntityId: string;
      incomingId: string;
      projectId: string | null;
      remaining: number;
      loaded: number;
      elapsedDays: number;
      rate: number;
    };

/** The previous cycle ends at the incoming pick, before any automatic issue. */
export function decideRefill(
  stockTransferId: string,
  loads: readonly Load[],
  balances: readonly Balance[]
): Refill {
  const [incoming, previous] = loads;
  if (!incoming?.present)
    return { kind: "skip", message: "The transfer did not refill this bin." };
  if (incoming.transferId !== stockTransferId)
    return {
      kind: "refuse",
      message: "A newer batch has arrived in this bin."
    };
  if (
    loads.some(
      (l) =>
        !l.complete ||
        !l.matchesJob ||
        !l.singleLot ||
        l.loaded !== l.picked ||
        !l.trackedEntityId
    )
  ) {
    return {
      kind: "refuse",
      message:
        "Each load must be one completed batch transfer matching the job material and picked quantity."
    };
  }
  if (!previous && !balances.length)
    return { kind: "skip", message: "This is the first load in this bin." };
  const [balance] = balances;
  if (
    !previous?.trackedEntityId ||
    !incoming.trackedEntityId ||
    incoming.trackedEntityId === previous.trackedEntityId ||
    incoming.projectId !== previous.projectId ||
    balances.length > 1 ||
    (balance &&
      (balance.trackedEntityId !== previous.trackedEntityId ||
        balance.projectId !== previous.projectId ||
        balance.opening !== 0 ||
        balance.otherMovements !== 0))
  ) {
    return {
      kind: "refuse",
      message:
        "Cannot identify a single previous batch in this bin for the same stock owner."
    };
  }

  const remaining = balance?.remaining ?? 0;
  const elapsedDays = (incoming.loadedAt - previous.loadedAt) / 86400;
  const rate = round((previous.loaded - remaining) / elapsedDays);
  if (
    remaining < 0 ||
    remaining > previous.loaded ||
    !(elapsedDays > 0) ||
    !Number.isFinite(rate)
  ) {
    return {
      kind: "refuse",
      message: "Check the previous batch balance and the time between loads."
    };
  }
  return {
    kind: "ready",
    trackedEntityId: previous.trackedEntityId,
    incomingId: incoming.trackedEntityId,
    projectId: previous.projectId,
    remaining,
    loaded: previous.loaded,
    elapsedDays,
    rate
  };
}

/**
 * Caller holds the transfer and job locks. Count physical movement, not line
 * pointers: a partial pick mints a new lot and the line names only the last one.
 * A split unpick reverses the arrival with a Negative Adjmt. on the same document.
 */
export async function readRefill(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyId: string;
    stockTransferId: string;
    jobId: string;
    materialId: string;
    itemId: string;
    locationId: string;
    storageUnitId: string;
  }
): Promise<Refill> {
  const {
    companyId,
    stockTransferId,
    jobId,
    materialId,
    itemId,
    locationId,
    storageUnitId
  } = args;
  const { rows: loads } = await sql<Load & { entry: number }>`
    WITH arrivals AS (
      SELECT "documentId" AS "transferId", "trackedEntityId", "projectId",
             sum(quantity)::float8 AS loaded,
             max("entryNumber") FILTER (WHERE "entryType" = 'Transfer' AND quantity > 0) AS entry
      FROM "itemLedger"
      WHERE "companyId" = ${companyId} AND "locationId" = ${locationId}
        AND "storageUnitId" = ${storageUnitId} AND "itemId" = ${itemId}
        AND "documentType" = 'Direct Transfer'
        AND EXISTS (
          SELECT 1 FROM "itemLedger" arrival
          WHERE arrival."companyId" = ${companyId} AND arrival."documentId" = ${stockTransferId}
            AND arrival."locationId" = ${locationId} AND arrival."storageUnitId" = ${storageUnitId}
            AND arrival."itemId" = ${itemId} AND arrival."documentType" = 'Direct Transfer'
            AND arrival."entryType" = 'Transfer' AND arrival.quantity > 0
        )
      GROUP BY "documentId", "trackedEntityId", "projectId"
      HAVING sum(quantity) > 0 AND bool_or("entryType" = 'Transfer' AND quantity > 0)
    ), latest AS (
      SELECT *, count(*) OVER (PARTITION BY "transferId") = 1 AS "singleLot",
             bool_or("transferId" = ${stockTransferId}) OVER () AS present
      FROM arrivals ORDER BY entry DESC LIMIT 2
    )
    SELECT l.*, extract(epoch FROM il."createdAt")::float8 AS "loadedAt",
           t.status = 'Completed' AND t."completedAt" IS NOT NULL AS complete,
           p.picked, p."matchesJob"
    FROM latest l
    JOIN "itemLedger" il ON il."companyId" = ${companyId}
      AND il."locationId" = ${locationId} AND il."itemId" = ${itemId}
      AND il."storageUnitId" = ${storageUnitId} AND il."entryNumber" = l.entry
    LEFT JOIN "stockTransfer" t ON t.id = l."transferId"
      AND t."companyId" = ${companyId} AND t."locationId" = ${locationId}
    LEFT JOIN LATERAL (
      SELECT sum("pickedQuantity")::float8 AS picked,
             bool_and("requiresBatchTracking"
               AND ("jobId" IS NULL OR "jobId" = ${jobId})
               AND ("jobMaterialId" IS NULL OR "jobMaterialId" = ${materialId})) AS "matchesJob"
      FROM "stockTransferLine"
      WHERE "companyId" = ${companyId} AND "stockTransferId" = t.id
        AND "itemId" = ${itemId} AND "toStorageUnitId" = ${storageUnitId}
        AND "pickedQuantity" > 0
    ) p ON true ORDER BY l.entry DESC
  `.execute(trx);
  const [incoming, previous] = loads;
  if (!incoming || incoming.transferId !== stockTransferId)
    return decideRefill(stockTransferId, loads, []);
  // A split child normally nets to zero, but so does a return followed by
  // another operation's draw. Keep children with any unexplained movement.
  // The issue writes both rows with the same transaction timestamp. Matching
  // it prevents a later reissue of the same lot from validating an earlier draw.
  const start = previous?.entry ?? incoming.entry;
  const { rows: balances } = await sql<Balance>`
    WITH balances AS (
      SELECT il."trackedEntityId", il."projectId", sum(il.quantity)::float8 AS remaining,
             coalesce(sum(il.quantity) FILTER (WHERE il."entryNumber" < ${start}), 0)::float8 AS opening,
             bool_or(il."entryNumber" > ${start} AND il."documentType" = 'Batch Split'
               AND il.quantity > 0) AS "splitChild",
             count(*) FILTER (
               WHERE il."entryNumber" > ${start}
                 AND NOT EXISTS (
                   SELECT 1 FROM "trackedActivity" split
                   WHERE il."documentType" = 'Batch Split' AND split.id = il."documentId"
                     AND split."companyId" = ${companyId} AND split.type = 'Split'
                     AND split."sourceDocument" = 'Job Material' AND split."sourceDocumentId" = ${materialId}
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM "trackedActivityInput" ai
                   JOIN "trackedActivity" a ON a.id = ai."trackedActivityId"
                     AND a."companyId" = ai."companyId"
                   WHERE il."documentType" = 'Job Consumption' AND il."documentId" = ${jobId}
                     AND ai."companyId" = ${companyId} AND ai."trackedEntityId" = il."trackedEntityId"
                     AND ai.quantity = -il.quantity AND a.type = 'Consume'
                     AND a."createdAt" = il."createdAt"
                     AND a."sourceDocument" = 'Job Material' AND a."sourceDocumentId" = ${materialId}
                 )
             )::int AS "otherMovements"
      FROM "itemLedger" il
      WHERE il."companyId" = ${companyId} AND il."locationId" = ${locationId}
        AND il."itemId" = ${itemId} AND il."storageUnitId" = ${storageUnitId}
        AND il."entryNumber" < ${incoming.entry}
      GROUP BY il."trackedEntityId", il."projectId"
    )
    SELECT "trackedEntityId", "projectId", remaining, opening, "otherMovements"
    FROM balances
    WHERE remaining <> 0 OR ("splitChild" AND "otherMovements" > 0) OR (
      "trackedEntityId" = ${previous?.trackedEntityId ?? null}
      AND "projectId" IS NOT DISTINCT FROM ${previous?.projectId ?? null}::text
    )
    LIMIT 2
  `.execute(trx);
  return decideRefill(stockTransferId, loads, balances);
}
