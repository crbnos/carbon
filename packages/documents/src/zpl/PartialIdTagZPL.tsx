// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DEFAULT_LABEL_DPI, type LabelSize } from "@carbon/utils/labels";
import { parseAbsolute, toCalendarDate } from "@internationalized/date";
import type { ResolvedLabelLogo } from "../labels/labelLogo";
import { type DocumentFormats, formatDocumentDate } from "../utils/formats";
import { fitKanbanLabelText, wrapKanbanLabelText } from "./KanbanLabelZPL";
import { qrModuleCount } from "./ProductLabelZPL";
import { zplFieldData } from "./utils";

export type PartialIdTagLabelItem = {
  id: string;
  partialIdTagId: string;
  customerName: string | null;
  /** Part number and revision. */
  itemReadableId: string;
  itemDescription: string | null;
  jobReadableId: string;
  /** The job quantity with its unit, without a thousands separator: "2000 EA". */
  jobQuantity: string;
  /** The tag's quantity, formatted: "500". */
  quantity: string;
  unitOfMeasureCode: string | null;
  batchNumber: string | null;
  containerNumber: number;
  containerCount: number;
  remarks: string | null;
  /** When the tag was made, in the job location's time zone: "12/18/2026 13:05". */
  createdAtText: string;
  createdByName: string;
};

/** The QR target: the tag's own MES page, which opens its job. */
export function partialIdTagUrl(
  item: Pick<PartialIdTagLabelItem, "id">,
  baseUrl: string
): string {
  return `${baseUrl}/x/partial-id-tag/${item.id}`;
}

/** "TAG 2 OF 4". */
export function partialIdTagContainerText(
  item: Pick<PartialIdTagLabelItem, "containerNumber" | "containerCount">
): string {
  return `TAG ${item.containerNumber} OF ${item.containerCount}`;
}

/** The day in `timeZone` as the company writes dates, then HH:mm (24 h). */
export function formatPartialIdTagStamp(
  createdAt: string,
  timeZone: string,
  formats: Pick<DocumentFormats, "language" | "dateFormat">
): string {
  const instant = parseAbsolute(createdAt, timeZone);
  const day = formatDocumentDate(toCalendarDate(instant).toString(), formats);
  const hour = String(instant.hour).padStart(2, "0");
  const minute = String(instant.minute).padStart(2, "0");
  return `${day} ${hour}:${minute}`;
}

export type PartialIdTagLayout = {
  margin: number;
  /** The width between the margins. */
  fullWidth: number;
  /** The text column left of the QR code. */
  columnWidth: number;
  /** Each half of the job row; the right half starts at `rightHalfX`. */
  halfWidth: number;
  rightHalfX: number;
  captionSize: number;
  logoWidth: number;
  logoHeight: number;
  /** "PARTIAL ID TAG", right-aligned in the header beside the logo. */
  titleX: number;
  titleWidth: number;
  titleY: number;
  titleSize: number;
  customerCaptionY: number;
  customerY: number;
  customerSize: number;
  partCaptionY: number;
  partY: number;
  partSize: number;
  descriptionY: [number, number];
  descriptionSize: number;
  jobCaptionY: number;
  jobY: number;
  jobSize: number;
  quantityCaptionY: number;
  quantityY: number;
  /** The quantity's largest font; a longer line shrinks to `quantityMinSize`. */
  quantitySize: number;
  quantityMinSize: number;
  batchY: number;
  batchSize: number;
  /** The QR code in the right column, "Scan to open job" under it. */
  codeX: number;
  codeY: number;
  codeSize: number;
  scanY: number;
  /** The black bar that carries "TAG n OF N" in white. */
  barY: number;
  barHeight: number;
  barTextY: number;
  barTextSize: number;
  remarksCaptionY: number;
  remarksY: [number, number];
  remarksSize: number;
  /** The PT number, the time stamp and the operator, on the last line. */
  footerY: number;
  footerSize: number;
};

/**
 * One tag on a 4" x 6" label, in inches from the top-left corner: the header
 * (logo and title), the customer, the part and its description, the job and
 * its quantity, then the tag's quantity beside the QR code, the container on
 * a black bar, the remarks, and the tag's number, time and operator. The PDF
 * and the ZPL read the same layout, so both print alike.
 */
