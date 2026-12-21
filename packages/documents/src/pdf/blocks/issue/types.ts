// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type {
  DocumentBlock,
  DocumentTheme,
  DocumentValues,
  HeaderOptions,
  ResolvedSection
} from "../../../template";
import type { Company } from "../../../types";
import type { DocumentFormats } from "../../../utils/formats";

export type ListItem = { id: string; name: string };

export type IssueItem =
  Database["public"]["Tables"]["nonConformanceItem"]["Row"] & {
    name: string | null;
  };

export type ActionTask =
  Database["public"]["Tables"]["nonConformanceActionTask"]["Row"] & {
    supplier: { name: string } | null;
  };

type JobOperationStepRecord =
  Database["public"]["Tables"]["jobOperationStepRecord"]["Row"];

export type JobOperationStepWithRecords = {
  id: string;
  name: string | null;
  operationId: string;
  nonConformanceActionId: string | null;
  jobOperationStepRecord: JobOperationStepRecord[];
};

// Association rows are loose join shapes; renderers read ad-hoc props.
type AnyRow = Record<string, any>;

export type Associations = {
  items: AnyRow[];
  customers: AnyRow[];
  suppliers: AnyRow[];
  jobOperations: AnyRow[];
  purchaseOrderLines: AnyRow[];
  salesOrderLines: AnyRow[];
  shipmentLines: AnyRow[];
  receiptLines: AnyRow[];
  trackedEntities: AnyRow[];
};

/** Everything an Issue block renderer might need. */
export interface IssueData {
  /** The printed document title. */
  documentTitle: string;
  /** The printed document number; absent when the user hid it. */
  documentNumber?: string;
  company: Company;
  formats: DocumentFormats;
  nonConformance: Database["public"]["Tables"]["nonConformance"]["Row"];
  nonConformanceTypes: Database["public"]["Tables"]["nonConformanceType"]["Row"][];
  actionTasks: ActionTask[];
  requiredActions: ListItem[];
  reviewers: Database["public"]["Tables"]["nonConformanceReviewer"]["Row"][];
  items: IssueItem[];
  associations?: Associations | null;
  assignees: Record<string, string>;
  jobOperationStepRecords: JobOperationStepWithRecords[];
  operationToJobId: Record<string, string>;
  theme: DocumentTheme;
  sections: Record<string, ResolvedSection>;
  vars: Record<string, string>;
  values: DocumentValues;
  headerOptions: HeaderOptions;
}

export type BlockRenderer = (args: {
  block: DocumentBlock;
  data: IssueData;
}) => JSX.Element | null;
