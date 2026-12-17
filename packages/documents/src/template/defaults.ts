// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { JSONContent } from "@carbon/react";
import { BLOCK_META } from "./blockMeta";
import type {
  DocumentBlock,
  DocumentBlockType,
  DocumentSettings,
  DocumentTemplate,
  DocumentTemplateType,
  DocumentTheme,
  ResolvedSection
} from "./schema";
import {
  CURRENT_TEMPLATE_FORMAT_VERSION,
  DEFAULT_DOCUMENT_SETTINGS,
  DEFAULT_HEADER_OPTIONS,
  DEFAULT_LINE_ITEMS_OPTIONS,
  DEFAULT_THEME
} from "./schema";

/** Empty tiptap doc — renders nothing, so referencing it keeps output identical. */
function emptyDoc(): JSONContent {
  return { type: "doc", content: [] };
}

/**
 * Stable ids for the system-provided header/footer sections. Every company
 * gets these in the library (read-only) and every default template references
 * them, so the page header/footer is customizable out of the box without a
 * per-company DB seed. They start empty — the structural footer (registration
 * line + page numbers, see pdf/components/Footer) renders as it does today;
 * editing one forks it into a real `documentSection` row.
 */
export const BUILT_IN_SECTION_IDS = {
  header: "system-header",
  footer: "system-footer"
} as const;

export const BUILT_IN_SECTIONS: ResolvedSection[] = [
  {
    id: BUILT_IN_SECTION_IDS.header,
    name: "Default Header",
    placement: "header",
    content: emptyDoc(),
    config: { ...DEFAULT_HEADER_OPTIONS },
    builtIn: true
  },
  {
    id: BUILT_IN_SECTION_IDS.footer,
    name: "Default Footer",
    placement: "footer",
    content: emptyDoc(),
    builtIn: true
  }
];

export function isBuiltInSectionId(id: string): boolean {
  return BUILT_IN_SECTIONS.some((s) => s.id === id);
}

export function getBuiltInSection(id: string): ResolvedSection | undefined {
  return BUILT_IN_SECTIONS.find((s) => s.id === id);
}

/**
 * Prepend the system sections to a company's stored rows (DB rows win on id
 * collision, so a forked/customized default replaces the built-in). Use this
 * anywhere the full section list is shown or resolved.
 */
export function withBuiltInSections<T extends { id: string }>(
  rows: T[]
): (T | ResolvedSection)[] {
  const builtInIds = new Set(BUILT_IN_SECTIONS.map((s) => s.id));
  const overridden = new Set(rows.map((r) => r.id));
  // A built-in section the user has customized exists as a DB row — keep its
  // `builtIn` flag so it still reads as System (editable, not deletable).
  const flaggedRows = rows.map((r) =>
    builtInIds.has(r.id) ? { ...r, builtIn: true } : r
  );
  return [
    ...BUILT_IN_SECTIONS.filter((s) => !overridden.has(s.id)),
    ...flaggedRows
  ];
}

/** Block types a user may append, in menu order. */
/** The Approval block's heading when the template sets none. */
export const DEFAULT_APPROVAL_HEADING = "Approved By";

/**
 * The Approval block's caption under the signature line when the template
 * sets none: the approver, then the approval date.
 */
export const DEFAULT_APPROVAL_CAPTION: JSONContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "{order.approvedBy}" },
        { type: "hardBreak" },
        { type: "text", text: "{order.approvedDate}" }
      ]
    }
  ]
};

export const ADDABLE_BLOCK_TYPES = (
  Object.keys(BLOCK_META) as DocumentBlockType[]
).filter((type) => BLOCK_META[type].addable);

/**
 * Standard layout for a transactional document (quote, order, invoice, PO).
 * Mirrors the hardcoded section order in the existing PDFs so output is
 * identical until a user customizes. Built-in blocks use stable ids (not
 * nanoid) so defaults are deterministic.
 */
function transactionalBlocks(): DocumentBlock[] {
  return [
    {
      id: "watermark",
      type: "watermark",
      visible: true,
      opacity: 0.07,
      placement: "center",
      size: 50
    },
    { id: "header", type: "header", visible: true },
    { id: "parties", type: "parties", visible: true },
    { id: "notes", type: "notes", visible: true },
    { id: "lineItems", type: "lineItems", visible: true },
    { id: "summary", type: "summary", visible: true },
    { id: "terms", type: "terms", visible: true }
  ];
}

