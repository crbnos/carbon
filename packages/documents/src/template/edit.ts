// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { JSONContent } from "@carbon/react";
import { z } from "zod";
import { formatOverridesSchema, mergeFormatOverrides } from "../utils/formats";
import type { PartNumberDisplay } from "../utils/part-number";
import { BLOCK_META } from "./blockMeta";
import { extensionSupport, withFixedPlaces } from "./defaults";
import { lockedTokens } from "./mergeFields";
import type {
  DocumentBlock,
  DocumentTemplate,
  DocumentTemplateType
} from "./schema";
import {
  blockSchema,
  headerPartsSchema,
  type ValueEdits,
  valueEditsSchema
} from "./schema";
import { getTextEntries } from "./texts";
import type { TextEntry } from "./texts/types";
import { type TextProblem, validateTemplateText } from "./texts/validate";
import { isEmptyValueEdits } from "./values";

/**
 * Edits to one document (one PO, one invoice...) on top of the company template.
 * Only the changes are kept, in the template's own shape, so a word the document
 * did not change still follows the template. Stored in `documentEdit`.
 */
/**
 * A block's own printed fields for this document (`OWN_EDIT_FIELDS`). Null
 * clears the template's: the Terms block then prints the company's terms.
 */
const ownEditShape = {
  content: z.any().optional(),
  title: z.string().nullable().optional(),
  rows: z
    .array(z.object({ label: z.string(), value: z.string() }))
    .nullable()
    .optional(),
  label: z.string().nullable().optional(),
  value: z.string().nullable().optional()
};

export const blockEditSchema = z.object({
  text: z.record(z.string(), z.string()).optional(),
  /** Texts this document hides, or shows, against the template's hidden list. */
  hide: z.array(z.string()).optional(),
  show: z.array(z.string()).optional(),
  visible: z.boolean().optional(),
  ...ownEditShape
});

type OwnEditField = keyof typeof ownEditShape;

/** The fields a block prints from its own settings, which one document can change. */
const OWN_EDIT_FIELDS: Partial<
  Record<DocumentBlock["type"], readonly OwnEditField[]>
> = {
  terms: ["content"],
  richText: ["title", "content"],
  keyValue: ["title", "rows"],
  field: ["label", "value"],
  customField: ["label", "value"]
};

export function ownEditFields(
  type: DocumentBlock["type"]
): readonly OwnEditField[] {
  return OWN_EDIT_FIELDS[type] ?? [];
}

export const documentEditSchema = z.object({
  /** Keyed by the template's block id (a built-in block's id is its type). */
  blocks: z.record(z.string(), blockEditSchema).default({}),
  settings: z
    .object({
      text: z.record(z.string(), z.string()).optional(),
      hide: z.array(z.string()).optional(),
      show: z.array(z.string()).optional(),
      valueEdits: valueEditsSchema.optional(),
      /** Sections only this document has, whole. */
      added: z.array(blockSchema).optional(),
      /** Every block id in print order; set only when it differs from the template's. */
      order: z.array(z.string()).optional(),
      headerOptions: headerPartsSchema.optional(),
      formats: formatOverridesSchema.optional()
    })
    .default({})
});

export type BlockEdit = z.infer<typeof blockEditSchema>;
export type DocumentEdit = z.infer<typeof documentEditSchema> & {
  /**
   * The modal's unsaved notes, for a preview or download only. `documentEdit`
   * has no column for them: a save writes them to the record.
   */
  notes?: JSONContent | null;
  /**
   * The modal's unsaved display choice for every line, for a preview or
   * download only. `documentEdit` has no column for it: a save writes it to
   * the document's lines.
   */
  partNumberDisplay?: PartNumberDisplay;
};

/** The documents one record can edit; labels belong to an item, not a document. */
export const DOCUMENT_EDIT_TYPES = [
  "purchaseOrder",
  "purchaseReturnOrder",
  "purchasingRfq",
  "quote",
  "salesOrder",
  "salesReturnOrder",
  "salesInvoice",
  "packingSlip",
  "stockTransfer",
  "jobTraveler",
  "issue",
  "productionRecord",
  "rentalAgreementInvoice"
] as const;

export type DocumentEditType = (typeof DOCUMENT_EDIT_TYPES)[number];

/** The template each edit prints with. A rental agreement's edit prints its invoices. */
const DOCUMENT_EDIT_TEMPLATE_TYPES: Record<
  DocumentEditType,
  DocumentTemplateType
