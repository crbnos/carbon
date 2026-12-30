// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  DocumentBlockType,
  DocumentGroup,
  DocumentSectionPlacement,
  DocumentTemplateType
} from "@carbon/documents/template";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { useCallback } from "react";

/**
 * The editor's name for each block type, in the reader's language. The English
 * is `BLOCK_META`'s label: `@carbon/documents` runs where Lingui's macros do not.
 */
export const BLOCK_NAMES = {
  header: msg`Header`,
  watermark: msg`Watermark`,
  parties: msg`Addresses & Details`,
  notes: msg`Notes`,
  details: msg`Details`,
  lineItems: msg`Line Items`,
  summary: msg`Summary`,
  terms: msg`Terms & Conditions`,
  jobDetails: msg`Job Details`,
  operations: msg`Operations`,
  issueDetails: msg`Issue Details`,
  associations: msg`Associations`,
  actionTasks: msg`Action Tasks`,
  reviewers: msg`Reviewers`,
  recordIdentification: msg`Identification`,
  recordMaterials: msg`Materials`,
  recordSteps: msg`Steps`,
  recordScrap: msg`Scrap`,
  recordOutput: msg`Output`,
  recordPurchases: msg`Material Purchases`,
  recordSignOff: msg`Sign-off`,
  approval: msg`Approval`,
  labelHeading: msg`Item ID`,
  labelRevision: msg`Revision`,
  labelQuantity: msg`Quantity`,
  labelTracking: msg`Serial / Batch`,
  labelEntityId: msg`Identifier`,
  labelBarcode: msg`Code`,
  labelLogo: msg`Logo`,
  richText: msg`Rich Text`,
  keyValue: msg`Key-Value List`,
  spacer: msg`Spacer / Divider`,
  shared: msg`Shared Section`,
  customField: msg`Custom Field`,
  field: msg`Field`
} satisfies Record<DocumentBlockType, MessageDescriptor>;

/** Each document type's name: `DOCUMENT_DEFINITIONS`' label. */
export const DOCUMENT_NAMES = {
  quote: msg`Quote`,
  salesOrder: msg`Sales Order`,
  salesInvoice: msg`Sales Invoice`,
  salesReturnOrder: msg`RMA`,
  serviceJobEstimate: msg`Service Estimate`,
  purchasingRfq: msg`Request for Quote`,
  purchaseOrder: msg`Purchase Order`,
  purchaseReturnOrder: msg`Supplier Return`,
  packingSlip: msg`Packing Slip`,
  stockTransfer: msg`Stock Transfer`,
  jobTraveler: msg`Job Traveler`,
  productionRecord: msg`Production Record`,
  issue: msg`Issue`,
  trackingLabel: msg`Tracking Label`
} satisfies Record<DocumentTemplateType, MessageDescriptor>;

/** Each document group's name: `DOCUMENT_DEFINITIONS`' group. */
export const DOCUMENT_GROUP_NAMES = {
  Sales: msg`Sales`,
  Purchasing: msg`Purchasing`,
  Inventory: msg`Inventory`,
  Production: msg`Production`,
  Quality: msg`Quality`,
  Labels: msg`Labels`
} satisfies Record<DocumentGroup, MessageDescriptor>;

/** Where a shared section prints. */
export const SECTION_PLACEMENT_NAMES = {
  body: msg`Body section`,
  header: msg`Page header`,
  footer: msg`Page footer`
} satisfies Record<DocumentSectionPlacement, MessageDescriptor>;

/** Turns a block type into its name in the reader's language. */
export function useBlockName() {
  const { i18n } = useLingui();
  return useCallback(
    (type: DocumentBlockType) => i18n._(BLOCK_NAMES[type]),
    [i18n]
  );
}

/** Turns a document type into its name in the reader's language. */
export function useDocumentName() {
  const { i18n } = useLingui();
  return useCallback(
    (type: DocumentTemplateType) => i18n._(DOCUMENT_NAMES[type]),
    [i18n]
  );
}

/** Turns a document group into its name in the reader's language. */
export function useDocumentGroupName() {
  const { i18n } = useLingui();
  return useCallback(
    (group: DocumentGroup) => i18n._(DOCUMENT_GROUP_NAMES[group]),
    [i18n]
  );
}
