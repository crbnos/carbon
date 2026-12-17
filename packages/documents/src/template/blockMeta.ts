// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DocumentBlockType } from "./schema";

export interface BlockMeta {
  /** Human label shown in the editor block list. */
  label: string;
  /** Built-in blocks are data-bound and cannot be added/removed by users. */
  isBuiltIn: boolean;
  /** Whether the user may delete the block (extension blocks only). */
  removable: boolean;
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
    removable: false,
    hideable: true,
    addable: false
  },
  watermark: {
    label: "Watermark",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  parties: {
    label: "Addresses & Details",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  notes: {
    label: "Notes",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  details: {
    label: "Details",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  lineItems: {
    label: "Line Items",
    isBuiltIn: true,
    removable: false,
    hideable: false,
    addable: false
  },
  summary: {
    label: "Summary",
    isBuiltIn: true,
    removable: false,
    hideable: false,
    addable: false
  },
  terms: {
    label: "Terms & Conditions",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  jobDetails: {
    label: "Job Details",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  operations: {
    label: "Operations",
    isBuiltIn: true,
    removable: false,
    hideable: false,
    addable: false
  },
  issueDetails: {
    label: "Issue Details",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  associations: {
    label: "Associations",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  actionTasks: {
    label: "Action Tasks",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  reviewers: {
    label: "Reviewers",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  conformityDetails: {
    label: "Conformity Details",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  conformityStatement: {
    label: "Statement of Conformity",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  recordIdentification: {
    label: "Identification",
    isBuiltIn: true,
    removable: false,
    hideable: false,
    addable: false,
    staysUnderHeader: true
  },
  recordMaterials: {
    label: "Materials",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  recordSteps: {
    label: "Steps",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  recordScrap: {
    label: "Scrap",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  recordOutput: {
    label: "Output",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  recordPurchases: {
    label: "Material Purchases",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  recordSignOff: {
    label: "Sign-off",
    isBuiltIn: true,
    removable: false,
    hideable: false,
    addable: false
  },
  approval: {
    label: "Approval",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false,
    showWhenAppended: true
  },
  labelHeading: {
    label: "Item ID",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  labelRevision: {
    label: "Revision",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  labelQuantity: {
    label: "Quantity",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  labelTracking: {
    label: "Serial / Batch",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  labelEntityId: {
    label: "Identifier",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  labelBarcode: {
    // The scannable code (QR / barcode) — built-in, configurable symbology.
    label: "Code",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  labelLogo: {
    // Built-in like the Code block — toggle it on/off, not add/remove.
    label: "Logo",
    isBuiltIn: true,
    removable: false,
    hideable: true,
    addable: false
  },
  richText: {
    label: "Rich Text",
    isBuiltIn: false,
    removable: true,
    hideable: true,
    addable: true
  },
  keyValue: {
    label: "Key-Value List",
    isBuiltIn: false,
    removable: true,
    hideable: true,
    addable: true
  },
  spacer: {
    label: "Spacer / Divider",
    isBuiltIn: false,
    removable: true,
    hideable: true,
    addable: true
  },
  shared: {
    // Added via the "Shared section" submenu (lists real sections), not the
    // generic add menu — so addable is false.
    label: "Shared Section",
    isBuiltIn: false,
    removable: true,
    hideable: true,
    addable: false
  },
  customField: {
    // Added via the "Custom field" submenu (lists the record's fields).
    label: "Custom Field",
    isBuiltIn: false,
    removable: true,
    hideable: true,
    addable: false
  },
  field: {
    // Added via the label add menu ("Text" / "Key-value"), not the generic one.
    label: "Field",
    isBuiltIn: false,
    removable: true,
    hideable: true,
    addable: false
  }
};