> = {
  purchaseOrder: "purchaseOrder",
  purchaseReturnOrder: "purchaseReturnOrder",
  purchasingRfq: "purchasingRfq",
  quote: "quote",
  salesOrder: "salesOrder",
  salesReturnOrder: "salesReturnOrder",
  salesInvoice: "salesInvoice",
  packingSlip: "packingSlip",
  stockTransfer: "stockTransfer",
  jobTraveler: "jobTraveler",
  issue: "issue",
  productionRecord: "productionRecord",
  rentalAgreementInvoice: "salesInvoice"
};

/** The template type an edit type prints with. */
export function documentEditTemplateType(
  documentType: DocumentEditType
): DocumentTemplateType {
  return DOCUMENT_EDIT_TEMPLATE_TYPES[documentType];
}

/** Values an edit type keeps as each record prints them, though its template lets one document change them. */
const EDIT_TYPE_LOCKED_TOKENS: Partial<
  Record<DocumentEditType, readonly string[]>
> = {
  // Each invoice the agreement drafts prints its own dates.
  rentalAgreementInvoice: ["invoice.dateIssued", "invoice.dateDue"]
};

/** The values an edit of this type cannot change: its template's locked ones and its own. */
export function editLockedTokens(documentType: DocumentEditType): Set<string> {
  return new Set([
    ...lockedTokens(documentEditTemplateType(documentType)),
    ...(EDIT_TYPE_LOCKED_TOKENS[documentType] ?? [])
  ]);
}

export function isDocumentEditType(type: string): type is DocumentEditType {
  return (DOCUMENT_EDIT_TYPES as readonly string[]).includes(type);
}

/**
 * A Notes block carrying the modal's unsaved notes. Only `applyDocumentEdit` sets
 * this: `blockSchema` has no such field, so nothing posted or saved can.
 */
type BlockWithDraftNotes = DocumentBlock & {
  draftNotes?: JSONContent | null;
};

/** What an edit changes in how a block prints, beyond the block's own entry. */
function forPrinting(
  block: DocumentBlock,
  edit: DocumentEdit
): BlockWithDraftNotes {
  // A changed line can run longer than the record's, so the table wraps it
  // rather than cutting it off at one line.
  if (
    block.type === "lineItems" &&
    Object.keys(edit.settings.valueEdits?.rows ?? {}).length > 0
  ) {
    return {
      ...block,
      options: { ...block.options, textOverflow: "wrap" }
    } as DocumentBlock;
  }
  if (block.type === "notes" && edit.notes !== undefined) {
    return { ...block, draftNotes: edit.notes };
  }
  return block;
}

/** What a Notes block prints: the modal's unsaved notes, else the record's. */
export function printedNotes(
  block: BlockWithDraftNotes,
  recordNotes: unknown
): JSONContent | null | undefined {
  return "draftNotes" in block
    ? block.draftNotes
    : (recordNotes as JSONContent | null | undefined);
}

/** The template's hidden list with this document's own changes to it. */
function hiddenWith(
  hidden: string[] | undefined,
  change: { hide?: string[]; show?: string[] }
) {
  if (!change.hide && !change.show) return hidden;
  const kept = (hidden ?? []).filter((key) => !change.show?.includes(key));
  return [...new Set([...kept, ...(change.hide ?? [])])];
}

/** The template's blocks and this document's added ones, in this document's order. */
function orderedBlocks(
  templateBlocks: DocumentBlock[],
  { added = [], order }: Pick<DocumentEdit["settings"], "added" | "order">
): DocumentBlock[] {
  const all = [...templateBlocks, ...added];
  if (!order) return all;
  const byId = new Map(all.map((block) => [block.id, block]));
  const result = [...new Set(order)].flatMap((id) => byId.get(id) ?? []);
  const placed = new Set(result.map((block) => block.id));
  templateBlocks.forEach((block, index) => {
    if (placed.has(block.id)) return;
    // A block the template gained after this order was saved: after its template neighbour.
    const before = templateBlocks
      .slice(0, index)
      .reverse()
      .find((b) => placed.has(b.id));
    const at = before ? result.findIndex((b) => b.id === before.id) + 1 : 0;
    result.splice(at, 0, block);
    placed.add(block.id);
  });
  for (const block of added) if (!placed.has(block.id)) result.push(block);
  const header = result.find((block) => block.type === "header");
  const body = result.filter((block) => block !== header);
  return withFixedPlaces(header ? [header, ...body] : body);
}

/** The template as this one document prints it. */
export function applyDocumentEdit<
  T extends Pick<DocumentTemplate, "blocks" | "settings">
