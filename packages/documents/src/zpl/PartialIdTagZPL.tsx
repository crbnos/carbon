// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DEFAULT_LABEL_DPI } from "@carbon/utils/labels";
import { parseAbsolute, toCalendarDate } from "@internationalized/date";
import { fitLabelText } from "../labels/label-fit";
import type { ResolvedLabelLogo } from "../labels/labelLogo";
import { type DocumentFormats, formatDocumentDate } from "../utils/formats";
import { wrapKanbanLabelText } from "./KanbanLabelZPL";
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
function partialIdTagContainerText(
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

const WIDTH = 4;
const HEIGHT = 6;
const MARGIN = 0.12;
const COLUMN_GAP = 0.12;
const CODE_SIZE = 1.5;
const LOGO_WIDTH = 1.2;
const FULL_WIDTH = WIDTH - 2 * MARGIN;
const HALF_WIDTH = (FULL_WIDTH - COLUMN_GAP) / 2;
const BAR_Y = 4.25;
const BAR_HEIGHT = 0.45;
const BAR_TEXT_SIZE = 0.3;
const FOOTER_SIZE = 0.13;

/**
 * One tag on a 4" x 6" label, in inches from the top-left corner: the header
 * (logo and title), the customer, the part and its description, the job and
 * its quantity, then the tag's quantity beside the QR code, the container on
 * a black bar, the remarks, and the tag's number, time and operator. The PDF
 * and the ZPL read this one layout, so both print alike; only the ZPL's dots
 * per inch vary.
 */
export const PARTIAL_ID_TAG_LAYOUT = {
  width: WIDTH,
  height: HEIGHT,
  margin: MARGIN,
  /** The width between the margins. */
  fullWidth: FULL_WIDTH,
  /** The text column left of the QR code. */
  columnWidth: FULL_WIDTH - CODE_SIZE - COLUMN_GAP,
  /** Each half of the job row; the right half starts at `rightHalfX`. */
  halfWidth: HALF_WIDTH,
  rightHalfX: MARGIN + HALF_WIDTH + COLUMN_GAP,
  captionSize: 0.11,
  logoWidth: LOGO_WIDTH,
  /** The logo ends a gap above the customer caption. */
  logoHeight: 0.36,
  /** The title, right-aligned in the header beside the logo. */
  titleX: MARGIN + LOGO_WIDTH + COLUMN_GAP,
  titleWidth: FULL_WIDTH - LOGO_WIDTH - COLUMN_GAP,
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
  /** The quantity's largest font; a longer line shrinks until it fits. */
  quantitySize: 0.5,
  batchY: 3.25,
  batchSize: 0.18,
  /** The QR code in the right column, its caption under it. */
  codeX: WIDTH - MARGIN - CODE_SIZE,
  codeY: 2.45,
  codeSize: CODE_SIZE,
  scanY: 4.0,
  /** The black bar that carries the container in white. */
  barY: BAR_Y,
  barHeight: BAR_HEIGHT,
  barTextY: BAR_Y + (BAR_HEIGHT - BAR_TEXT_SIZE) / 2,
  barTextSize: BAR_TEXT_SIZE,
  remarksCaptionY: 4.85,
  remarksY: [5.0, 5.18],
  remarksSize: 0.15,
  /** One line, with a line's height of space under it above the margin. */
  footerY: HEIGHT - MARGIN - 2 * FOOTER_SIZE,
  footerSize: FOOTER_SIZE
} as const;

/** The fixed words a tag prints, the same in the ZPL and the PDF. */
const PARTIAL_ID_TAG_CAPTIONS = {
  title: "PARTIAL ID TAG",
  customer: "CUSTOMER",
  part: "PART",
  job: "JOB",
  jobQuantity: "JOB QTY",
  quantity: "QTY",
  batch: "BATCH:",
  scan: "Scan to open job",
  remarks: "REMARKS"
} as const;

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

// Helvetica-Bold's advance widths, in thousandths of the font's height (its
// AFM): the PDF's bold font, as wide as its regular Helvetica or wider, and
// wider than the ZPL's ^A0, so a text that fits the PDF fits both. An average
// glyph would let "200000 MM" past its column, and the PDF would cut its unit.
const HELVETICA_BOLD_WIDTHS: Record<string, number> = {
  " ": 278,
  ".": 278,
  ",": 278,
  "-": 333,
  "/": 278,
  ...Object.fromEntries([..."0123456789"].map((digit) => [digit, 556])),
  A: 722,
  B: 722,
  C: 722,
  D: 722,
  E: 667,
  F: 611,
  G: 778,
  H: 722,
  I: 278,
  J: 556,
  K: 722,
  L: 611,
  M: 833,
  N: 722,
  O: 778,
  P: 667,
  Q: 778,
  R: 722,
  S: 667,
  T: 611,
  U: 722,
  V: 667,
  W: 944,
  X: 667,
  Y: 667,
  Z: 611,
  a: 556,
  b: 611,
  c: 556,
  d: 611,
  e: 556,
  f: 333,
  g: 611,
  h: 611,
  i: 278,
  j: 278,
  k: 556,
  l: 278,
  m: 889,
  n: 611,
  o: 611,
  p: 611,
  q: 611,
  r: 389,
  s: 556,
  t: 333,
  u: 611,
  v: 556,
  w: 778,
  x: 556,
  y: 556,
  z: 500
};
// A glyph not in the table counts as wide as a capital.
const HELVETICA_BOLD_OTHER = 722;

/** `text`'s width in Helvetica-Bold, in multiples of the font's height. */
function helveticaBoldWidth(text: string): number {
  let thousandths = 0;
  for (const char of text) {
    thousandths += HELVETICA_BOLD_WIDTHS[char] ?? HELVETICA_BOLD_OTHER;
  }
  return thousandths / 1000;
}

/**
 * The largest font up to `max`, by 0.01", at which `text` and `reserveEm`
 * ems more fit `width` uncut, measured in Helvetica-Bold, which is at least
 * as wide as Helvetica. It has no floor: a quantity is never cut, and past its
 * column it would print over the QR code. The PDF fits each one-line text
 * with it, so it prints whole what the ZPL prints whole.
 */
export function fitHelveticaBoldFontSize(
  text: string,
  width: number,
  max: number,
  reserveEm = 0
): number {
  const em = helveticaBoldWidth(text) + reserveEm;
  // Whole hundredths, so no step carries float noise into the size.
  for (let hundredths = Math.round(max * 100); hundredths > 1; hundredths--) {
    if ((em * hundredths) / 100 <= width) return hundredths / 100;
  }
  return 0.01;
}

/**
 * What a tag prints, for the ZPL and the PDF alike: the quantity whole, at the
 * largest font that fits its column; every other one-line field cut to its
 * width; the description and the remarks wrapped to two lines.
 */
export function partialIdTagTexts(
  item: PartialIdTagLabelItem
): PartialIdTagTexts {
  const layout = PARTIAL_ID_TAG_LAYOUT;
  const quantity = item.unitOfMeasureCode
    ? `${item.quantity} ${item.unitOfMeasureCode}`
    : item.quantity;
  const footer = [item.partialIdTagId, item.createdAtText, item.createdByName]
    .filter(Boolean)
    .join("   ");
  return {
    title: fitLabelText(
      PARTIAL_ID_TAG_CAPTIONS.title,
      layout.titleWidth,
      layout.titleSize
    ),
    customer: fitLabelText(
      item.customerName ?? "",
      layout.fullWidth,
      layout.customerSize
    ),
    part: fitLabelText(item.itemReadableId, layout.fullWidth, layout.partSize),
    description: wrapKanbanLabelText(
      item.itemDescription ?? "",
      layout.fullWidth,
      layout.descriptionSize
    ),
    job: fitLabelText(item.jobReadableId, layout.halfWidth, layout.jobSize),
    jobQuantity: fitLabelText(
      item.jobQuantity,
      layout.halfWidth,
      layout.jobSize
    ),
    quantity,
    quantitySize: fitHelveticaBoldFontSize(
      quantity,
      layout.columnWidth,
      layout.quantitySize
    ),
    batch: item.batchNumber
      ? fitLabelText(
          `${PARTIAL_ID_TAG_CAPTIONS.batch} ${item.batchNumber}`,
          layout.columnWidth,
          layout.batchSize
        )
      : null,
    container: fitLabelText(
      partialIdTagContainerText(item),
      layout.fullWidth,
      layout.barTextSize
    ),
    remarks: wrapKanbanLabelText(
      item.remarks ?? "",
      layout.fullWidth,
      layout.remarksSize
    ),
    footer: fitLabelText(footer, layout.fullWidth, layout.footerSize)
  };
}

/** One line of a tag's text, placed in inches; the ZPL and the PDF draw the same list. */
export type PartialIdTagLine = {
  key: string;
  x: number;
  y: number;
  size: number;
  text: string;
  /** The PDF prints it bold; the ZPL's one font has no bold. */
  bold?: boolean;
  /** A one-line box this wide, the text aligned in it. */
  box?: { width: number; align: "left" | "center" | "right" };
  /** White, over the black bar. */
  inverse?: boolean;
};

/**
 * Every line of text a tag prints, captions included, where it prints. The
 * logo, the QR code and the bar are drawn by each format; draw them first,
 * so the container prints white over the bar.
 */
export function partialIdTagLines(
  item: PartialIdTagLabelItem
): PartialIdTagLine[] {
  const layout = PARTIAL_ID_TAG_LAYOUT;
  const captions = PARTIAL_ID_TAG_CAPTIONS;
  const texts = partialIdTagTexts(item);
  const { margin, captionSize } = layout;
  const caption = (key: string, x: number, y: number, text: string) => ({
    key,
    x,
    y,
    size: captionSize,
    text
  });

  return [
    {
      key: "title",
      x: layout.titleX,
      y: layout.titleY,
      size: layout.titleSize,
      text: texts.title,
      bold: true,
      box: { width: layout.titleWidth, align: "right" }
    },
    caption(
      "customerCaption",
      margin,
      layout.customerCaptionY,
      captions.customer
    ),
    {
      key: "customer",
      x: margin,
      y: layout.customerY,
      size: layout.customerSize,
      text: texts.customer
    },
    caption("partCaption", margin, layout.partCaptionY, captions.part),
    {
      key: "part",
      x: margin,
      y: layout.partY,
      size: layout.partSize,
      text: texts.part,
      bold: true
    },
    ...texts.description.map((line, index) => ({
      key: `description-${index}`,
      x: margin,
      y: layout.descriptionY[index]!,
      size: layout.descriptionSize,
      text: line
    })),
    caption("jobCaption", margin, layout.jobCaptionY, captions.job),
    {
      key: "job",
      x: margin,
      y: layout.jobY,
      size: layout.jobSize,
      text: texts.job,
      bold: true
    },
    caption(
      "jobQuantityCaption",
      layout.rightHalfX,
      layout.jobCaptionY,
      captions.jobQuantity
    ),
    {
      key: "jobQuantity",
      x: layout.rightHalfX,
      y: layout.jobY,
      size: layout.jobSize,
      text: texts.jobQuantity,
      bold: true
    },
    caption(
      "quantityCaption",
      margin,
      layout.quantityCaptionY,
      captions.quantity
    ),
    {
      key: "quantity",
      x: margin,
      y: layout.quantityY,
      size: texts.quantitySize,
      text: texts.quantity,
      bold: true
    },
    ...(texts.batch
      ? [
          {
            key: "batch",
            x: margin,
            y: layout.batchY,
            size: layout.batchSize,
            text: texts.batch,
            bold: true
          }
        ]
      : []),
    {
      ...caption("scan", layout.codeX, layout.scanY, captions.scan),
      box: { width: layout.codeSize, align: "center" }
    },
    {
      key: "container",
      x: margin,
      y: layout.barTextY,
      size: layout.barTextSize,
      text: texts.container,
      bold: true,
      box: { width: layout.fullWidth, align: "center" },
      inverse: true
    },
    caption("remarksCaption", margin, layout.remarksCaptionY, captions.remarks),
    ...texts.remarks.map((line, index) => ({
      key: `remarks-${index}`,
      x: margin,
      y: layout.remarksY[index]!,
      size: layout.remarksSize,
      text: line
    })),
    {
      key: "footer",
      x: margin,
      y: layout.footerY,
      size: layout.footerSize,
      text: texts.footer
    }
  ];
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
