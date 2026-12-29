// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A pick label, read once and rendered the same way by the MES downloads and
// the print job. The ZPL needs nothing more than `generatePickLabelZPL`.

import type { Database } from "@carbon/database";
import {
  getPickLabel,
  type PickLabelData,
  type PickLabelRefusal
} from "@carbon/database/pick-labels";
import {
  type PickLabelSettings,
  pickLabelPdfPageSize
} from "@carbon/documents/labels";
import { getPickLabelPages, PickLabelPDF } from "@carbon/documents/pdf";
import { getMESUrl } from "@carbon/env";
import type { LabelSize } from "@carbon/utils/labels";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { renderPdfToBuffer } from "./document-data.server";
import { getCompanyFormats } from "./document-edit.server";

/** One picked line's label, and what the company prints it with. */
export type PickLabelDocument = {
  label: PickLabelData;
  settings: PickLabelSettings;
};

/** The document, why the line has no label, or the failed read. */
export type PickLabelDocumentRead =
  | { document: PickLabelDocument; refusal: null; error: null }
  | { document: null; refusal: PickLabelRefusal; error: null }
  | { document: null; refusal: null; error: PostgrestError };

/**
 * A picking list line's pick label with the company's formats and the MES its
 * code opens. The client decides what the label can show: the print job and
 * the MES downloads both pass the service role, after their permission check.
 *
 * @throws when the company's formats cannot be read.
 */
export async function loadPickLabelDocument(
  client: SupabaseClient<Database>,
  args: { pickingListLineId: string; companyId: string }
): Promise<PickLabelDocumentRead> {
  const [read, formats] = await Promise.all([
    getPickLabel(client, args),
    getCompanyFormats(client, args.companyId)
  ]);
  if (read.error) return { document: null, refusal: null, error: read.error };
  if (read.refusal) {
    return { document: null, refusal: read.refusal, error: null };
  }
  return {
    document: {
      label: read.data,
      settings: { mesUrl: getMESUrl(), formats }
    },
    refusal: null,
    error: null
  };
}

/**
 * The pick label as a PDF of one page: at `labelSize` when it holds a label,
 * else 4" x 2" (`pickLabelPdfPageSize`).
 */
export async function renderPickLabelPdf(
  document: PickLabelDocument,
  labelSize: LabelSize | undefined
): Promise<Buffer> {
  const pageSize = pickLabelPdfPageSize(labelSize);
  const pages = await getPickLabelPages(
    [document.label],
    pageSize,
    document.settings
  );
  // Called as a function (it uses no hooks), so this package needs no JSX.
  return renderPdfToBuffer(PickLabelPDF({ pages, labelSize: pageSize }));
}
