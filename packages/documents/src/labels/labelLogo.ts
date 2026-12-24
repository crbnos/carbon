// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DEFAULT_LABEL_DPI, type LabelSize } from "@carbon/utils/labels";
import type { DocumentTemplate, LabelLogoBlock } from "../template";
import { resolveTemplate } from "../template";

export interface ResolvedLabelLogo {
  /** Color logo URL for the PDF. */
  color?: string | null;
  /** Monochrome PNG data URL (PDF B&W). */
  mono?: string | null;
  /** ZPL `^GFA` graphic field. */
  gfa?: string | null;
  /** Rendered logo width in dots (for ZPL placement). */
  widthDots?: number;
}

/**
 * If the tracking-label template has a visible logo block, resolve the company
 * logo into a color URL (PDF), a monochrome PNG (PDF B&W) and a ZPL `^GFA`
 * graphic — the last two via the shared image pipeline (`renderLabelLogo`).
 * Returns null when there's no logo block or no company logo.
 */
export async function resolveLabelLogo(
  company: { logoLight?: string | null; logoLightIcon?: string | null } | null,
  template: DocumentTemplate | null,
  labelSize: LabelSize
): Promise<ResolvedLabelLogo | null> {
  const resolved = resolveTemplate("trackingLabel", template);
  const logoBlock = resolved.blocks.find(
    (b) => b.type === "labelLogo" && b.visible
  );
  if (!logoBlock || logoBlock.type !== "labelLogo") return null;
  const { variant, crop } = logoBlock;
  return resolveCompanyLabelLogo(company, labelSize, { variant, crop });
}

/**
 * The company logo for a label, with no template check: a fixed layout shows
 * it whenever it is set. With `maxHeightInches`, a logo taller than that at
 * 30% of the label's width is rendered again, narrower, at the height it
 * prints: a graphic shrunk after its threshold loses dots.
 */
export async function resolveCompanyLabelLogo(
  company: { logoLight?: string | null; logoLightIcon?: string | null } | null,
  labelSize: LabelSize,
  {
    variant = "mark",
    crop,
    maxHeightInches
  }: {
    variant?: "mark" | "icon";
    crop?: LabelLogoBlock["crop"];
    maxHeightInches?: number;
  } = {}
): Promise<ResolvedLabelLogo | null> {
  const color =
    variant === "icon"
      ? (company?.logoLightIcon ?? company?.logoLight)
      : (company?.logoLight ?? company?.logoLightIcon);
  if (!color) return null;

  // Logo width ≈ 30% of the label, in printer dots.
  const dpi = labelSize.zpl?.dpi ?? DEFAULT_LABEL_DPI;
  const labelInches = labelSize.zpl?.width ?? labelSize.width;
  const widthDots = Math.round(labelInches * dpi * 0.3);

  try {
    const imgRes = await fetch(color);
    const bytes = new Uint8Array(await imgRes.arrayBuffer());
    const { renderLabelLogo } = await import("@carbon/files/media/node");
    // ZPL/mono can't clip at render — crop before the threshold.
    // The company logo may be a JPEG or WebP, not only a PNG.
    const extension =
      imgRes.headers.get("content-type")?.split("/")[1]?.split(";")[0] ?? "png";
    let logo = await renderLabelLogo(bytes, extension, { widthDots, crop });
    // The pipeline sizes a logo by its width only; the aspect is known once
    // it has rendered.
    const maxHeightDots =
      maxHeightInches === undefined ? null : Math.round(maxHeightInches * dpi);
    if (maxHeightDots !== null && logo.heightDots > maxHeightDots) {
      logo = await renderLabelLogo(bytes, extension, {
        widthDots: Math.max(
          1,
          Math.floor((logo.widthDots * maxHeightDots) / logo.heightDots)
        ),
        crop
      });
    }
    return {
      color,
      mono: logo.monoPng,
      gfa: logo.gfa,
      widthDots: logo.widthDots
    };
  } catch {
    // Logo unreadable — color logo still works in the PDF.
    return { color };
  }
}
