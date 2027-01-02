// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { FileObject } from "@supabase/storage-js";
import type { StockShortage } from "#/utils/materialStock";
import type {
  getJob,
  getJobMakeMethod,
  getJobMaterialsByOperationId,
  getJobOperationById,
  getJobOperationProcedure,
  getJobOperationsByWorkCenter,
  getKanbanByJobId,
  getLocationsByCompany,
  getProductionEventsForJobOperation,
  getProductionQuantitiesForJobOperation,
  getRecentJobOperationsByEmployee,
  getTrackedEntitiesByMakeMethodId,
  getTrackedInputs,
  getUnitStepRecords
} from "./operations.service";
import type {
  getJobPartialIdTags,
  getUntaggedLogs
} from "./partial-id-tags.service";
import type {
  getInspectionGauges,
  getInspectionMeasurements,
  getInspectionSamplingPlans,
  getIssueTypesList
} from "./quality.service";

export type BaseOperation = NonNullable<
  Awaited<ReturnType<typeof getRecentJobOperationsByEmployee>>["data"]
>[number];

export type BaseOperationWithDetails = NonNullable<
  Awaited<ReturnType<typeof getJobOperationById>>["data"]
>[number];

type Durations = {
  duration: number;
  setupDuration: number;
  laborDuration: number;
  machineDuration: number;
};

export type Location = NonNullable<
  Awaited<ReturnType<typeof getLocationsByCompany>>["data"]
>[number];

export type Job = NonNullable<Awaited<ReturnType<typeof getJob>>["data"]>;

/** A bin that holds stock a line or material can draw now. `id` and `name`
 *  are null for stock in no storage unit. */
export type LiveStorageUnit = {
  id: string | null;
  name: string | null;
  quantity: number;
};

export type JobMaterial = NonNullable<
  Awaited<ReturnType<typeof getJobMaterialsByOperationId>>
>["materials"][number] & {
  isKitComponent?: boolean;
  kitParentId?: string;
  /** Set when the stock the job can draw does not cover what it still needs. */
  stockShortage?: StockShortage | null;
  /** Scrapped quantity the water spider has not brought a replacement for. */
  replacementRequested?: number;
};

export type Kanban = Awaited<ReturnType<typeof getKanbanByJobId>>["data"];

export type JobMakeMethod = NonNullable<
  Awaited<ReturnType<typeof getJobMakeMethod>>["data"]
>;

export type JobOperationStep = NonNullable<
  Awaited<ReturnType<typeof getJobOperationProcedure>>["attributes"]
>[number];

/** One operation's recorded steps of a serial unit. */
export type UnitStepRecords = NonNullable<
  Awaited<ReturnType<typeof getUnitStepRecords>>["data"]
>[number];

/** One partial ID tag of a job, as the MES tag list shows it. */
export type PartialIdTag = NonNullable<
  Awaited<ReturnType<typeof getJobPartialIdTags>>["data"]
>[number];

export type UntaggedLog = NonNullable<
  Awaited<ReturnType<typeof getUntaggedLogs>>["data"]
>[number];

export type JobOperationParameter = NonNullable<
  Awaited<ReturnType<typeof getJobOperationProcedure>>["parameters"]
>[number];

export type Operation = BaseOperation & Durations;
export type OperationWithDetails = BaseOperationWithDetails & Durations;

export type OperationSettings = {
  showCustomer: boolean;
  showDescription: boolean;
  showDueDate: boolean;
  showDuration: boolean;
  showEmployee: boolean;
  showProgress: boolean;
  showStatus: boolean;
  showThumbnail: boolean;
};

export type ProductionEvent = NonNullable<
  Awaited<ReturnType<typeof getProductionEventsForJobOperation>>["data"]
>[number];

export type ProductionQuantity = NonNullable<
  Awaited<ReturnType<typeof getProductionQuantitiesForJobOperation>>["data"]
>[number];

export type StorageItem = FileObject & {
  bucket: string;
  itemId?: string;
  // The file's full storage path when it does not live under the current job
  // (the batch view lists every member job's files).
  storagePath?: string;
};

export type TrackedEntity = NonNullable<
  Awaited<ReturnType<typeof getTrackedEntitiesByMakeMethodId>>["data"]
>[number] & {
  /** Set by `getTrackedEntitiesForOperation`; false = the operation applies to other units. */
  inOperationScope?: boolean;
  completedOperationId?: string;
};

export type TrackedInput = NonNullable<
  Awaited<ReturnType<typeof getTrackedInputs>>["data"]
>[number];

export type WorkCenter = NonNullable<
  Awaited<ReturnType<typeof getJobOperationsByWorkCenter>>["data"]
>[number];

export type Inspection = Database["public"]["Tables"]["inspection"]["Row"];

export type InspectionStatus =
  Database["public"]["Enums"]["inspectionStatusType"];

export type InspectionTrackedEntity = Pick<
  Database["public"]["Tables"]["trackedEntity"]["Row"],
  "id" | "readableId" | "attributes" | "status" | "sourceDocumentReadableId"
>;

export type InspectionSample =
  Database["public"]["Tables"]["inspectionSample"]["Row"] & {
    trackedEntity: InspectionTrackedEntity | null;
  };

export type InspectionSamplingPlan = NonNullable<
  Awaited<ReturnType<typeof getInspectionSamplingPlans>>["data"]
>[number];

export type InspectionGauge = NonNullable<
  Awaited<ReturnType<typeof getInspectionGauges>>["data"]
>[number];

export type InspectionMeasurement = NonNullable<
  Awaited<ReturnType<typeof getInspectionMeasurements>>["data"]
>[number];

export type IssueTypeListItem = NonNullable<
  Awaited<ReturnType<typeof getIssueTypesList>>["data"]
>[number];
