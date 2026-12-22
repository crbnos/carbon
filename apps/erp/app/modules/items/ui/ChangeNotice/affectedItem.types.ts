// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { JSONContent } from "@carbon/react";
import type { ChangeNoticeItemDiff } from "~/modules/items/items.models";
import type {
  ChangeNoticeAffectedItemWithLabel,
  getConfigurationRules,
  getMethodMaterialsByMakeMethod,
  getMethodOperationsByMakeMethodId,
  getRevisionLock
} from "~/modules/items/items.service";
import type { getConfigurationParameters } from "~/modules/items/items.utils";
import type { MakeMethod } from "~/modules/items/types";
import type { PartPropertiesData } from "~/modules/items/ui/Parts/PartProperties";
import type { MethodItemType, MethodType } from "~/modules/shared/types";

// Shared type for a change-order affected item + its CO-owned Draft make method.
// Lives in this dedicated file (not in a component) so the sidebar, the detail
// pane, the workspace, and the $id route/loader can all import it without a
// component-to-component dependency.

type RevisionLock = Awaited<ReturnType<typeof getRevisionLock>>;

type DraftMaterial = NonNullable<
  Awaited<ReturnType<typeof getMethodMaterialsByMakeMethod>>["data"]
>[number];
type DraftOperation = NonNullable<
  Awaited<ReturnType<typeof getMethodOperationsByMakeMethodId>>["data"]
>[number];
type DraftConfigParameters = Awaited<
  ReturnType<typeof getConfigurationParameters>
>["parameters"];
type DraftConfigRules = Awaited<ReturnType<typeof getConfigurationRules>>;

/**
 * The $id loader normalizes the raw rows (adds description, coerces nullable
 * ids to undefined) exactly as the part make-method route does — these mapped
 * shapes are what the embedded editors consume.
 */
export type DraftMaterialMapped = Omit<
  DraftMaterial,
  "description" | "methodOperationId" | "methodType" | "itemType"
> & {
  description: string;
  methodOperationId: string | undefined;
  methodType: MethodType;
  itemType: MethodItemType;
};
export type DraftOperationMapped = Omit<
  DraftOperation,
  | "description"
  | "procedureId"
  | "assemblyInstructionId"
  | "inspectionDocumentId"
  | "operationSupplierProcessId"
  | "operationMinimumCost"
  | "operationLeadTime"
  | "operationUnitCost"
  | "tags"
  | "workCenterId"
  | "workInstruction"
> & {
  description: string;
  procedureId: string | undefined;
  assemblyInstructionId: string | undefined;
  inspectionDocumentId: string | undefined;
  operationSupplierProcessId: string | undefined;
  operationMinimumCost: number;
  operationLeadTime: number;
  operationUnitCost: number;
  tags: string[];
  workCenterId: string | undefined;
  workInstruction: JSONContent | null;
};

/**
 * One row of the change notice's affected-item list: what the explorer, the
 * overview and the release dialog read. The $id loader returns one per item.
 */
export type AffectedItemListEntry = {
  affectedItem: ChangeNoticeAffectedItemWithLabel;
  diff?: ChangeNoticeItemDiff;
};

/**
 * One affected item plus its CO-owned Draft make method (real rows shaped for
 * the embedded BillOfMaterial / BillOfProcess editors), the change type, and
 * the read-only authoring diff. The $id.$affectedId.details loader assembles it
 * for the open item only.
 */
export type AffectedItemDraft = {
  affectedItem: ChangeNoticeAffectedItemWithLabel;
  // The item the draft edits — the same item for a Version, the new item for
  // Revision / New Part.
  draftItemId: string;
  makeMethod: MakeMethod | null;
  methodMaterials: DraftMaterialMapped[];
  methodOperations: DraftOperationMapped[];
  tags: { name: string }[];
  configurable: boolean;
  configurationRules: DraftConfigRules;
  parameters: DraftConfigParameters;
  revisionStatus: RevisionLock["revisionStatus"];
  releaseControl: RevisionLock["releaseControl"] | null;
  // Attribute/file bundle for the embedded PartProperties editor — set for
  // Part-type Revision / New Part affected items, null otherwise.
  partData: PartPropertiesData | null;
  diff?: ChangeNoticeItemDiff;
};