>(template: T, edit: DocumentEdit | null): T {
  if (!edit) return template;
  return {
    ...template,
    blocks: orderedBlocks(template.blocks, edit.settings).map((original) => {
      const block = forPrinting(original, edit);
      const change = edit.blocks[block.id];
      if (!change) return block;
      const next: Record<string, unknown> = {
        ...block,
        text: { ...block.text, ...change.text },
        hidden: hiddenWith(block.hidden, change),
        // A block the editor offers no switch for prints, whatever the edit says.
        visible:
          BLOCK_META[block.type].hideable === false ||
          (change.visible ?? block.visible)
      };
      for (const field of ownEditFields(block.type)) {
        if (change[field] !== undefined)
          next[field] = change[field] ?? undefined;
      }
      return next as DocumentBlock;
    }),
    settings: {
      ...template.settings,
      text: { ...template.settings.text, ...edit.settings.text },
      hidden: hiddenWith(template.settings.hidden, edit.settings),
      valueEdits: edit.settings.valueEdits,
      headerOptions: edit.settings.headerOptions,
      formats: mergeFormatOverrides(
        template.settings.formats,
        edit.settings.formats
      )
    }
  };
}

/** What a word prints: the stored text, else the catalog's default. */
function printed(
  entries: readonly TextEntry[],
  stored: Record<string, string> | undefined
) {
  return new Map(
    entries.map((entry) => [entry.key, stored?.[entry.key] ?? entry.default])
  );
}

/** What the edited hidden list adds to the template's, and takes from it. */
function hiddenChange(
  base: string[] | undefined,
  edited: string[] | undefined
) {
  const hide = (edited ?? []).filter((key) => !base?.includes(key));
  const show = (base ?? []).filter((key) => !edited?.includes(key));
  return {
    ...(hide.length > 0 ? { hide } : {}),
    ...(show.length > 0 ? { show } : {})
  };
}

/** An own field to compare; an emptied title or label is the same as none. */
function ownJson(value: unknown) {
  return JSON.stringify(value === "" ? null : (value ?? null));
}

/** Only the words, toggles and terms that differ from the template. */
function changedText(
  entries: readonly TextEntry[],
  base: Record<string, string> | undefined,
  edited: Record<string, string> | undefined
) {
  const before = printed(entries, base);
  const after = printed(entries, edited);
  const text = Object.fromEntries(
    [...after].filter(([key, value]) => before.get(key) !== value)
  );
  return Object.keys(text).length > 0 ? text : undefined;
}

/** The keys `edited` sets to another value than `base`, if any. */
function changedKeys<T extends object>(
  base: T | undefined,
  edited: T | undefined
): Partial<T> | undefined {
  const changed = Object.entries(edited ?? {}).filter(
    ([key, value]) => value !== undefined && value !== base?.[key as keyof T]
  );
  return changed.length > 0
    ? (Object.fromEntries(changed) as Partial<T>)
    : undefined;
}

/**
 * The edit that turns `base` (the company template) into `edited` (what the user
 * left in the editor). A word set back to the template's word leaves no key.
 */
export function diffDocumentEdit(
  documentType: DocumentTemplateType,
  base: Pick<DocumentTemplate, "blocks" | "settings">,
  edited: Pick<DocumentTemplate, "blocks" | "settings">
): DocumentEdit {
  const blocks: Record<string, BlockEdit> = {};
  for (const block of base.blocks) {
    const after = edited.blocks.find((b) => b.id === block.id);
    if (!after) continue;
    const change: BlockEdit = hiddenChange(block.hidden, after.hidden);
    const text = changedText(
      getTextEntries(documentType, block.type),
      block.text,
      after.text
    );
    if (text) change.text = text;
    if (block.visible !== after.visible) change.visible = after.visible;
    if (after.type === block.type) {
      const before = block as Record<string, unknown>;
      const edited = after as Record<string, unknown>;
      for (const field of ownEditFields(block.type)) {
        if (ownJson(before[field]) !== ownJson(edited[field])) {
          // Null: the template's is cleared here (Terms then prints the company's).
          change[field] = edited[field] ?? null;
        }
      }
    }
    if (Object.keys(change).length > 0) blocks[block.id] = change;
  }

  const settings: DocumentEdit["settings"] = hiddenChange(
    base.settings.hidden,
    edited.settings.hidden
  );
  const text = changedText(
    getTextEntries(documentType, "document"),
    base.settings.text,
    edited.settings.text
  );
  if (text) settings.text = text;
  if (!isEmptyValueEdits(edited.settings.valueEdits)) {
    settings.valueEdits = edited.settings.valueEdits;
  }
  const templateIds = new Set(base.blocks.map((block) => block.id));
  const added = edited.blocks.filter((block) => !templateIds.has(block.id));
  if (added.length > 0) settings.added = added;
  const draftIds = edited.blocks.map((block) => block.id);
  // Compared as printed: the header always prints first, so a template listing
  // the watermark before it must not read as a move.
  const printedIds = (order: string[]) =>
    orderedBlocks(base.blocks, { added, order }).map((block) => block.id);
  const defaultIds = [...base.blocks, ...added].map((block) => block.id);
  // A repeated id is kept so validateDocumentEdit refuses it.
  if (
    new Set(draftIds).size !== draftIds.length ||
    JSON.stringify(printedIds(draftIds)) !==
      JSON.stringify(printedIds(defaultIds))
  ) {
    settings.order = draftIds;
  }
  const headerOptions = changedKeys(
    base.settings.headerOptions,
    edited.settings.headerOptions
  );
  if (headerOptions) settings.headerOptions = headerOptions;
  const formats = changedKeys(base.settings.formats, edited.settings.formats);
  if (formats) settings.formats = formats;

  return { blocks, settings };
}

