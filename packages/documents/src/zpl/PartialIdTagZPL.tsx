// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DEFAULT_LABEL_DPI } from "@carbon/utils/labels";
import type { ResolvedLabelLogo } from "../labels/labelLogo";
import {
  PARTIAL_ID_TAG_LAYOUT,
  type PartialIdTagLabelItem,
  partialIdTagLines,
  partialIdTagUrl
} from "../labels/PartialIdTagLayout";
import { qrModuleCount } from "./ProductLabelZPL";
import { zplFieldData } from "./utils";

/**
 * A logo's uncompressed `^GFA` (`toGraphicField` in `@carbon/files`), scaled
 * down to fit `boxWidth` x `boxHeight` dots with its aspect kept, each dot
 * taken from the nearest source dot. A graphic is a fixed bitmap: printed
 * whole, a tall one runs over the lines under it. One that fits is returned
 * as it is; one this cannot read is null, so it is left out, never printed
 * past its box.
 */
function fitLogoToBox(
  gfa: string,
  widthDots: number | undefined,
  boxWidth: number,
  boxHeight: number
): string | null {
  const field = /^\^GFA,(\d+),\1,(\d+),([0-9A-F]+)$/.exec(gfa);
  if (!field) return null;
  const total = Number(field[1]);
  const rowBytes = Number(field[2]);
  const hex = field[3]!;
  if (rowBytes < 1 || total % rowBytes !== 0 || hex.length !== total * 2) {
    return null;
  }
  const rows = total / rowBytes;
  const width = Math.min(widthDots ?? rowBytes * 8, rowBytes * 8);
  if (width < 1) return null;
  if (width <= boxWidth && rows <= boxHeight) return gfa;

  // Whole dots: the side that binds takes the box's size.
  const byHeight = boxHeight * width <= boxWidth * rows;
  const toWidth = byHeight
    ? Math.max(1, Math.floor((width * boxHeight) / rows))
    : boxWidth;
  const toRows = byHeight
    ? boxHeight
    : Math.max(1, Math.floor((rows * boxWidth) / width));
  const toRowBytes = Math.ceil(toWidth / 8);

  const source = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    source[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  }
  const scaled = new Uint8Array(toRowBytes * toRows);
  for (let y = 0; y < toRows; y++) {
    const fromY = Math.min(rows - 1, Math.floor(((y + 0.5) * rows) / toRows));
    for (let x = 0; x < toWidth; x++) {
      const fromX = Math.min(
        width - 1,
        Math.floor(((x + 0.5) * width) / toWidth)
      );
      const byte = source[fromY * rowBytes + (fromX >> 3)]!;
      if (byte & (0x80 >> (fromX & 7))) {
        scaled[y * toRowBytes + (x >> 3)]! |= 0x80 >> (x & 7);
      }
    }
  }
  const scaledHex = Array.from(scaled, (byte) =>
    byte.toString(16).padStart(2, "0")
  )
    .join("")
    .toUpperCase();
  return `^GFA,${scaled.length},${scaled.length},${toRowBytes},${scaledHex}`;
}

/**
 * The ZPL of one partial ID tag, at 4" x 6" whatever the printer's media.
 *
 * @param options.dpi - The printer's dots per inch; omitted, 203.
 * @param options.logo - The company logo; its `^GFA` is fitted to the header.
 */
export function generatePartialIdTagZPL(
  item: PartialIdTagLabelItem,
  options: {
    baseUrl: string;
    dpi?: number;
    logo?: ResolvedLabelLogo | null;
  }
): string {
  const { baseUrl, logo } = options;
  const dpi = options.dpi || DEFAULT_LABEL_DPI;
  const dots = (inches: number) => Math.round(inches * dpi);
  const layout = PARTIAL_ID_TAG_LAYOUT;
  const { margin } = layout;
  const align = { left: "L", center: "C", right: "R" } as const;

  let zpl = `^XA^PW${dots(layout.width)}^LL${dots(layout.height)}^MNW^CI28`;

  const logoField = logo?.gfa
    ? fitLogoToBox(
        logo.gfa,
        logo.widthDots,
        dots(layout.logoWidth),
        dots(layout.logoHeight)
      )
    : null;
  if (logoField) {
    zpl += `^FO${dots(margin)},${dots(layout.titleY)}${logoField}^FS`;
  }

  // Centre the code in its slot: ZPL sizes it by whole modules.
  const url = partialIdTagUrl(item, baseUrl);
  const slot = dots(layout.codeSize);
  const modules = qrModuleCount(new TextEncoder().encode(url).length);
  const magnification = Math.max(2, Math.min(10, Math.floor(slot / modules)));
  const offset = Math.max(0, Math.floor((slot - magnification * modules) / 2));
  zpl +=
    `^FO${dots(layout.codeX) + offset},${dots(layout.codeY)}` +
    `^BQN,2,${magnification}^FDMA,${url}^FS`;

  // A filled box: its border is as thick as the box is high.
  zpl +=
    `^FO${dots(margin)},${dots(layout.barY)}` +
    `^GB${dots(layout.fullWidth)},${dots(layout.barHeight)},${dots(layout.barHeight)},B^FS`;

  for (const line of partialIdTagLines(item)) {
    zpl +=
      `^FO${dots(line.x)},${dots(line.y)}^A0N,${dots(line.size)},${dots(line.size)}` +
      (line.box
        ? `^FB${dots(line.box.width)},1,0,${align[line.box.align]}`
        : "") +
      (line.inverse ? "^FR" : "") +
      zplFieldData(line.text);
  }

  zpl += "^XZ";
  return zpl;
}