export function getPartialIdTagLayout(
  width: number,
  height: number
): PartialIdTagLayout {
  const margin = 0.12;
  const columnGap = 0.12;
  const codeSize = 1.5;
  const logoWidth = 1.2;
  const fullWidth = width - 2 * margin;
  const halfWidth = (fullWidth - columnGap) / 2;
  const barY = 4.25;
  const barHeight = 0.45;
  const barTextSize = 0.3;
  const footerSize = 0.13;

  return {
    margin,
    fullWidth,
    columnWidth: fullWidth - codeSize - columnGap,
    halfWidth,
    rightHalfX: margin + halfWidth + columnGap,
    captionSize: 0.11,
    logoWidth,
    // The logo ends a gap above the customer caption.
    logoHeight: 0.36,
    titleX: margin + logoWidth + columnGap,
    titleWidth: fullWidth - logoWidth - columnGap,
    titleY: 0.12,
    titleSize: 0.24,
    customerCaptionY: 0.55,
    customerY: 0.7,
    customerSize: 0.2,
    partCaptionY: 1.0,
    partY: 1.15,
    partSize: 0.26,
    descriptionY: [1.48, 1.66],
    descriptionSize: 0.15,
    jobCaptionY: 1.95,
    jobY: 2.1,
    jobSize: 0.2,
    quantityCaptionY: 2.45,
    quantityY: 2.6,
    quantitySize: 0.5,
    // "200,000 EA" fits the column from 0.38" down.
    quantityMinSize: 0.35,
    batchY: 3.25,
    batchSize: 0.18,
    codeX: width - margin - codeSize,
    codeY: 2.45,
    codeSize,
    scanY: 4.0,
    barY,
    barHeight,
    barTextY: barY + (barHeight - barTextSize) / 2,
    barTextSize,
    remarksCaptionY: 4.85,
    remarksY: [5.0, 5.18],
    remarksSize: 0.15,
    // One line, with a line's height of space under it above the margin.
    footerY: height - margin - 2 * footerSize,
    footerSize
  };
}

export type PartialIdTagTexts = {
  title: string;
  customer: string;
  part: string;
  description: string[];
  job: string;
  jobQuantity: string;
  /** The quantity and its unit, never cut. */
  quantity: string;
  /** The font the quantity prints at, in inches. */
  quantitySize: number;
  batch: string | null;
  container: string;
  remarks: string[];
  footer: string;
};

/**
 * The largest font from `max` down to `min`, by 0.01", at which `text` fits
 * `width` uncut. Past `min` it stays `min`, and the text runs on uncut.
 */
function fittedFontSize(
  text: string,
  width: number,
  max: number,
  min: number
): number {
  // Whole hundredths, so no step carries float noise into the size.
  const steps = Math.round((max - min) * 100);
  for (let step = 0; step < steps; step++) {
    const size = (Math.round(max * 100) - step) / 100;
    if (fitKanbanLabelText(text, width, size) === text) return size;
  }
  return min;
}

/**
 * What a tag prints, for the ZPL and the PDF alike: the quantity whole, at the
 * largest font that fits its column; every other one-line field cut to its
 * width; the description and the remarks wrapped to two lines.
 */
export function partialIdTagTexts(
  item: PartialIdTagLabelItem,
  layout: PartialIdTagLayout
): PartialIdTagTexts {
  const quantity = item.unitOfMeasureCode
    ? `${item.quantity} ${item.unitOfMeasureCode}`
    : item.quantity;
  const footer = [item.partialIdTagId, item.createdAtText, item.createdByName]
    .filter(Boolean)
    .join("   ");
  return {
    title: fitKanbanLabelText(
      "PARTIAL ID TAG",
      layout.titleWidth,
      layout.titleSize
    ),
    customer: fitKanbanLabelText(
      item.customerName ?? "",
      layout.fullWidth,
      layout.customerSize
    ),
    part: fitKanbanLabelText(
      item.itemReadableId,
      layout.fullWidth,
      layout.partSize
    ),
    description: wrapKanbanLabelText(
      item.itemDescription ?? "",
      layout.fullWidth,
      layout.descriptionSize
    ),
    job: fitKanbanLabelText(
      item.jobReadableId,
      layout.halfWidth,
      layout.jobSize
    ),
    jobQuantity: fitKanbanLabelText(
      item.jobQuantity,
      layout.halfWidth,
      layout.jobSize
    ),
    quantity,
    quantitySize: fittedFontSize(
      quantity,
      layout.columnWidth,
      layout.quantitySize,
      layout.quantityMinSize
    ),
    batch: item.batchNumber
      ? fitKanbanLabelText(
          `BATCH: ${item.batchNumber}`,
          layout.columnWidth,
          layout.batchSize
        )
      : null,
    container: fitKanbanLabelText(
      partialIdTagContainerText(item),
      layout.fullWidth,
      layout.barTextSize
    ),
    remarks: wrapKanbanLabelText(
      item.remarks ?? "",
      layout.fullWidth,
      layout.remarksSize
    ),
    footer: fitKanbanLabelText(footer, layout.fullWidth, layout.footerSize)
  };
}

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