export function isEmptyDocumentEdit(edit: DocumentEdit): boolean {
  return (
    Object.keys(edit.blocks).length === 0 &&
    Object.keys(edit.settings).length === 0
  );
}

/**
 * What an edit itself gets wrong. A company template's own problem is left out:
 * this document cannot fix it, and it must not stop the document's save.
 */
export function validateDocumentEdit(
  documentType: DocumentEditType,
  template: Pick<DocumentTemplate, "blocks" | "settings">,
  edit: DocumentEdit
): TextProblem[] {
  const templateType = documentEditTemplateType(documentType);
  const printed = applyDocumentEdit(template, edit);
  return [
    ...layoutProblems(templateType, template, edit),
    ...hiddenBlockProblems(template, edit),
    ...editTextProblems(documentType, template, edit, printed)
  ];
}

/** The editor offers no switch for a block that must print; a crafted save is refused too. */
function hiddenBlockProblems(
  template: Pick<DocumentTemplate, "blocks">,
  edit: DocumentEdit
): TextProblem[] {
  return Object.entries(edit.blocks).flatMap(([blockId, change]) => {
    if (change.visible !== false) return [];
    const type = template.blocks.find((block) => block.id === blockId)?.type;
    if (!type || BLOCK_META[type].hideable) return [];
    return [
      {
        blockId,
        field: "visible",
        code: "notHideable" as const,
        message: `${BLOCK_META[type].label}: cannot be hidden`
      }
    ];
  });
}

/** The editor adds only what the document prints, in a valid order; a crafted save is refused too. */
function layoutProblems(
  documentType: DocumentTemplateType,
  template: Pick<DocumentTemplate, "blocks">,
  edit: DocumentEdit
): TextProblem[] {
  const { added = [], order } = edit.settings;
  const textOnly = extensionSupport(documentType) === "text";
  const ids = new Set(template.blocks.map((block) => block.id));
  const problem = (blockId: string, field: string, message: string) => ({
    blockId,
    field,
    code: "invalidLayout" as const,
    message
  });
  const problems: TextProblem[] = [];
  for (const block of added) {
    const { label, isBuiltIn } = BLOCK_META[block.type];
    if (isBuiltIn) {
      problems.push(
        problem(block.id, "added", `${label}: cannot be added to one document`)
      );
    } else if (textOnly && block.type !== "field") {
      problems.push(
        problem(block.id, "added", `${label}: this document cannot print it`)
      );
    }
    if (ids.has(block.id)) {
      problems.push(
        problem(block.id, "added", `${block.id}: another section has this id`)
      );
    }
    ids.add(block.id);
  }
  const seen = new Set<string>();
  for (const id of order ?? []) {
    if (!ids.has(id) || seen.has(id)) {
      problems.push(
        problem(
          "document",
          "order",
          `${id}: not a section of this document, or listed twice`
        )
      );
    }
    seen.add(id);
  }
  return problems;
}

