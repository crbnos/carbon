// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { JSONContent } from "@carbon/react";
import { BLOCK_META } from "./blockMeta";
import {
  DOCUMENT_DEFINITIONS,
  DOCUMENT_TEMPLATE_TYPES,
  type DocumentGroup,
  documentDefinition,
  type ExtensionSupport,
  mapDocumentDefinitions
} from "./documents";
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

/** Default template per document type, from its definition. */
export const DEFAULT_TEMPLATES: Record<DocumentTemplateType, DocumentTemplate> =
  mapDocumentDefinitions((definition, documentType) => ({
    formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
    documentType,
    blocks: definition.wrapsLineItemText
      ? withWrappedLineItems(definition.blocks)
      : definition.blocks,
    theme: { ...DEFAULT_THEME },
    settings: { ...DEFAULT_DOCUMENT_SETTINGS },
    // A label has no page chrome: the renderer ignores a header or footer and
    // the editor hides the rows.
    headerSectionId: definition.printsOnLabelStock
      ? null
      : BUILT_IN_SECTION_IDS.header,
    footerSectionId: definition.printsOnLabelStock
      ? null
      : BUILT_IN_SECTION_IDS.footer
  }));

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

export interface DocumentCatalogEntry {
  type: DocumentTemplateType;
  label: string;
  group: DocumentGroup;
  supported: boolean;
}

/** Every document users can browse in the customizer picker. */
export const DOCUMENT_CATALOG: DocumentCatalogEntry[] =
  DOCUMENT_TEMPLATE_TYPES.map((type) => ({
    type,
    label: DOCUMENT_DEFINITIONS[type].label,
    group: DOCUMENT_DEFINITIONS[type].group,
    supported: true
  }));

export function getDocumentLabel(documentType: DocumentTemplateType): string {
  return DOCUMENT_DEFINITIONS[documentType].label;
}

/** Which extension blocks a document supports (defaults to "all"). */
export function extensionSupport(
  documentType: DocumentTemplateType
): ExtensionSupport {
  return documentDefinition(documentType).extensions ?? "all";
}

export function printsValuesAsRecorded(
  documentType: DocumentTemplateType
): boolean {
  return !!documentDefinition(documentType).valuesAsRecorded;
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
  const mode = documentDefinition(documentType).themeColors;
  if (!mode) return [];
  const keys: (keyof DocumentTheme)[] = [];
  if (mode === "full") keys.push("accent", "accentForeground");
  keys.push("heading", "text");
  return keys;
}
