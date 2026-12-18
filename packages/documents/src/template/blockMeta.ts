// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DocumentBlockType } from "./schema";

/** What a block is to the person editing it: page chrome, built in, their own, or a shared section. */
export type BlockCategory = "page" | "built-in" | "custom" | "shared";

export interface BlockMeta {
  /** Human label shown in the editor block list. */
  label: string;
  /** Built-in blocks are data-bound: a user can neither add nor remove one. */
  isBuiltIn: boolean;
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
    isBuiltIn: true,
    category: "page",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  watermark: {
    label: "Watermark",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  parties: {
    label: "Addresses & Details",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  notes: {
    label: "Notes",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  details: {
    label: "Details",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  lineItems: {
    label: "Line Items",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: true,
    hideable: false,
    addable: false
  },
  summary: {
    label: "Summary",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: true,
    hideable: false,
    addable: false
  },
  terms: {
    label: "Terms & Conditions",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  jobDetails: {
    label: "Job Details",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  operations: {
    label: "Operations",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: true,
    hideable: false,
    addable: false
  },
  issueDetails: {
    label: "Issue Details",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  associations: {
    label: "Associations",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  actionTasks: {
    label: "Action Tasks",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  reviewers: {
    label: "Reviewers",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  recordIdentification: {
    label: "Identification",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: false,
    addable: false,
    staysUnderHeader: true
  },
  recordMaterials: {
    label: "Materials",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  recordSteps: {
    label: "Steps",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  recordScrap: {
    label: "Scrap",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  recordOutput: {
    label: "Output",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  recordPurchases: {
    label: "Material Purchases",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  recordSignOff: {
    label: "Sign-off",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: false,
    addable: false
  },
  approval: {
    label: "Approval",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false,
    showWhenAppended: true
  },
  labelHeading: {
    label: "Item ID",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  labelRevision: {
    label: "Revision",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  labelQuantity: {
    label: "Quantity",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  labelTracking: {
    label: "Serial / Batch",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  labelEntityId: {
    label: "Identifier",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  labelBarcode: {
    // The scannable code (QR / barcode) — built-in, configurable symbology.
    label: "Code",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  labelLogo: {
    // Built-in like the Code block — toggle it on/off, not add/remove.
    label: "Logo",
    isBuiltIn: true,
    category: "built-in",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  richText: {
    label: "Rich Text",
    isBuiltIn: false,
    category: "custom",
    hasOptions: true,
    hideable: true,
    addable: true
  },
  keyValue: {
    label: "Key-Value List",
    isBuiltIn: false,
    category: "custom",
    hasOptions: true,
    hideable: true,
    addable: true
  },
  spacer: {
    label: "Spacer / Divider",
    isBuiltIn: false,
    category: "custom",
    hasOptions: true,
    hideable: true,
    addable: true
  },
  shared: {
    // Added via the "Shared section" submenu (lists real sections), not the
    // generic add menu — so addable is false.
    label: "Shared Section",
    isBuiltIn: false,
    category: "shared",
    hasOptions: false,
    hideable: true,
    addable: false
  },
  customField: {
    // Added via the "Custom field" submenu (lists the record's fields).
    label: "Custom Field",
    isBuiltIn: false,
    category: "custom",
    hasOptions: true,
    hideable: true,
    addable: false
  },
  field: {
    // Added via the label add menu ("Text" / "Key-value"), not the generic one.
    label: "Field",
    isBuiltIn: false,
    category: "custom",
    hasOptions: true,
    hideable: true,
    addable: false
  }
};
