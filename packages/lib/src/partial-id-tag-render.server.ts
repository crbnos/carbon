// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  type ResolvedLabelLogo,
  resolveCompanyLabelLogo
} from "@carbon/documents/labels";
import {
  ensureFont,
  PartialIdTagPDF,
  withPartialIdTagQrCodes
} from "@carbon/documents/pdf";
import {
  generatePartialIdTagZPL,
  PARTIAL_ID_TAG_LAYOUT,
  type PartialIdTagLabelItem
} from "@carbon/documents/zpl";
import { type LabelSize, labelSizes, withLabelDpi } from "@carbon/utils/labels";
import type { SupabaseClient } from "@supabase/supabase-js";
import { renderPdfToBuffer } from "./document-data.server";
import {
  getCompanyLogoForLabel,
  type LabelCompany
} from "./label-company.server";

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

  const logo = await resolvePartialIdTagLogo(
    companyId,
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

/** How long a rendered logo is kept: a save's print jobs run within it. */
const LOGO_TTL_MS = 5 * 60_000;

/** Rendered tag logos, by company, logo URL and dpi, for this process. */
const tagLogos = new Map<
  string,
  { expiresAt: number; logo: Promise<ResolvedLabelLogo | null> }
>();

/**
 * The company logo as a tag prints it, rendered at the size of the tag's logo
 * box. A save queues one print job per tag, so a rendered logo is kept for
 * five minutes, by company, logo URL and dpi: one logo for the save, not one
 * fetch per tag. A new logo is stored under a new path, so it prints at once.
 * A logo that failed to render is not kept.
 */
export function resolvePartialIdTagLogo(
  companyId: string,
  company: LabelCompany | null,
  labelSize: LabelSize
): Promise<ResolvedLabelLogo | null> {
  // The tag prints the full logo, else the icon (`resolveCompanyLabelLogo`).
  const url = company?.logoLight ?? company?.logoLightIcon;
  if (!url) return Promise.resolve(null);

  // A monotonic clock: a TTL measures elapsed time, not a date.
  const now = performance.now();
  for (const [key, entry] of tagLogos) {
    if (entry.expiresAt <= now) tagLogos.delete(key);
  }
  const key = `${companyId}|${url}|${labelSize.zpl?.dpi ?? ""}`;
  const kept = tagLogos.get(key);
  if (kept) return kept.logo;

  const logo = resolveCompanyLabelLogo(company, labelSize, {
    maxHeightInches: PARTIAL_ID_TAG_LAYOUT.logoHeight
  });
  const entry = { expiresAt: now + LOGO_TTL_MS, logo };
  tagLogos.set(key, entry);
  // An unreadable logo answers its color URL alone, with no graphic.
  const forget = () => {
    if (tagLogos.get(key) === entry) tagLogos.delete(key);
  };
  logo.then((resolved) => {
    if (!resolved?.gfa) forget();
  }, forget);
  return logo;
}