/**
 * Lets the line table's item text wrap onto as many lines as it needs, for a
 * document whose line description must print in full rather than end in an
 * ellipsis.
 */
function withWrappedLineItems(blocks: DocumentBlock[]): DocumentBlock[] {
  return blocks.map((block) =>
    block.type === "lineItems"
      ? {
          ...block,
          options: { ...DEFAULT_LINE_ITEMS_OPTIONS, textOverflow: "wrap" }
        }
      : block
  );
}

/**
 * Layout for a return document (RMA / supplier return): transactional chrome
 * but no summary block — the line-items table carries its own total row.
 */
function returnOrderBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "parties", type: "parties", visible: true },
    { id: "lineItems", type: "lineItems", visible: true },
    { id: "notes", type: "notes", visible: true },
    { id: "terms", type: "terms", visible: true }
  ];
}

/**
 * Layout for a purchasing RFQ, read as a letter: letterhead, the request,
 * the items, the sign-off (notes block), then the terms. No summary block —
 * nothing is priced; the supplier quotes in their own format.
 */
function rfqBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "parties", type: "parties", visible: true },
    { id: "lineItems", type: "lineItems", visible: true },
    { id: "notes", type: "notes", visible: true },
    { id: "terms", type: "terms", visible: true }
  ];
}

/** Standard layout for a fulfillment document (packing slip): no summary. */
function fulfillmentBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "parties", type: "parties", visible: true },
    { id: "details", type: "details", visible: true },
    { id: "lineItems", type: "lineItems", visible: true },
    { id: "notes", type: "notes", visible: true },
    { id: "terms", type: "terms", visible: true }
  ];
}

/** Internal warehouse doc (stock transfer): header + details + line items. */
function transferBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "details", type: "details", visible: true },
    { id: "lineItems", type: "lineItems", visible: true }
  ];
}

/** Manufacturing routing doc (job traveler): header + job box + ops + notes. */
function jobTravelerBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "jobDetails", type: "jobDetails", visible: true },
    {
      id: "operations",
      type: "operations",
      visible: true,
      showWorkInstructions: false
    },
    { id: "notes", type: "notes", visible: true }
  ];
}

/** Production Record: letterhead, identification, the five tables, sign-off. */
function productionRecordBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "recordIdentification", type: "recordIdentification", visible: true },
    { id: "recordMaterials", type: "recordMaterials", visible: true },
    { id: "recordSteps", type: "recordSteps", visible: true },
    { id: "recordScrap", type: "recordScrap", visible: true },
    { id: "recordOutput", type: "recordOutput", visible: true },
    { id: "recordPurchases", type: "recordPurchases", visible: true },
    { id: "recordSignOff", type: "recordSignOff", visible: true }
  ];
}

/**
 * Tracking label: per-field elements stacked vertically inside each label tile.
 * No header/footer chrome belongs to the label body itself.
 */
function labelBlocks(): DocumentBlock[] {
  return [
    { id: "labelHeading", type: "labelHeading", visible: true },
    { id: "labelRevision", type: "labelRevision", visible: true },
    { id: "labelQuantity", type: "labelQuantity", visible: true },
    { id: "labelTracking", type: "labelTracking", visible: true },
    {
      id: "labelLogo",
      type: "labelLogo",
      visible: false,
      variant: "mark"
    },
    {
      id: "labelCode",
      type: "labelBarcode",
      visible: true,
      symbology: "qrcode",
      value: "{label.travelerUrl}",
      placement: "right"
    },
    {
      id: "labelEntityId",
      type: "labelEntityId",
      visible: true,
      value: "{label.trackedEntityId}"
    }
  ];
}

/** Quality doc (issue): header + details + associations + notes + tasks + MRB. */
function issueBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "issueDetails", type: "issueDetails", visible: true },
    { id: "associations", type: "associations", visible: true },
    { id: "notes", type: "notes", visible: true },
    { id: "actionTasks", type: "actionTasks", visible: true },
    { id: "reviewers", type: "reviewers", visible: true }
  ];
}

/**
 * Certificate of Conformance (AS9163): header (fields 1–3), parties (4–5),
 * details (6), line items (7–12), conformity details (13), statement (14),
 * notes. The watermark starts hidden — an unissued certificate already carries
 * its own PREVIEW mark.
 */