/** Generate the ZPL for one partial ID tag. */
export function generatePartialIdTagZPL(
  item: PartialIdTagLabelItem,
  labelSize: LabelSize,
  baseUrl: string,
  logo?: ResolvedLabelLogo | null
): string {
  if (!labelSize.zpl) {
    throw new Error("Invalid label size or missing ZPL configuration");
  }
  const { width, height } = labelSize.zpl;
  const dpi = labelSize.zpl.dpi || DEFAULT_LABEL_DPI;
  const dots = (inches: number) => Math.round(inches * dpi);

  const layout = getPartialIdTagLayout(width, height);
  const texts = partialIdTagTexts(item, layout);
  const { margin, captionSize } = layout;

  const text = (
    x: number,
    y: number,
    size: number,
    value: string,
    block?: { width: number; align: "L" | "C" | "R"; reverse?: boolean }
  ) =>
    `^FO${dots(x)},${dots(y)}^A0N,${dots(size)},${dots(size)}` +
    (block ? `^FB${dots(block.width)},1,0,${block.align}` : "") +
    (block?.reverse ? "^FR" : "") +
    zplFieldData(value);

  let zpl = `^XA^PW${dots(width)}^LL${dots(height)}^MNW^CI28`;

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
  zpl += text(layout.titleX, layout.titleY, layout.titleSize, texts.title, {
    width: layout.titleWidth,
    align: "R"
  });

  zpl += text(margin, layout.customerCaptionY, captionSize, "CUSTOMER");
  zpl += text(margin, layout.customerY, layout.customerSize, texts.customer);

  zpl += text(margin, layout.partCaptionY, captionSize, "PART");
  zpl += text(margin, layout.partY, layout.partSize, texts.part);
  texts.description.forEach((line, index) => {
    zpl += text(
      margin,
      layout.descriptionY[index]!,
      layout.descriptionSize,
      line
    );
  });

  zpl += text(margin, layout.jobCaptionY, captionSize, "JOB");
  zpl += text(margin, layout.jobY, layout.jobSize, texts.job);
  zpl += text(layout.rightHalfX, layout.jobCaptionY, captionSize, "JOB QTY");
  zpl += text(
    layout.rightHalfX,
    layout.jobY,
    layout.jobSize,
    texts.jobQuantity
  );

  zpl += text(margin, layout.quantityCaptionY, captionSize, "QTY");
  zpl += text(margin, layout.quantityY, texts.quantitySize, texts.quantity);
  if (texts.batch) {
    zpl += text(margin, layout.batchY, layout.batchSize, texts.batch);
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
  zpl += text(layout.codeX, layout.scanY, captionSize, "Scan to open job", {
    width: layout.codeSize,
    align: "C"
  });

  // A filled box: its border is as thick as the box is high.
  zpl +=
    `^FO${dots(margin)},${dots(layout.barY)}` +
    `^GB${dots(layout.fullWidth)},${dots(layout.barHeight)},${dots(layout.barHeight)},B^FS`;
  zpl += text(margin, layout.barTextY, layout.barTextSize, texts.container, {
    width: layout.fullWidth,
    align: "C",
    reverse: true
  });

  zpl += text(margin, layout.remarksCaptionY, captionSize, "REMARKS");
  texts.remarks.forEach((line, index) => {
    zpl += text(margin, layout.remarksY[index]!, layout.remarksSize, line);
  });

  zpl += text(margin, layout.footerY, layout.footerSize, texts.footer);

  zpl += "^XZ";
  return zpl;
}
