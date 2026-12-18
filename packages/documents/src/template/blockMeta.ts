// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DocumentBlockType } from "./schema";

/** What a block is to the person editing it: page chrome, built in, their own, or a shared section. */
export type BlockCategory = "page" | "built-in" | "custom" | "shared";

export interface BlockMeta {
  /** Human label shown in the editor block list. */
  label: string;
  /** How the editor badges the block. Only the header is page chrome. */
  category: BlockCategory;
  /** Whether the editor shows settings of the block's own, under Options. */
  hasOptions: boolean;
  /** Whether the user may hide the block. Data-critical blocks stay visible. */
  hideable: boolean;
  /** Whether the block appears in the "Add block" menu. */
  addable: boolean;
  /**
   * Whether a built-in block missing from a stored template is appended
   * visible. Others are appended hidden so a new block never changes a layout
   * the user already arranged; only a block that prints nothing until its
   * data exists may opt in.
   */
  showWhenAppended?: boolean;
  /** Prints right after the header wherever an order puts it, and cannot be dragged. */
  staysUnderHeader?: boolean;
}

export const BLOCK_META: Record<DocumentBlockType, BlockMeta> = {
  header: {
    label: "Header",
    category: "page",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  watermark: {
    label: "Watermark",
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  parties: {
    label: "Addresses & Details",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  notes: {
    label: "Notes",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  details: {
    label: "Details",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  lineItems: {
    label: "Line Items",
    category: "built-in",
    hasOptions: true,
    hideable: false,
    addable: false
  },
  summary: {
    label: "Summary",
    category: "built-in",
    hasOptions: true,
    hideable: false,
    addable: false
  },
  terms: {
    label: "Terms & Conditions",
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  jobDetails: {
    label: "Job Details",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  operations: {
    label: "Operations",
    category: "built-in",
    hasOptions: true,
    hideable: false,
    addable: false
  },
  issueDetails: {
    label: "Issue Details",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  associations: {
    label: "Associations",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  actionTasks: {
    label: "Action Tasks",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  reviewers: {
    label: "Reviewers",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  recordIdentification: {
    label: "Identification",
    category: "built-in",
    hasOptions: false,
    hideable: false,
    addable: false,
    staysUnderHeader: true
  },
  recordMaterials: {
    label: "Materials",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  recordSteps: {
    label: "Steps",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  recordScrap: {
    label: "Scrap",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  recordOutput: {
    label: "Output",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  recordPurchases: {
    label: "Material Purchases",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  recordSignOff: {
    label: "Sign-off",
    category: "built-in",
    hasOptions: false,
    hideable: false,
    addable: false
  },
  approval: {
    label: "Approval",
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false,
    showWhenAppended: true
  },
  labelHeading: {
    label: "Item ID",
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  labelRevision: {
    label: "Revision",
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  labelQuantity: {
    label: "Quantity",
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  labelTracking: {
    label: "Serial / Batch",
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  labelEntityId: {
    label: "Identifier",
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  labelBarcode: {
    // The scannable code (QR / barcode) — built-in, configurable symbology.
    label: "Code",
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  labelLogo: {
    // Built-in like the Code block — toggle it on/off, not add/remove.
    label: "Logo",
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  richText: {
    label: "Rich Text",
    category: "custom",
    hasOptions: true,
    hideable: true,
    addable: true
  },
  keyValue: {
    label: "Key-Value List",
    category: "custom",
    hasOptions: true,
    hideable: true,
    addable: true
  },
  spacer: {
    label: "Spacer / Divider",
    category: "custom",
    hasOptions: true,
    hideable: true,
    addable: true
  },
  shared: {
    // Added via the "Shared section" submenu (lists real sections), not the
    // generic add menu — so addable is false.
    label: "Shared Section",
    category: "shared",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  customField: {
    // Added via the "Custom field" submenu (lists the record's fields).
    label: "Custom Field",
    category: "custom",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  field: {
    // Added via the label add menu ("Text" / "Key-value"), not the generic one.
    label: "Field",
    category: "custom",
    hasOptions: true,
    hideable: true,
    addable: false
  }
};

/** A built-in block is data-bound page content or chrome: a user can neither add nor remove one. */
export function isBuiltInBlock(type: DocumentBlockType): boolean {
  const { category } = BLOCK_META[type];
  return category === "page" || category === "built-in";
}