function certificateBlocks(): DocumentBlock[] {
  return [
    {
      id: "watermark",
      type: "watermark",
      visible: false,
      opacity: 0.07,
      placement: "center",
      size: 50
    },
    { id: "header", type: "header", visible: true },
    { id: "parties", type: "parties", visible: true },
    { id: "details", type: "details", visible: true },
    { id: "lineItems", type: "lineItems", visible: true },
    { id: "conformityDetails", type: "conformityDetails", visible: true },
    { id: "conformityStatement", type: "conformityStatement", visible: true },
    { id: "notes", type: "notes", visible: true }
  ];
}

/**
 * Default template per supported document type. Adding a document = wire its
 * PDF to consume a template, then add its default here + to the schema enum.
 */
export const DEFAULT_TEMPLATES: Record<DocumentTemplateType, DocumentTemplate> =
  {
    salesInvoice: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "salesInvoice",
      // An invoice line's description is the whole story of what is billed —
      // a rental or contract period, its days and rate.
      blocks: withWrappedLineItems(transactionalBlocks()),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    salesOrder: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "salesOrder",
      blocks: transactionalBlocks(),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    salesReturnOrder: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "salesReturnOrder",
      blocks: returnOrderBlocks(),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    purchaseOrder: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "purchaseOrder",
      // A purchase order line's description is what the supplier makes or
      // ships to: dimensions, finish, certificates.
      blocks: withWrappedLineItems([
        ...transactionalBlocks(),
        { id: "approval", type: "approval", visible: true }
      ]),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    purchaseReturnOrder: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "purchaseReturnOrder",
      blocks: returnOrderBlocks(),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    purchasingRfq: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "purchasingRfq",
      blocks: rfqBlocks(),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    quote: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "quote",
      blocks: transactionalBlocks(),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    packingSlip: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "packingSlip",
      blocks: fulfillmentBlocks(),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    stockTransfer: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "stockTransfer",
      blocks: transferBlocks(),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    jobTraveler: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "jobTraveler",
      blocks: jobTravelerBlocks(),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    productionRecord: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "productionRecord",
      blocks: productionRecordBlocks(),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    issue: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "issue",
      blocks: issueBlocks(),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    certificateOfConformance: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "certificateOfConformance",
      blocks: certificateBlocks(),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      headerSectionId: BUILT_IN_SECTION_IDS.header,
      footerSectionId: BUILT_IN_SECTION_IDS.footer
    },
    trackingLabel: {
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      documentType: "trackingLabel",
      blocks: labelBlocks(),
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS },
      // Labels have no page chrome: the page is the label itself, so there is
      // no header or footer (the renderer ignores them and the editor hides
      // the rows).
      headerSectionId: null,
      footerSectionId: null
    }
  };

export function getDefaultTemplate(
  documentType: DocumentTemplateType
): DocumentTemplate {
  return DEFAULT_TEMPLATES[documentType];
}

interface StoredTemplate {
  formatVersion?: number | null;
  blocks?: DocumentBlock[] | null;
  theme?: Partial<DocumentTheme> | null;
  settings?: Partial<DocumentSettings> | null;
  headerSectionId?: string | null;
  footerSectionId?: string | null;
}

/**
 * Migrate a stored template's block list to the current format version. Today
 * v1 is the only version, so this is a pass-through — but it's the single seam
 * where future shape changes get upgraded on read.
 */
function migrateBlocks(
  blocks: DocumentBlock[],
  _from: number
): DocumentBlock[] {
  return blocks;
}

/**
 * The Summary prints the Line Items table's totals, and the editor shows it as
 * part of that table, so it always sits directly after it. Blocks are stored
 * flat, so moving one past Line Items could otherwise land it between the two.
 */
export function keepSummaryWithLineItems<B extends { type: string }>(
  blocks: B[]
): B[] {
  const summary = blocks.find((block) => block.type === "summary");
  if (!summary || !blocks.some((block) => block.type === "lineItems")) {
    return blocks;
  }
  return blocks
    .filter((block) => block !== summary)
    .flatMap((block) =>
      block.type === "lineItems" ? [block, summary] : [block]
    );
}

/**
 * Each block whose place is fixed, back in it: a `staysUnderHeader` block right
 * after the header, the Summary under the Line Items.
 */
