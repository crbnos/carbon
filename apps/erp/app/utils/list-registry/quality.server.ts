// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  GAUGE_CALIBRATION_RECORDS_PAGING,
  GAUGE_TYPES_PAGING,
  GAUGES_PAGING,
  getGaugeCalibrationRecords,
  getGauges,
  getGaugeTypes,
  getInspectionPlanParts,
  getInspections,
  getIssues,
  getIssueTypes,
  getIssueWorkflows,
  getQualityActions,
  getQualityDocuments,
  getRequiredActions,
  getRisks,
  INSPECTION_PLAN_PARTS_PAGING,
  INSPECTIONS_PAGING,
  ISSUE_TYPES_PAGING,
  ISSUE_WORKFLOWS_PAGING,
  ISSUES_PAGING,
  QUALITY_ACTIONS_PAGING,
  QUALITY_DOCUMENTS_PAGING,
  REQUIRED_ACTIONS_PAGING,
  RISKS_PAGING
} from "~/modules/quality/quality.service";
import { exportName } from "./export-names.server";
import type { ListDefinition } from "./index.server";
import { searchList } from "./index.server";

// The quality loaders do not bypass RLS, so their lists keep the RLS client.

export const issuesList = searchList({
  key: "issues",
  gate: Permissions.Quality.Issues.View,
  paging: ISSUES_PAGING,
  service: getIssues
});

export const qualityActionsList = searchList({
  key: "quality-actions",
  gate: Permissions.Quality.Actions.View,
  paging: QUALITY_ACTIONS_PAGING,
  service: getQualityActions
});

export const gaugeCalibrationRecordsList = searchList({
  key: "gauge-calibration-records",
  gate: Permissions.Quality.Records.View,
  paging: GAUGE_CALIBRATION_RECORDS_PAGING,
  service: getGaugeCalibrationRecords
});

export const qualityDocumentsList = searchList({
  key: "quality-documents",
  gate: Permissions.Quality.QualityDocuments.View,
  paging: QUALITY_DOCUMENTS_PAGING,
  service: getQualityDocuments,
  exportValues: {
    versions: (row) => {
      const count = Array.isArray(row.versions) ? row.versions.length : 0;
      return `${count} Version${count === 1 ? "" : "s"}`;
    }
  }
});

export const gaugesList = searchList({
  key: "gauges",
  gate: Permissions.Quality.Gauges.View,
  paging: GAUGES_PAGING,
  service: getGauges
});

export const gaugeTypesList = searchList({
  key: "gauge-types",
  gate: Permissions.Quality.GaugeTypes.View,
  paging: GAUGE_TYPES_PAGING,
  service: getGaugeTypes
});

export const inspectionPlansList = searchList({
  key: "inspection-plans",
  gate: Permissions.Quality.InspectionPlans.View,
  paging: INSPECTION_PLAN_PARTS_PAGING,
  service: getInspectionPlanParts,
  // The column joins the plans' names; the view's `planNames` is for search.
  exportNames: { itemPostingGroupId: "itemPostingGroup" },
  exportValues: {
    planNames: (row) => row.plans.map((plan) => plan.name).join(", "),
    tags: (row) => (row.tags?.length ? row.tags.join(", ") : null)
  }
});

export const inspectionsList = searchList({
  key: "inspections",
  gate: Permissions.Quality.Inspections.View,
  paging: INSPECTIONS_PAGING,
  service: getInspections,
  params: { status: "status", source: "source" },
  exportNames: {
    itemReadableIdWithRevision: { source: "item", from: "itemId" }
  },
  exportValues: {
    itemId: (row) =>
      exportName(row, "itemReadableIdWithRevision") ??
      row.itemReadableId ??
      null,
    itemName: (row) => row.item?.name ?? null,
    sourceDocument: (row) =>
      row.sourceDocumentReadableId ?? row.sourceDocument ?? null,
    workCenterId: (row) => row.workCenter?.name ?? null
  }
});

export const issueTypesList = searchList({
  key: "issue-types",
  gate: Permissions.Quality.IssueTypes.View,
  paging: ISSUE_TYPES_PAGING,
  service: getIssueTypes
});

export const issueWorkflowsList = searchList({
  key: "issue-workflows",
  gate: Permissions.Quality.IssueWorkflows.View,
  paging: ISSUE_WORKFLOWS_PAGING,
  service: getIssueWorkflows
});

export const requiredActionsList = searchList({
  key: "required-actions",
  gate: Permissions.Quality.ActionTypes.View,
  paging: REQUIRED_ACTIONS_PAGING,
  service: getRequiredActions
});

export const risksList = searchList({
  key: "risks",
  gate: Permissions.Quality.Risks.View,
  paging: RISKS_PAGING,
  service: getRisks,
  exportNames: {
    itemId: "item",
    itemName: { source: "itemName", from: "itemId" }
  },
  exportValues: { workCenterId: (row) => row.workCenterName }
});

export const qualityLists: Record<string, ListDefinition> = {
  [issuesList.key]: issuesList,
  [qualityActionsList.key]: qualityActionsList,
  [gaugeCalibrationRecordsList.key]: gaugeCalibrationRecordsList,
  [qualityDocumentsList.key]: qualityDocumentsList,
  [gaugesList.key]: gaugesList,
  [gaugeTypesList.key]: gaugeTypesList,
  [inspectionPlansList.key]: inspectionPlansList,
  [inspectionsList.key]: inspectionsList,
  [issueTypesList.key]: issueTypesList,
  [issueWorkflowsList.key]: issueWorkflowsList,
  [requiredActionsList.key]: requiredActionsList,
  [risksList.key]: risksList
};
