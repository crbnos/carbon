// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type {
  DocumentEdit,
  DocumentEditType,
  DocumentTemplate
} from "@carbon/documents/template";
import {
  applyDocumentEdit,
  documentEditSchema,
  resolveTemplate,
  toDocumentTemplate,
  withoutLockedValues
} from "@carbon/documents/template";
import {
  type DocumentFormats,
  toCompanyFormats,
  withFormatOverrides
} from "@carbon/documents/utils";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";

const logger = getLogger("lib", "document-edit");

/**
 * The saved edits to one document (`documentEdit`), or null when it has none.
 * Every renderer of that document applies them, so the live PDF, the PDF saved
 * at send time and the email attachment print the same words. A failed read
 * throws: printing or emailing the document without its edits would be wrong.
 */
export async function getDocumentEdit(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    documentType: DocumentEditType;
    documentId: string;
  }
): Promise<DocumentEdit | null> {
  const { data, error } = await client
    .from("documentEdit")
    .select("blocks, settings")
    .eq("companyId", args.companyId)
    .eq("documentType", args.documentType)
    .eq("documentId", args.documentId)
    .maybeSingle();
  if (error) {
    logger.error("Failed to read the document's edits", { ...args, error });
    throw new Error("The document's edits could not be read.");
  }
  if (!data) return null;
  const parsed = documentEditSchema.safeParse(data);
  if (!parsed.success) {
    logger.error("The document's stored edits do not parse", {
      ...args,
      error: parsed.error
    });
    throw new Error("The document's stored edits could not be read.");
  }
  return withoutLockedValues(args.documentType, parsed.data);
}

/** The company's template for this type, the default when none is saved. */
export async function getCompanyTemplate(
  client: SupabaseClient<Database>,
  args: { companyId: string; documentType: DocumentEditType }
): Promise<DocumentTemplate> {
  const stored = await client
    .from("documentTemplate")
    .select("*")
    .eq("companyId", args.companyId)
    .eq("documentType", args.documentType)
    .maybeSingle();
  if (stored.error) {
    logger.error("Failed to read the document template", {
      ...args,
      error: stored.error
    });
    throw new Error("The document template could not be read.");
  }
  return resolveTemplate(
    args.documentType,
    toDocumentTemplate(stored.data, args.documentType)
  );
}

/**
 * The language and formats set for the company: what a document prints with
 * until its template, or the document itself, overrides them.
 */
export async function getCompanyFormats(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<DocumentFormats> {
  const { data, error } = await client
    .from("companySettings")
    .select("language, dateFormat, numberFormat")
    .eq("id", companyId)
    .single();
  if (error) {
    logger.error("Failed to read the company's formats", { companyId, error });
    throw new Error("The company's language and formats could not be read.");
  }
  return toCompanyFormats(data);
}

/** What one document prints with. */
export type PrintedDocument = {
  template: DocumentTemplate;
  formats: DocumentFormats;
};

/**
 * The template and formats one document prints with: the company's, with this
 * document's edits on top. Pass `edit` to print those instead of the saved
 * ones. Every document renderer reads them here, so none can forget the edits.
 */
export async function getPrintedDocument(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    documentType: DocumentEditType;
    documentId: string;
  },
  edit?: DocumentEdit | null
): Promise<PrintedDocument> {
  const [companyFormats, companyTemplate, printedEdit] = await Promise.all([
    getCompanyFormats(client, args.companyId),
    getCompanyTemplate(client, args),
    edit !== undefined ? edit : getDocumentEdit(client, args)
  ]);
  const template = applyDocumentEdit(companyTemplate, printedEdit);
  return {
    template,
    formats: withFormatOverrides(companyFormats, template.settings.formats)
  };
}