function editTextProblems(
  documentType: DocumentEditType,
  template: Pick<DocumentTemplate, "blocks" | "settings">,
  edit: DocumentEdit,
  printed: Pick<DocumentTemplate, "blocks" | "settings">
): TextProblem[] {
  // Template type and locks both from the edit type, so no caller can check
  // an edit without its locks.
  return validateTemplateText(
    {
      documentType: documentEditTemplateType(documentType),
      blocks: printed.blocks,
      settings: printed.settings
    },
    { locked: editLockedTokens(documentType) }
  ).filter(({ blockId, code, field }) => {
    if (code === "valueLocked") return true;
    if (blockId === "document") {
      return (
        edit.settings.text?.[field] !== undefined ||
        edit.settings.hide?.includes(field) === true
      );
    }
    // A section this document added is the edit's own: each of its problems counts.
    if (edit.settings.added?.some((block) => block.id === blockId)) return true;
    const change = edit.blocks[blockId];
    if (!change) return false;
    // An own field's problem is named by the field, or by a piece of it ("rows.0.label").
    const [head, index] = field.split(".");
    const type = printed.blocks.find((b) => b.id === blockId)?.type;
    const own = type ? ownEditFields(type).find((f) => f === head) : undefined;
    if (
      change.text?.[field] !== undefined ||
      change.hide?.includes(field) === true
    ) {
      return true;
    }
    if (own === undefined || change[own] === undefined) return false;
    if (own !== "rows") return true;
    // A row the template also has keeps the template's problem, wherever
    // the edit moved it.
    const base = template.blocks.find((b) => b.id === blockId);
    const baseRows = new Set(
      (base?.type === "keyValue" ? base.rows : []).map((row) =>
        JSON.stringify(row)
      )
    );
    return !baseRows.has(JSON.stringify(change.rows?.[Number(index)] ?? null));
  });
}

/** Refused even in a preview: a figure the record does not say would print. */
export function isFigureProblem({ code }: TextProblem): boolean {
  return (
    code === "amountRemoved" ||
    code === "amountChanged" ||
    code === "valueLocked"
  );
}

/**
 * The edit a record's preview or download prints, or why it may not print. A
 * locked record prints its saved edit, whatever was posted. An open record prints
 * the draft reduced to what differs from the template, as a save would. No draft
 * prints a figure the record does not say; a download also refuses what a save would.
 */
export async function editToPrint(args: {
  documentType: DocumentEditType;
  locked: boolean;
  isDownload: boolean;
  draft:
    | (Pick<DocumentTemplate, "blocks" | "settings"> & {
        notes?: JSONContent | null;
        partNumberDisplay?: PartNumberDisplay;
      })
    | null;
  readSaved: () => Promise<DocumentEdit | null>;
  readTemplate: () => Promise<Pick<DocumentTemplate, "blocks" | "settings">>;
}): Promise<{ edit: DocumentEdit | null } | { refused: string }> {
  const { documentType, draft, isDownload } = args;
  if (args.locked) return { edit: await args.readSaved() };
  if (!draft) return { refused: "Invalid document" };

  const template = await args.readTemplate();
  const templateType = documentEditTemplateType(documentType);
  const edit = diffDocumentEdit(templateType, template, draft);
  const problems = validateDocumentEdit(documentType, template, edit).filter(
    (problem) => isDownload || isFigureProblem(problem)
  );
  return problems.length > 0
    ? { refused: problems.map((problem) => problem.message).join("\n") }
    : {
        edit: {
          ...edit,
          notes: draft.notes,
          partNumberDisplay: draft.partNumberDisplay
        }
      };
}

/**
 * An edit as read from storage, without any value it may not change. The save
 * refuses these, so one here predates a variable being locked.
 */
export function withoutLockedValues(
  documentType: DocumentEditType,
  edit: DocumentEdit
): DocumentEdit {
  const valueEdits = edit.settings.valueEdits;
  if (!valueEdits) return edit;
  return {
    ...edit,
    settings: {
      ...edit.settings,
      valueEdits: withoutLockedValueEdits(documentType, valueEdits)
    }
  };
}

/** Value edits without any value an edit of this type may not change; a row
 *  left with none is dropped. */
export function withoutLockedValueEdits(
  documentType: DocumentEditType,
  valueEdits: ValueEdits
): ValueEdits {
  const locked = editLockedTokens(documentType);
  const allowed = (values: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(values).filter(([token]) => !locked.has(token))
    );
  return {
    document: valueEdits.document && allowed(valueEdits.document),
    rows: Object.fromEntries(
      Object.entries(valueEdits.rows ?? {})
        .map(([key, values]) => [key, allowed(values)] as const)
        .filter(([, values]) => Object.keys(values).length > 0)
    )
  };
}
