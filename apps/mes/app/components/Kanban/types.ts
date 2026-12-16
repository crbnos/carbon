// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { z } from "zod";
import { deadlineTypes, jobOperationStatus } from "#/services/models";

export const columnValidator = z.object({
  id: z.string(),
  title: z.string(),
  active: z.boolean().optional(),
  type: z.array(z.string()),
  isBlocked: z.boolean().optional(),
  blockingDispatchId: z.string().optional(),
  blockingDispatchReadableId: z.string().optional(),
  occupant: z
    .object({
      jobReadableId: z.string().nullable(),
      employeeName: z.string().nullable(),
      isSensor: z.boolean()
    })
    .nullable()
    .optional()
});

export type Column = z.infer<typeof columnValidator>;

/** The live state of one operation, from its production events. */
export interface Progress {
  totalDuration: number;
  progress: number;
  active: boolean;
  employees?: Set<string>;
}

export interface ColumnDragData {
  type: "column";
  column: Column;
}

export type DisplaySettings = {
  emptyWorkCenters: boolean;
  showCustomer: boolean;
  showDescription: boolean;
  showDueDate: boolean;
  showDuration: boolean;
  showEmployee: boolean;
  showProgress: boolean;
  showStatus: boolean;
  showSalesOrder: boolean;
  showProject: boolean;
  showThumbnail: boolean;
};

export type DraggableData = ColumnDragData | ItemDragData;

const itemValidator = z.object({
  id: z.string(),
  assignee: z.string().optional(),
  columnId: z.string(),
  columnType: z.string(),
  title: z.string(),
  link: z.string().optional(),
  subtitle: z.string().optional(),
  priority: z.number(),
  customerId: z.string().optional(),
  employeeIds: z.array(z.string()).optional(),
  description: z.string().optional(),
  dueDate: z.string().optional(), // 2024-05-28
  // Whose due date dueDate is: the job's (Schedule) or the operation's
  // (Assigned). Names the date on the card. Defaults to the job's.
  dueDateScope: z.enum(["job", "operation"]).optional(),
  duration: z.number().optional(), // miliseconds
  deadlineType: z.enum(deadlineTypes).optional(),
  itemDescription: z.string().optional(),
  itemReadableId: z.string().optional(),
  jobReadableId: z.string().optional(),
  operationQuantity: z.number().optional(),
  targetQuantity: z.number().optional(),
  progress: z.number().optional(), // miliseconds
  quantity: z.number().optional(),
  quantityCompleted: z.number().optional(),
  quantityReworked: z.number().optional(),
  quantityScrapped: z.number().optional(),
  setupDuration: z.number().optional(), // milliseconds
  laborDuration: z.number().optional(), // milliseconds
  machineDuration: z.number().optional(), // milliseconds
  reworkId: z.string().nullable().optional(),
  status: z.enum(jobOperationStatus).optional(),
  salesOrderReadableId: z.string().optional(),
  salesOrderId: z.string().optional(),
  salesOrderLineId: z.string().optional(),
  projectId: z.string().optional(),
  projectElementId: z.string().nullable().optional(),
  projectReadableId: z.string().optional(),
  projectName: z.string().optional(),
  tags: z.array(z.string()).optional(),
  thumbnailPath: z.string().optional(),
  batchId: z.string().nullable().optional(),
  batchReadableId: z.string().nullable().optional(),
  batchSize: z.number().optional(),
  // A batch card's smallest member id: its place among equal priorities.
  sortId: z.string().optional(),
  // The member jobs' readable ids, in collapse order — shown on the collapsed
  // batch card so it names every job in the batch, not just the first member.
  batchJobReadableIds: z.array(z.string()).optional(),
  hasConflict: z.boolean().optional(),
  conflictReason: z.string().optional(),
  startDate: z.string().optional(), // 2024-05-28, the operation's placed start day
  isNextUp: z.boolean().optional(),
  locked: z.boolean().optional() // requireNextJob: opens, but Start is blocked
});

export type Item = z.infer<typeof itemValidator>;

export interface ItemDragData {
  type: "item";
  item: Item;
}

export enum ItemStatus {
  Canceled = "CANCELED",
  Done = "DONE",
  InProgress = "IN_PROGRESS",
  Paused = "PAUSED",
  Ready = "READY",
  Todo = "TODO",
  Waiting = "WAITING"
}

export enum ItemDeadline {
  ASAP = "ASAP",
  HardDeadline = "Hard Deadline",
  SoftDeadline = "Soft Deadline",
  NoDeadline = "No Deadline"
}

export enum ItemPriority {
  ASAP = "ASAP",
  High = "HIGH",
  Average = "AVERAGE",
  Low = "LOW"
}
