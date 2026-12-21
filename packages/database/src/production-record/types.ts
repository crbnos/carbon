// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";

export const PRODUCTION_RECORD_FORMAT_VERSION = 1 as const;

export type ProductionRecordStatus =
  Database["public"]["Enums"]["productionRecordStatus"];

/** A timestamptz from node-postgres (a Date) or already an ISO string. */
export type RecordInstant = string | Date;
/** NUMERIC: a number when client.ts's parser is loaded, a string when not. */
export type RecordQuantity = number | string;

export type ProductionRecordData = {
  company: {
    name: string;
    addressLine1: string | null;
    addressLine2: string | null;
    city: string | null;
    stateProvince: string | null;
    postalCode: string | null;
    countryCode: string | null;
    taxId: string | null;
    vatNumber: string | null;
  };
  job: {
    id: string;
    jobId: string;
    status: string;
    quantity: RecordQuantity | null;
    quantityComplete: RecordQuantity | null;
    unitOfMeasureCode: string | null;
    releasedDate: RecordInstant | null;
    completedDate: RecordInstant | null;
    itemId: string | null;
    itemReadableId: string | null;
    itemName: string | null;
    locationId: string | null;
    locationName: string | null;
    /** `job.customFields` as stored: values keyed by the field definition's id. */
    customFieldValues: unknown;
  };
  /** Only active definitions; the loader resolves user, customer and supplier ids to names. */
  customFields: {
    name: string;
    sortOrder: number;
    value: unknown;
    isBoolean: boolean;
    isDate: boolean;
    recordName: string | null;
  }[];
  /** Each make method with the item it makes: a sub-assembly's operation scrap names that item. */
  makeMethods: {
    id: string;
    parentMaterialId: string | null;
    createdAt: RecordInstant;
    itemId: string | null;
    itemReadableId: string | null;
    itemName: string | null;
    itemUnit: string | null;
  }[];
  operations: {
    id: string;
    jobMakeMethodId: string | null;
    order: RecordQuantity | null;
    description: string | null;
    processId: string | null;
    processName: string | null;
  }[];
  events: {
    id: string;
    jobOperationId: string;
    startTime: RecordInstant | null;
    endTime: RecordInstant | null;
    employeeId: string | null;
    employeeName: string | null;
    workCenterId: string | null;
    workCenterName: string | null;
  }[];
  materials: {
    id: string;
    jobOperationId: string | null;
    itemId: string | null;
    description: string | null;
    /** The line's own unit; null when it takes the item's. */
    unitOfMeasureCode: string | null;
  }[];
  /** The job's Consume activities: each lot or serial used, with its receipt. */
  consumed: {
    jobMaterialId: string | null;
    trackedEntityId: string;
    quantity: RecordQuantity;
    batch: string | null;
    itemReadableId: string | null;
    itemName: string | null;
    itemUnit: string | null;
    receiptId: string | null;
    receiptReadableId: string | null;
    receiptSourceDocument: string | null;
    receiptSourceDocumentId: string | null;
    receiptSourceDocumentReadableId: string | null;
  }[];
  /** The receipts of a consumed lot that has none of its own: the lots merged into it. */
  mergedReceipts: {
    trackedEntityId: string;
    receiptId: string;
    receiptReadableId: string;
    receiptSourceDocument: string | null;
    receiptSourceDocumentId: string | null;
    receiptSourceDocumentReadableId: string | null;
  }[];
  /** The job's Unconsume activities: a give-back nets the consume of the same line and lot. */
  returned: {
    jobMaterialId: string | null;
    trackedEntityId: string;
    quantity: RecordQuantity;
  }[];
  /** Stocked items: net untracked Job Consumption per item; Non-Inventory lines: quantityIssued. */
  untrackedConsumption: {
    jobOperationId: string | null;
    /** The line counted by its issued quantity; null for a ledger row. */
    jobMaterialId: string | null;
    itemId: string | null;
    quantity: RecordQuantity;
    itemReadableId: string | null;
    itemName: string | null;
    description: string | null;
    unit: string | null;
  }[];
  operationScrap: {
    id: string;
    jobOperationId: string | null;
    quantity: RecordQuantity;
    scrapReasonId: string | null;
    reason: string | null;
    createdAt: RecordInstant;
  }[];
  /** jobMaterialScrap rows, then the MES scrap of a used serial or batch; none a later Unscrap reversed. */
  materialScrap: {
    /** The jobMaterialScrap row, or the shop-floor Scrap activity. */
    id: string;
    jobOperationId: string | null;
    quantity: RecordQuantity;
    scrapReasonId: string | null;
    reason: string | null;
    createdAt: RecordInstant;
    trackedEntityId: string | null;
    batch: string | null;
    itemId: string | null;
    itemReadableId: string | null;
    itemName: string | null;
    itemUnit: string | null;
  }[];
  /** Job Receipt ledger totals per lot or serial and storage unit. */
  outputs: {
    trackedEntityId: string | null;
    batch: string | null;
    storageUnitId: string | null;
    storageUnitName: string | null;
    quantity: RecordQuantity;
  }[];
};

export type ProductionRecordCustomField = { name: string; value: string };
export type ProductionRecordMaterial = {
  step: string | null;
  item: string | null;
  description: string | null;
  batch: string | null;
  unit: string | null;
  quantity: number;
};
export type ProductionRecordStep = {
  step: string;
  firstDate: string | null;
  people: string[];
  equipment: string[];
  materials: string[];
};
export type ProductionRecordScrap = {
  date: string;
  step: string | null;
  item: string | null;
  description: string | null;
  batch: string | null;
  reason: string | null;
  unit: string | null;
  quantity: number;
};
export type ProductionRecordOutputLot = {
  batch: string | null;
  storageUnit: string | null;
  quantity: number;
};
export type ProductionRecordPurchase = {
  item: string | null;
  description: string | null;
  batch: string | null;
  receipt: string;
  purchaseOrder: string | null;
};

export type ProductionRecordV1 = {
  formatVersion: 1;
  company: {
    name: string;
    address: string[];
    taxId: string | null;
    vatNumber: string | null;
  };
  job: {
    jobId: string;
    item: string | null;
    itemName: string | null;
    quantity: number;
    unit: string | null;
    location: string | null;
    startDate: string | null;
    endDate: string | null;
    durationDays: number | null;
    customFields: ProductionRecordCustomField[];
  };
  materials: ProductionRecordMaterial[];
  steps: ProductionRecordStep[];
  scrap: ProductionRecordScrap[];
  output: {
    completedDate: string | null;
    quantity: number;
    unit: string | null;
    lots: ProductionRecordOutputLot[];
  };
  purchases: ProductionRecordPurchase[];
};
