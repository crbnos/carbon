// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cell, FOOTER_TEXTS, valueOf } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const jobTravelerTexts = {
  document: [
    { key: "title", role: "heading", default: "Job Traveler" },
    { key: "documentNumber", role: "field", default: "{job.number}" },
    // Printed under the document number.
    { key: "salesOrderPrefix", role: "text", default: "SO# {job.salesOrder}" },
    // The materials table is not a block, so its columns live here.
    { key: "materialsItem", role: "column", default: "Item" },
    cell("materialsItemCell", "{material.itemId}", "materialsItem", "material"),
    { key: "materialsDescription", role: "text", default: "Description" },
    cell(
      "materialsDescriptionCell",
      "{material.description}",
      "materialsDescription",
      "material"
    ),
    { key: "materialsQuantity", role: "column", default: "Quantity" },
    cell(
      "materialsQuantityCell",
      "{material.quantity} {material.unit}",
      "materialsQuantity",
      "material"
    ),
    ...FOOTER_TEXTS
  ],
  jobDetails: [
    { key: "jobId", role: "field", default: "Job ID:" },
    valueOf("jobIdValue", "{job.number}", "jobId"),
    { key: "partId", role: "field", default: "Part ID:" },
    valueOf("partIdValue", "{item.readableId}", "partId"),
    { key: "service", role: "field", default: "Service:" },
    valueOf("serviceValue", "{item.readableId}", "service"),
    { key: "methodRevision", role: "field", default: "Method Revision:" },
    valueOf("methodRevisionValue", "V{job.methodRevision}", "methodRevision"),
    { key: "tracking", role: "field", default: "Tracking:" },
    valueOf(
      "number",
      "{item.trackingType} Number: {job.batchNumber}",
      "tracking"
    ),
    { key: "item", role: "field", default: "Item:" },
    valueOf("itemValue", "{item.name}", "item"),
    { key: "quantity", role: "field", default: "Quantity:" },
    valueOf("quantityValue", "{job.quantity} {job.unit}", "quantity"),
    { key: "scrapQty", role: "field", default: "Scrap Qty:" },
    valueOf("scrapQtyValue", "{job.scrapQuantity} {job.unit}", "scrapQty"),
    { key: "target", role: "field", default: "Target:" },
    valueOf("salesOrder", "Sales Order: {job.salesOrder}", "target"),
    { key: "makeToOrder", role: "text", default: "Make to Order" },
    { key: "inventory", role: "text", default: "Inventory" },
    { key: "customer", role: "field", default: "Customer:" },
    valueOf("customerValue", "{customer.name}", "customer"),
    { key: "startDate", role: "field", default: "Start Date:" },
    valueOf("startDateValue", "{job.startDate}", "startDate"),
    { key: "dueDate", role: "field", default: "Due Date:" },
    valueOf("dueDateValue", "{job.dueDate}", "dueDate"),
    { key: "deadlineType", role: "field", default: "Deadline Type:" },
    valueOf("deadlineTypeValue", "{job.deadlineType}", "deadlineType")
  ],
  operations: [
    { key: "seq", role: "column", default: "Seq" },
    cell("seqCell", "{operation.seq}", "seq", "operation"),
    { key: "operation", role: "text", default: "Operation" },
    cell("operationCell", "{operation.description}", "operation", "operation"),
    { key: "expectedTimes", role: "column", default: "Expected Times" },
    {
      key: "expectedSetup",
      role: "field",
      default: "Setup: {operation.setupTime}",
      of: "expectedTimes",
      row: "operation"
    },
    {
      key: "expectedLabor",
      role: "field",
      default: "Labor: {operation.laborTime}",
      of: "expectedTimes",
      row: "operation"
    },
    {
      key: "expectedMachine",
      role: "field",
      default: "Machine: {operation.machineTime}",
      of: "expectedTimes",
      row: "operation"
    },
    { key: "actions", role: "heading", default: "Actions" },
    // Printed before a batched operation's batch id.
    { key: "batch", role: "heading", default: "Batch" },
    cell("batchValue", "{operation.batch}", "batch", "operation"),
    { key: "openInMes", role: "text", default: "Open in MES" },
    {
      key: "batchInstructions",
      role: "text",
      default:
        "This operation runs with other jobs as one batch. Start and complete it from the batch in MES."
    },
    { key: "actionSetup", role: "text", default: "Setup" },
    { key: "actionLabor", role: "text", default: "Labor" },
    { key: "actionMachine", role: "text", default: "Machine" },
    { key: "complete", role: "text", default: "Complete" },
    { key: "batchNotes", role: "heading", default: "Batch Notes" },
    { key: "procedureSteps", role: "heading", default: "Procedure Steps" },
    cell("stepNameCell", "{step.name}", "procedureSteps", "step"),
    { key: "procedureStep", role: "heading", default: "Procedure Step" },
    { key: "workInstructions", role: "heading", default: "Work Instructions" }
  ],
  notes: [{ key: "jobNotes", role: "heading", default: "Job Notes" }]
} as const satisfies DocumentTextCatalog;
