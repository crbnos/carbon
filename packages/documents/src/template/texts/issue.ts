// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cell, FOOTER_TEXTS } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const issueTexts = {
  document: [
    { key: "title", role: "heading", default: "Issue Report" },
    { key: "documentNumber", role: "field", default: "{issue.number}" },
    { key: "issueNumber", role: "text", default: "Issue #{issue.number}" },
    ...FOOTER_TEXTS
  ],
  issueDetails: [
    { key: "issueDetails", role: "heading", default: "Issue Details" },
    { key: "name", role: "field", default: "{issue.name}" },
    { key: "type", role: "field", default: "Type: {issue.type}" },
    { key: "status", role: "field", default: "Status: {issue.status}" },
    {
      key: "initiatedBy",
      role: "field",
      default: "Initiated By: {issue.initiatedBy}"
    },
    // Printed when the person who opened the issue is not known.
    { key: "unknown", role: "text", default: "Unknown" },
    { key: "dates", role: "heading", default: "Dates" },
    { key: "started", role: "field", default: "Started: {issue.openDate}" },
    { key: "completed", role: "field", default: "Completed: {issue.closeDate}" }
  ],
  associations: [
    { key: "associations", role: "heading", default: "Associations" },
    // The label of each row, by what the row links to.
    { key: "item", role: "text", default: "Item:" },
    cell("itemValue", "{association.id}", "item", "association"),
    cell("disposition", "{association.disposition}", "item", "association"),
    {
      key: "qty",
      role: "field",
      default: "Qty: {association.quantity}",
      row: "association"
    },
    { key: "customer", role: "text", default: "Customer:" },
    cell("customerValue", "{association.id}", "customer", "association"),
    { key: "supplier", role: "text", default: "Supplier:" },
    cell("supplierValue", "{association.id}", "supplier", "association"),
    { key: "jobOperation", role: "text", default: "Job Operation:" },
    cell(
      "jobOperationValue",
      "{association.id}",
      "jobOperation",
      "association"
    ),
    { key: "purchaseOrder", role: "text", default: "Purchase Order:" },
    cell(
      "purchaseOrderValue",
      "{association.id}",
      "purchaseOrder",
      "association"
    ),
    { key: "salesOrder", role: "text", default: "Sales Order:" },
    cell("salesOrderValue", "{association.id}", "salesOrder", "association"),
    { key: "shipment", role: "text", default: "Shipment:" },
    cell("shipmentValue", "{association.id}", "shipment", "association"),
    { key: "receipt", role: "text", default: "Receipt:" },
    cell("receiptValue", "{association.id}", "receipt", "association"),
    { key: "trackedEntity", role: "text", default: "Tracked Entity:" },
    cell(
      "trackedEntityValue",
      "{association.id}",
      "trackedEntity",
      "association"
    )
  ],
  notes: [
    {
      key: "descriptionOfIssue",
      role: "heading",
      default: "Description of Issue"
    }
  ],
  actionTasks: [
    // Printed before the action name of a supplier's task.
    { key: "supplierPrefix", role: "text", default: "Supplier" },
    { key: "actionName", role: "value", default: "{task.action}", row: "task" },
    { key: "supplier", role: "field", default: "Supplier:" },
    cell("supplierValue", "{task.supplier}", "supplier", "task"),
    { key: "verifiedBy", role: "field", default: "Verified by:" },
    cell("verifiedByValue", "{task.assignee}", "verifiedBy", "task"),
    { key: "completedBy", role: "field", default: "Completed by:" },
    cell("completedByValue", "{task.assignee}", "completedBy", "task"),
    { key: "completedOn", role: "field", default: "Completed on:" },
    cell("completedOnValue", "{task.completedDate}", "completedOn", "task"),
    { key: "inspections", role: "heading", default: "Inspections" },
    {
      key: "stepCell",
      role: "value",
      default: "{inspection.step}",
      row: "inspection"
    },
    // Printed before the rest of the record, only when the record has a job.
    {
      key: "job",
      role: "value",
      default: "Job {inspection.job} •",
      row: "inspection"
    },
    {
      key: "recordCell",
      role: "value",
      default: "{inspection.recordedBy} • {inspection.date}",
      row: "inspection"
    },
    // Printed when the person who made the record is not known.
    { key: "unknown", role: "text", default: "Unknown" }
  ],
  reviewers: [
    { key: "mrb", role: "heading", default: "MRB" },
    {
      key: "titleCell",
      role: "value",
      default: "{reviewer.title}",
      row: "reviewer"
    },
    {
      key: "statusCell",
      role: "value",
      default: "{reviewer.status}",
      row: "reviewer"
    }
  ]
} as const satisfies DocumentTextCatalog;
