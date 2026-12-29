// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DOCUMENT_DEFINITIONS } from "./documents";
import { mapDocumentDefinitions } from "./documents";
import { isEditableValue, type MergeField } from "./merge";
import type { DocumentTemplateType } from "./schema";

type DocumentDefinitions = typeof DOCUMENT_DEFINITIONS;

/** Catalog of insertable merge fields per document type (editor-facing). */
export const MERGE_FIELDS = mapDocumentDefinitions(
  (definition) => definition.mergeFields
) as {
  readonly [D in DocumentTemplateType]: DocumentDefinitions[D]["mergeFields"];
};

/**
 * The variables of one table row. They are filled once per row, so only a text
 * whose `row` is their prefix can use them.
 */
export const LINE_MERGE_FIELDS = mapDocumentDefinitions(
  (definition) => definition.lineMergeFields
) as {
  readonly [
    D in DocumentTemplateType
  ]: DocumentDefinitions[D]["lineMergeFields"];
};

/** The per-row variable names one document type offers, as a type. */
export type LineMergeToken<D extends DocumentTemplateType> =
  (typeof LINE_MERGE_FIELDS)[D][number]["token"];

/** One table's variables as values, by their prefix. */
export type RowVars<D extends DocumentTemplateType, P extends string> = Record<
  Extract<LineMergeToken<D>, `${P}.${string}`>,
  string
>;

/** The variables of one document's table rows; `row` keeps one table's. */
export function getLineMergeFields(
  documentType: DocumentTemplateType,
  row?: string
): readonly MergeField[] {
  const fields: readonly MergeField[] = LINE_MERGE_FIELDS[documentType];
  return row ? fields.filter((f) => f.token.startsWith(`${row}.`)) : fields;
}

/**
 * The variable an item custom field prints as in a text, or null where it cannot
 * print: a packing slip line row, or anywhere on a tracking label.
 */
export function itemCustomFieldToken(
  documentType: string,
  row: string | undefined,
  fieldId: string
): string | null {
  if (documentType === "packingSlip" && row === "line") {
    return `${ITEM_CUSTOM_FIELD_PREFIX.packingSlip}${fieldId}`;
  }
  if (documentType === "trackingLabel") {
    return `${ITEM_CUSTOM_FIELD_PREFIX.trackingLabel}${fieldId}`;
  }
  return null;
}

/** The prefix of an item custom field variable, per document that prints one. */
export const ITEM_CUSTOM_FIELD_PREFIX = {
  packingSlip: "line.custom.",
  trackingLabel: "item.custom."
} as const;

/**
 * The field id an item custom field variable names, or null. An id is word
 * characters, as `TOKEN_RE` reads a variable: base58 (`VCE7bU3N3hmDy3QSZF1hs8`)
 * or a legacy `cf_…`.
 */
export function itemCustomFieldId(token: string): string | null {
  return /^(?:line|item)\.custom\.(\w+)$/.exec(token)?.[1] ?? null;
}

/** The variable names one document type offers, as a type. */
export type MergeToken<D extends DocumentTemplateType> =
  (typeof MERGE_FIELDS)[D][number]["token"];

export function getMergeFields(
  documentType: DocumentTemplateType
): readonly MergeField[] {
  return MERGE_FIELDS[documentType];
}

/** Every variable a document type prints: its own and its table rows'. */
export function allMergeFields(
  documentType: DocumentTemplateType
): readonly MergeField[] {
  return [...getMergeFields(documentType), ...getLineMergeFields(documentType)];
}

/** The variables one document cannot give its own value. */
export function lockedTokens(documentType: DocumentTemplateType): Set<string> {
  return new Set(
    allMergeFields(documentType)
      .filter((field) => !isEditableValue(field))
      .map((field) => field.token)
  );
}