export function withFixedPlaces<B extends { type: DocumentBlockType }>(
  blocks: B[]
): B[] {
  const pinned = blocks.filter((b) => BLOCK_META[b.type].staysUnderHeader);
  if (pinned.length === 0) return keepSummaryWithLineItems(blocks);
  const rest = blocks.filter((b) => !pinned.includes(b));
  const at = rest.findIndex((b) => b.type === "header") + 1;
  return keepSummaryWithLineItems([
    ...rest.slice(0, at),
    ...pinned,
    ...rest.slice(at)
  ]);
}

/**
 * Resolve a stored template row to a renderable template, falling back to the
 * type's default when nothing is stored. Built-in blocks that are missing from
 * a stored template are appended (hidden) so a section added in a later release
 * never silently disappears from existing customer templates.
 */
export function resolveTemplate(
  documentType: DocumentTemplateType,
  stored?: StoredTemplate | null
): DocumentTemplate {
  const fallback = getDefaultTemplate(documentType);
  if (!stored) {
    return {
      ...fallback,
      theme: { ...DEFAULT_THEME },
      settings: { ...DEFAULT_DOCUMENT_SETTINGS }
    };
  }

  const theme = { ...DEFAULT_THEME, ...(stored.theme ?? {}) };
  const settings = { ...DEFAULT_DOCUMENT_SETTINGS, ...(stored.settings ?? {}) };
  // A stored row carries explicit header/footer ids (null = "none" chosen by
  // the user). Only fall back to the default's ids when the field is absent.
  const headerSectionId =
    stored.headerSectionId !== undefined
      ? stored.headerSectionId
      : fallback.headerSectionId;
  const footerSectionId =
    stored.footerSectionId !== undefined
      ? stored.footerSectionId
      : fallback.footerSectionId;

  const formatVersion = CURRENT_TEMPLATE_FORMAT_VERSION;
  const storedBlocks = stored.blocks
    ? migrateBlocks(stored.blocks, stored.formatVersion ?? 1)
    : stored.blocks;

  if (!storedBlocks || storedBlocks.length === 0) {
    return {
      ...fallback,
      formatVersion,
      theme,
      settings,
      headerSectionId,
      footerSectionId
    };
  }

  const present = new Set(storedBlocks.map((b) => b.type));
  const missingBuiltIns = fallback.blocks
    .filter((b) => BLOCK_META[b.type].isBuiltIn && !present.has(b.type))
    .map((b) => ({
      ...b,
      visible: b.visible && !!BLOCK_META[b.type].showWhenAppended
    }));
  // A block the editor offers no switch for always prints, whatever a crafted save stored.
  const blocks = [...storedBlocks, ...missingBuiltIns].map((b) =>
    BLOCK_META[b.type]?.hideable === false && !b.visible
      ? { ...b, visible: true }
      : b
  );

  return {
    formatVersion,
    documentType,
    blocks: withFixedPlaces(blocks),
    theme,
    settings,
    headerSectionId,
    footerSectionId
  };
}

/**
 * Whether a document's Line Items block renders thumbnails — the per-template
 * replacement for the old company-level `includeThumbnailsOn*Pdfs` flags. Used
 * by the file routes to decide whether to fetch the (expensive) image data.
 */
export function templateShowsThumbnails(
  template: StoredTemplate | null,
  documentType: DocumentTemplateType
): boolean {
  const resolved = resolveTemplate(documentType, template);
  const block = resolved.blocks.find(
    (b) => b.type === "lineItems" && b.visible
  );
  if (!block || block.type !== "lineItems") return false;
  return { ...DEFAULT_LINE_ITEMS_OPTIONS, ...block.options }.showThumbnails;
}

/** Collect every section id a template references (body blocks + header/footer). */
export function collectSectionIds(template: {
  blocks: DocumentBlock[];
  headerSectionId?: string | null;
  footerSectionId?: string | null;
}): string[] {
  const ids = new Set<string>();
  for (const block of template.blocks) {
    if (block.type === "shared" && block.sectionId) ids.add(block.sectionId);
  }
  if (template.headerSectionId) ids.add(template.headerSectionId);
  if (template.footerSectionId) ids.add(template.footerSectionId);
  return [...ids];
}

/**
 * Every document users can browse in the customizer picker. `supported` flags
 * whether its PDF is wired to consume a template yet — unsupported docs render
 * disabled ("coming soon") in the picker. Keep `type` of supported entries in
 * sync with `documentTemplateTypeSchema`.
 */
