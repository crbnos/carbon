// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  parseAbsolute,
  parseDate,
  toCalendarDate
} from "@internationalized/date";
import { round } from "../precision";
import {
  compareBy,
  compareInstant,
  compareNumber,
  compareText,
  quantity,
  toInstant
} from "./shared";
import {
  PRODUCTION_RECORD_FORMAT_VERSION,
  type ProductionRecordData,
  type ProductionRecordMaterial,
  type ProductionRecordOutputLot,
  type ProductionRecordPurchase,
  type ProductionRecordScrap,
  type ProductionRecordStep,
  type ProductionRecordV1,
  type RecordInstant
} from "./types";

function dayOf(
  value: RecordInstant | null | undefined,
  timeZone: string
): string | null {
  if (value === null || value === undefined) return null;
  return toCalendarDate(parseAbsolute(toInstant(value), timeZone)).toString();
}

// Names come from free-text columns, so "Test " and "Test" are one person.
function trimmed(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

function unique(values: (string | null | undefined)[]): string[] {
  const kept = new Set<string>();
  for (const value of values) {
    const text = trimmed(value);
    if (text) kept.add(text);
  }
  return [...kept].sort(compareText);
}

function earliest(values: (RecordInstant | null)[]): RecordInstant | null {
  let first: RecordInstant | null = null;
  for (const value of values) {
    if (value === null) continue;
    if (first === null || compareInstant(value, first) < 0) first = value;
  }
  return first;
}

function customFieldText(
  field: ProductionRecordData["customFields"][number]
): string | null {
  const { value } = field;
  if (value === null || value === undefined) return null;
  const recordName = trimmed(field.recordName);
  if (recordName) return recordName;
  const text =
    typeof value === "string"
      ? value.trim()
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (!text) return null;
  // The snapshot is language-neutral: Yes and No in English.
  if (field.isBoolean) {
    if (text === "on" || text === "true") return "Yes";
    if (text === "off" || text === "false") return "No";
  }
  if (field.isDate && /^\d{4}-\d{2}-\d{2}/.test(text)) {
    return text.slice(0, 10);
  }
  return text;
}

type StepRef = { label: string; index: number };
type MaterialRow = ProductionRecordMaterial & { stepIndex: number | null };

const NO_RANK = 9999;

export function buildProductionRecord(
  data: ProductionRecordData,
  options: { timeZone: string }
): ProductionRecordV1 {
  const { timeZone } = options;

  // Make method rank: the root first, then the others by creation.
  const rankOf = new Map<string, number>();
  const root = data.makeMethods.find((m) => m.parentMaterialId === null);
  if (root) rankOf.set(root.id, 0);
  data.makeMethods
    .filter((m) => m !== root)
    .sort((a, b) =>
      compareBy(
        compareInstant(a.createdAt, b.createdAt),
        compareText(a.id, b.id)
      )
    )
    .forEach((m, i) => {
      rankOf.set(m.id, i + 1);
    });
  const rank = (id: string | null) =>
    (id === null ? undefined : rankOf.get(id)) ?? NO_RANK;

  const operations = [...data.operations].sort((a, b) =>
    compareBy(
      compareNumber(rank(a.jobMakeMethodId), rank(b.jobMakeMethodId)),
      compareNumber(quantity(a.order), quantity(b.order)),
      compareText(a.id, b.id)
    )
  );
  const stepOf = new Map<string, StepRef>();
  operations.forEach((operation, index) => {
    const name =
      trimmed(operation.description) ??
      trimmed(operation.processName) ??
      "Operation";
    stepOf.set(operation.id, { label: `${index + 1}. ${name}`, index });
  });
  const stepRef = (operationId: string | null) =>
    operationId === null ? undefined : stepOf.get(operationId);

  // Tracked materials, net of give-backs.
  const materialById = new Map(data.materials.map((m) => [m.id, m]));
  type TrackedNet = {
    row: ProductionRecordData["consumed"][number];
    net: number;
  };
  const tracked = new Map<string, TrackedNet>();
  const keyOf = (m: {
    jobMaterialId: string | null;
    trackedEntityId: string;
  }) => `${m.jobMaterialId ?? ""}|${m.trackedEntityId}`;
  for (const row of data.consumed) {
    const key = keyOf(row);
    const existing = tracked.get(key);
    if (existing) existing.net += quantity(row.quantity);
    else tracked.set(key, { row, net: quantity(row.quantity) });
  }
  for (const row of data.returned) {
    const existing = tracked.get(keyOf(row));
    if (existing) existing.net -= quantity(row.quantity);
  }
  const keptTracked = [...tracked.values()].filter(({ net }) => round(net) > 0);

  const trackedRows = new Map<string, MaterialRow>();
  for (const { row, net } of keptTracked) {
    const material =
      row.jobMaterialId === null
        ? undefined
        : materialById.get(row.jobMaterialId);
    const step = stepRef(material?.jobOperationId ?? null);
    const description = trimmed(material?.description) ?? row.itemName;
    const merged: MaterialRow = {
      step: step?.label ?? null,
      item: row.itemReadableId,
      description,
      batch: row.batch,
      unit: row.itemUnit,
      quantity: round(net),
      stepIndex: step?.index ?? null
    };
    const mergeKey = JSON.stringify([
      merged.step,
      merged.item,
      merged.batch,
      merged.unit,
      merged.description
    ]);
    const existing = trackedRows.get(mergeKey);
    if (existing)
      existing.quantity = round(existing.quantity + merged.quantity);
    else trackedRows.set(mergeKey, merged);
  }

  // Untracked materials: one row per drawn item, or per line counted by its issued quantity.
  const untrackedRows: MaterialRow[] = [];
  for (const row of data.untrackedConsumption) {
    const q = quantity(row.quantity);
    if (q <= 0) continue;
    const step = stepRef(row.jobOperationId);
    untrackedRows.push({
      step: step?.label ?? null,
      item: row.itemReadableId,
      description: trimmed(row.description) ?? row.itemName,
      batch: null,
      unit: row.unit,
      quantity: q,
      stepIndex: step?.index ?? null
    });
  }

  // Material order (unit and description only break ties, so the order never depends on input).
  const stepIndexOrder = (index: number | null) =>
    index === null ? Number.POSITIVE_INFINITY : index;
  const materialRows = [...trackedRows.values(), ...untrackedRows].sort(
    (a, b) =>
      compareBy(
        compareNumber(stepIndexOrder(a.stepIndex), stepIndexOrder(b.stepIndex)),
        compareText(a.item, b.item),
        compareText(a.batch, b.batch),
        compareNumber(a.quantity, b.quantity),
        compareText(a.unit, b.unit),
        compareText(a.description, b.description)
      )
  );

  const steps: ProductionRecordStep[] = operations.map((operation) => {
    const { label, index } = stepOf.get(operation.id)!;
    const events = data.events.filter((e) => e.jobOperationId === operation.id);
    const first = earliest(events.map((e) => e.startTime));
    const materials: string[] = [];
    for (const row of materialRows) {
      if (row.stepIndex !== index) continue;
      const text = `${row.item ?? ""}${row.batch ? ` (${row.batch})` : ""}`;
      if (text && !materials.includes(text)) materials.push(text);
    }
    return {
      step: label,
      firstDate: dayOf(first, timeZone),
      people: unique(events.map((e) => e.employeeName)),
      equipment: unique(events.map((e) => e.workCenterName)),
      materials
    };
  });

  // Scrap. An operation scraps what its make method makes, in that item's unit;
  // the root (or an unknown method) is the job's item in the job's unit.
  const jobItem = {
    item: data.job.itemReadableId,
    name: data.job.itemName,
    unit: data.job.unitOfMeasureCode
  };
  const madeItemOf = new Map(
    data.makeMethods.map((m) => [
      m.id,
      m.parentMaterialId === null
        ? jobItem
        : { item: m.itemReadableId, name: m.itemName, unit: m.itemUnit }
    ])
  );
  const methodOfOperation = new Map(
    data.operations.map((o) => [o.id, o.jobMakeMethodId])
  );
  const madeItem = (operationId: string | null) => {
    const methodId =
      operationId === null ? null : methodOfOperation.get(operationId);
    return (methodId ? madeItemOf.get(methodId) : undefined) ?? jobItem;
  };
  type ScrapRow = ProductionRecordScrap & { stepIndex: number | null };
  const scrapRows: ScrapRow[] = [];
  for (const row of data.operationScrap) {
    const q = quantity(row.quantity);
    if (q <= 0) continue;
    const step = stepRef(row.jobOperationId);
    const made = madeItem(row.jobOperationId);
    scrapRows.push({
      date: dayOf(row.createdAt, timeZone)!,
      step: step?.label ?? null,
      item: made.item,
      description: trimmed(made.name),
      batch: null,
      reason: row.reason,
      unit: made.unit,
      quantity: q,
      stepIndex: step?.index ?? null
    });
  }
  for (const row of data.materialScrap) {
    const q = quantity(row.quantity);
    if (q <= 0) continue;
    const step = stepRef(row.jobOperationId);
    scrapRows.push({
      date: dayOf(row.createdAt, timeZone)!,
      step: step?.label ?? null,
      item: row.itemReadableId,
      description: trimmed(row.itemName),
      batch: row.batch,
      reason: row.reason,
      unit: row.itemUnit,
      quantity: q,
      stepIndex: step?.index ?? null
    });
  }
  scrapRows.sort((a, b) =>
    compareBy(
      compareText(a.date, b.date),
      compareNumber(stepIndexOrder(a.stepIndex), stepIndexOrder(b.stepIndex)),
      compareText(a.item, b.item),
      compareText(a.batch, b.batch),
      compareNumber(a.quantity, b.quantity),
      compareText(a.reason, b.reason),
      compareText(a.unit, b.unit),
      compareText(a.description, b.description)
    )
  );

  // One lot per batch and storage unit as shown: split lots share a batch number.
  const lotByName = new Map<string, ProductionRecordOutputLot>();
  for (const row of data.outputs) {
    const key = JSON.stringify([row.batch, row.storageUnitName]);
    const existing = lotByName.get(key);
    if (existing) {
      existing.quantity = round(existing.quantity + quantity(row.quantity));
    } else {
      lotByName.set(key, {
        batch: row.batch,
        storageUnit: row.storageUnitName,
        quantity: quantity(row.quantity)
      });
    }
  }
  // Untracked output received to no storage unit has nothing to list.
  const lots: ProductionRecordOutputLot[] = [...lotByName.values()]
    .filter(
      (lot) =>
        lot.quantity > 0 && (lot.batch !== null || lot.storageUnit !== null)
    )
    .sort((a, b) =>
      compareBy(
        compareText(a.batch, b.batch),
        compareText(a.storageUnit, b.storageUnit),
        compareNumber(a.quantity, b.quantity)
      )
    );

  // Purchases: tracked lots with a receipt only (untracked issues have no receipt
  // link). A merged lot shows the receipts of the lots merged into it.
  const purchases = new Map<string, ProductionRecordPurchase>();
  for (const { row } of keptTracked) {
    const receipts =
      row.receiptReadableId === null
        ? data.mergedReceipts.filter(
            (receipt) => receipt.trackedEntityId === row.trackedEntityId
          )
        : [row];
    for (const receipt of receipts) {
      if (receipt.receiptReadableId === null) continue;
      const key = JSON.stringify([
        row.itemReadableId,
        row.batch,
        receipt.receiptReadableId
      ]);
      if (purchases.has(key)) continue;
      purchases.set(key, {
        item: row.itemReadableId,
        description: row.itemName,
        batch: row.batch,
        receipt: receipt.receiptReadableId,
        purchaseOrder:
          receipt.receiptSourceDocument === "Purchase Order"
            ? receipt.receiptSourceDocumentReadableId
            : null
      });
    }
  }

  const startDate =
    dayOf(earliest(data.events.map((e) => e.startTime)), timeZone) ??
    dayOf(data.job.releasedDate, timeZone);
  const endDate = dayOf(data.job.completedDate, timeZone);
  // An admin edit can log every event after completion: then no duration fits.
  const spanDays =
    startDate && endDate
      ? parseDate(endDate).compare(parseDate(startDate)) + 1
      : null;
  const durationDays = spanDays !== null && spanDays > 0 ? spanDays : null;

  const customFields = data.customFields
    .flatMap((field) => {
      const value = customFieldText(field);
      return value === null
        ? []
        : [{ name: field.name, sortOrder: field.sortOrder, value }];
    })
    .sort((a, b) =>
      compareBy(
        compareNumber(a.sortOrder, b.sortOrder),
        compareText(a.name, b.name),
        compareText(a.value, b.value)
      )
    )
    .map(({ name, value }) => ({ name, value }));

  const { company } = data;
  const address = [
    company.addressLine1,
    company.addressLine2,
    [trimmed(company.postalCode), trimmed(company.city)]
      .filter(Boolean)
      .join(" "),
    company.stateProvince,
    company.countryCode
  ]
    .map(trimmed)
    .filter((line): line is string => line !== null);

  return {
    formatVersion: PRODUCTION_RECORD_FORMAT_VERSION,
    company: {
      name: trimmed(company.name) ?? company.name,
      address,
      taxId: company.taxId,
      vatNumber: company.vatNumber
    },
    job: {
      jobId: data.job.jobId,
      item: data.job.itemReadableId,
      itemName: trimmed(data.job.itemName),
      quantity: quantity(data.job.quantity),
      unit: data.job.unitOfMeasureCode,
      location: trimmed(data.job.locationName),
      startDate,
      endDate,
      durationDays,
      customFields
    },
    materials: materialRows.map(({ stepIndex: _, ...row }) => row),
    steps,
    scrap: scrapRows.map(({ stepIndex: _, ...row }) => row),
    output: {
      completedDate: endDate,
      quantity: quantity(data.job.quantityComplete),
      unit: data.job.unitOfMeasureCode,
      lots
    },
    purchases: [...purchases.values()].sort((a, b) =>
      compareBy(
        compareText(a.item, b.item),
        compareText(a.batch, b.batch),
        compareText(a.receipt, b.receipt)
      )
    )
  };
}
