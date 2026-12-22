// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { resolveCompanyLabelLogo } from "@carbon/documents/labels";
import {
  ensureFont,
  PartialIdTagPDF,
  withPartialIdTagQrCodes
} from "@carbon/documents/pdf";
import {
  generatePartialIdTagZPL,
  type PartialIdTagLabelItem
} from "@carbon/documents/zpl";
import { labelSizes, withLabelDpi } from "@carbon/utils/labels";
import type { SupabaseClient } from "@supabase/supabase-js";
import { renderPdfToBuffer } from "./document-data.server";
import { getCompanyLogoForLabel } from "./label-company.server";

type RenderPartialIdTagArgs = {
  companyId: string;
  labels: PartialIdTagLabelItem[];
  /** The MES the tag's QR code opens. */
  baseUrl: string;
  /** The printer's dots per inch; omitted, the 4x6 label's own. */
  dpi?: number;
};

/**
 * Partial ID tags as one file, for the print task (one tag, at the printer's
 * dpi) and the MES downloads (many tags): ZPL, one 4" x 6" label per tag, or
 * a PDF, one 4" x 6" page per tag. Reads the company logo with `client`.
 *
 * @throws When the 4x6 label size is missing.
 */
export function renderPartialIdTagLabels(
  client: SupabaseClient<Database>,
  args: RenderPartialIdTagArgs & { format: "zpl" }
): Promise<string>;
export function renderPartialIdTagLabels(
  client: SupabaseClient<Database>,
  args: RenderPartialIdTagArgs & { format: "pdf" }
): Promise<Buffer>;
export async function renderPartialIdTagLabels(
  client: SupabaseClient<Database>,
  args: RenderPartialIdTagArgs & { format: "zpl" | "pdf" }
): Promise<string | Buffer> {
  const { companyId, labels, baseUrl, format } = args;
  // The tag's layout is fixed at 4x6, whatever the printer's media.
  const size = labelSizes.find((labelSize) => labelSize.id === "label4x6");
  if (!size) throw new Error("The 4x6 label size is missing");
  const labelSize = withLabelDpi(size, args.dpi);

  const logo = await resolveCompanyLabelLogo(
    await getCompanyLogoForLabel(client, companyId),
    labelSize
  );

  if (format === "zpl") {
    return labels
      .map((label) =>
        generatePartialIdTagZPL(label, {
          baseUrl,
          dpi: labelSize.zpl?.dpi,
          logo
        })
      )
      .join("\n");
  }

  await ensureFont();
  // Called as a function (it uses no hooks), so this package needs no JSX.
  return renderPdfToBuffer(
    PartialIdTagPDF({
      labels: await withPartialIdTagQrCodes(labels, baseUrl),
      logo
    })
  );
}
