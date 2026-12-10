// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseAbsolute } from "@internationalized/date";
import { canonicalJson, compareText, quantity, toInstant } from "./shared";
import type {
  ProductionRecordData,
  RecordInstant,
  RecordQuantity
} from "./types";

export const PRODUCTION_RECORD_FACTS_VERSION = 1 as const;

function factInstant(value: RecordInstant | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return parseAbsolute(toInstant(value), "UTC").toAbsoluteString();
}

function factQuantity(value: RecordQuantity | null | undefined): number | null {
  return value === null || value === undefined ? null : quantity(value);
}

// Each row's key is encoded once: encoding inside the comparator costs n log n encodings.
function sortedFacts<T>(rows: T[]): T[] {
  return rows
    .map((row) => ({ key: canonicalJson(row), row }))
    .sort((a, b) => compareText(a.key, b.key))
    .map(({ row }) => row);
}

function customFieldFacts(stored: unknown): Record<string, unknown> {
  if (stored === null || typeof stored !== "object" || Array.isArray(stored)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(stored as Record<string, unknown>).filter(
      ([, value]) => value !== null && value !== undefined && value !== ""
    )
  );
}

/**
 * The facts the Job owns, by id: what "the Job changed" compares. Names,
 * the company and the time zone are left out, so a rename elsewhere or a
 * change to how the record is drawn never flags a Confirmed version.
 */
export function productionRecordFacts(data: ProductionRecordData) {
  const { job } = data;
  const purchases = new Map<
    string,
    {
      trackedEntityId: string;
      receiptId: string;
      purchaseOrderId: string | null;
    }
  >();
  for (const row of [...data.consumed, ...data.mergedReceipts]) {
    if (!row.receiptId) continue;
    const fact = {
      trackedEntityId: row.trackedEntityId,
      receiptId: row.receiptId,
      purchaseOrderId:
        row.receiptSourceDocument === "Purchase Order"
          ? row.receiptSourceDocumentId
          : null
    };
    purchases.set(canonicalJson(fact), fact);
  }

  return {
    factsVersion: PRODUCTION_RECORD_FACTS_VERSION,
    job: {
      id: job.id,
      jobId: job.jobId,
      quantity: factQuantity(job.quantity),
      quantityComplete: factQuantity(job.quantityComplete),
      unitOfMeasureCode: job.unitOfMeasureCode,
      releasedDate: factInstant(job.releasedDate),
      completedDate: factInstant(job.completedDate),
      itemId: job.itemId,
      locationId: job.locationId
    },
    customFields: customFieldFacts(job.customFieldValues),
    makeMethods: sortedFacts(
      data.makeMethods.map((m) => ({
        id: m.id,
        parentMaterialId: m.parentMaterialId,
        itemId: m.itemId
      }))
    ),
    operations: sortedFacts(
      data.operations.map((o) => ({
        id: o.id,
        jobMakeMethodId: o.jobMakeMethodId,
        order: factQuantity(o.order),
        description: o.description,
        processId: o.processId
      }))
    ),
    events: sortedFacts(
      data.events.map((e) => ({
        id: e.id,
        jobOperationId: e.jobOperationId,
        startTime: factInstant(e.startTime),
        endTime: factInstant(e.endTime),
        employeeId: e.employeeId,
        workCenterId: e.workCenterId
      }))
    ),
    materials: sortedFacts(
      data.materials.map((m) => ({
        id: m.id,
        jobOperationId: m.jobOperationId,
        itemId: m.itemId,
        description: m.description,
        unitOfMeasureCode: m.unitOfMeasureCode
      }))
    ),
    consumed: sortedFacts(
      data.consumed.map((c) => ({
        jobMaterialId: c.jobMaterialId,
        trackedEntityId: c.trackedEntityId,
        quantity: quantity(c.quantity),
        receiptId: c.receiptId
      }))
    ),
    returned: sortedFacts(
      data.returned.map((r) => ({
        jobMaterialId: r.jobMaterialId,
        trackedEntityId: r.trackedEntityId,
        quantity: quantity(r.quantity)
      }))
    ),
    untrackedConsumption: sortedFacts(
      data.untrackedConsumption.map((u) => ({
        jobOperationId: u.jobOperationId,
        jobMaterialId: u.jobMaterialId,
        itemId: u.itemId,
        quantity: quantity(u.quantity)
      }))
    ),
    operationScrap: sortedFacts(
      data.operationScrap.map((s) => ({
        id: s.id,
        jobOperationId: s.jobOperationId,
        quantity: quantity(s.quantity),
        scrapReasonId: s.scrapReasonId,
        createdAt: factInstant(s.createdAt)
      }))
    ),
    materialScrap: sortedFacts(
      data.materialScrap.map((s) => ({
        id: s.id,
        jobOperationId: s.jobOperationId,
        quantity: quantity(s.quantity),
        scrapReasonId: s.scrapReasonId,
        createdAt: factInstant(s.createdAt),
        trackedEntityId: s.trackedEntityId,
        itemId: s.itemId
      }))
    ),
    // A receipt reversed in full nets to nothing received.
    outputs: sortedFacts(
      data.outputs
        .map((o) => ({
          trackedEntityId: o.trackedEntityId,
          storageUnitId: o.storageUnitId,
          quantity: quantity(o.quantity)
        }))
        .filter((o) => o.quantity !== 0)
    ),
    purchases: sortedFacts([...purchases.values()])
  };
}

export type ProductionRecordFacts = ReturnType<typeof productionRecordFacts>;