/**
 * Which user-authored extension blocks a document supports:
 * - "all": rich text, key-value, custom field, spacer, shared section.
 * - "text": only the plain-text blocks (rich text, key-value, custom field) —
 *   used by labels, where every block must also be renderable as ZPL text.
 */
export type ExtensionSupport = "all" | "text";

export interface DocumentCatalogEntry {
  type: string;
  label: string;
  group: string;
  supported: boolean;
  /** Defaults to "all". */
  extensions?: ExtensionSupport;
  /**
   * Which theme colors apply (drives the editor's Colors tab + the rendered
   * palette). "full" = accent bar + headings + body; "text" = headings + body
   * only (no accent bar); omitted = none (labels, fixed-palette internal docs).
   */
  themeColors?: "full" | "text";
  /** The document prints its values from code as recorded, so the editor offers no value to change. */
  valuesAsRecorded?: true;
}

export const DOCUMENT_CATALOG: DocumentCatalogEntry[] = [
  {
    type: "quote",
    label: "Quote",
    group: "Sales",
    supported: true,
    themeColors: "full"
  },
  {
    type: "salesOrder",
    label: "Sales Order",
    group: "Sales",
    supported: true,
    themeColors: "full"
  },
  {
    type: "salesInvoice",
    label: "Sales Invoice",
    group: "Sales",
    supported: true,
    themeColors: "full"
  },
  {
    type: "salesReturnOrder",
    label: "RMA",
    group: "Sales",
    supported: true,
    themeColors: "full"
  },
  {
    type: "purchasingRfq",
    label: "Request for Quote",
    group: "Purchasing",
    supported: true,
    themeColors: "full"
  },
  {
    type: "purchaseOrder",
    label: "Purchase Order",
    group: "Purchasing",
    supported: true,
    themeColors: "full"
  },
  {
    type: "purchaseReturnOrder",
    label: "Supplier Return",
    group: "Purchasing",
    supported: true,
    themeColors: "full"
  },
  {
    type: "packingSlip",
    label: "Packing Slip",
    group: "Inventory",
    supported: true,
    themeColors: "full"
  },
  {
    type: "stockTransfer",
    label: "Stock Transfer",
    group: "Inventory",
    supported: true,
    themeColors: "full"
  },
  {
    type: "jobTraveler",
    label: "Job Traveler",
    group: "Production",
    supported: true
  },
  {
    type: "productionRecord",
    label: "Production Record",
    group: "Production",
    supported: true,
    valuesAsRecorded: true
  },
  {
    type: "issue",
    label: "Issue",
    group: "Quality",
    supported: true,
    themeColors: "text"
  },
  {
    type: "certificateOfConformance",
    label: "Certificate of Conformance",
    group: "Quality",
    supported: true,
    themeColors: "full"
  },
  {
    type: "trackingLabel",
    label: "Tracking Label",
    group: "Labels",
    supported: true,
    extensions: "text"
  }
];

export function getDocumentLabel(documentType: string): string {
  return (
    DOCUMENT_CATALOG.find((entry) => entry.type === documentType)?.label ??
    documentType
  );
}

/** Which extension blocks a document supports (defaults to "all"). */
export function extensionSupport(documentType: string): ExtensionSupport {
  return (
    DOCUMENT_CATALOG.find((entry) => entry.type === documentType)?.extensions ??
    "all"
  );
}

export function printsValuesAsRecorded(documentType: string): boolean {
  return !!DOCUMENT_CATALOG.find((entry) => entry.type === documentType)
    ?.valuesAsRecorded;
}

/**
 * The theme color keys that apply to a document, in display order — driven by
 * the catalog's `themeColors` policy. "full" docs get the accent bar; "text"
 * docs only headings + body; the rest (labels, fixed-palette internal docs) get
 * none. Drives which swatches the editor shows so users only see colors that
 * take effect.
 */
export function documentThemeColors(
  documentType: DocumentTemplateType
): (keyof DocumentTheme)[] {
  const mode = DOCUMENT_CATALOG.find(
    (entry) => entry.type === documentType
  )?.themeColors;
  if (!mode) return [];
  const keys: (keyof DocumentTheme)[] = [];
  if (mode === "full") keys.push("accent", "accentForeground");
  keys.push("heading", "text");
  return keys;
}
