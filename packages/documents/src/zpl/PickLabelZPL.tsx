// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PickLabel } from "@carbon/database/pick-labels";
import {
  DEFAULT_LABEL_DPI,
  type LabelSize,
  labelSizes,
  withLabelDpi
} from "@carbon/utils/labels";
import {
  type DocumentFormats,
  formatDocumentDate,
  formatDocumentQuantity
} from "../utils/formats";
import {
  charactersThatFit,
  fitLabelFontSize,
  fitLabelText,
  isAtLeast3x2
} from "./label-fit";
import { fitQrModule, qrModuleCount } from "./ProductLabelZPL";
import { zplFieldData } from "./utils";

/** The smallest label a pick label fits on: 3" x 2" (100 x 50 mm passes). */
export const canHoldPickLabel = isAtLeast3x2;

/**
 * The page a PDF prints one pick label on: the label's own size when it is a
 * single label that holds one, else 4" x 2". The MES download and the print
 * job both choose it here.
 */
export function pickLabelPageSize(size: LabelSize | undefined): LabelSize {
  if (size && !size.rows && canHoldPickLabel(size)) return size;
  const fallback = labelSizes.find((s) => s.id === "label4x2");
  if (!fallback) throw new Error("Missing label size label4x2");
  return fallback;
}

/**
 * The size a printer draws one pick label at: its media at its dpi for ZPL,
 * else the PDF page `pickLabelPageSize` chooses.
 *
 * @throws when a ZPL printer's media cannot hold a pick label or takes no ZPL.
 */
export function pickLabelPrintSize(
  format: "zpl" | "pdf",
  mediaSizeId: string,
  dpi: number
): LabelSize {
  const media = labelSizes.find((size) => size.id === mediaSizeId);
  if (format === "pdf") return pickLabelPageSize(media);
  if (!media || !canHoldPickLabel(media)) {
    throw new Error(
      `A pick label needs a label of at least 3" x 2"; this printer's media size is ${mediaSizeId}.`
    );
  }
  if (!media.zpl) {
    throw new Error(`Media size ${media.id} does not support ZPL`);
  }
  return withLabelDpi(media, dpi);
}

/** The QR code: the operation in the MES. None when the line has no operation. */
function pickLabelCodeUrl(
  item: Pick<PickLabel, "jobOperationId">,
  mesUrl: string
): string | null {
  return item.jobOperationId
    ? `${mesUrl}/x/operation/${item.jobOperationId}`
    : null;
}

/**
 * The quantity in the halves it breaks into when one line is too long:
 * `SHORT: 18000` and `of 20000 EA` on a Short line, else `QTY: 20000` and
 * `EA`. A line with no unit has one half.
 */
function pickLabelQuantityParts(
  item: PickLabel,
  formats: DocumentFormats
): string[] {
  const unit = item.unitOfMeasureCode ?? "";
  const quantity = (value: number) => formatDocumentQuantity(value, formats);
  if (item.isShort) {
    return [
      `SHORT: ${quantity(item.quantityPicked)}`,
      `of ${quantity(item.quantityToPick)}${unit ? ` ${unit}` : ""}`
    ];
  }
  const picked = `QTY: ${quantity(item.quantityPicked)}`;
  return unit ? [picked, unit] : [picked];
}

/**
 * `QTY: 20000 EA`, or `SHORT: 18000 of 20000 EA` for a Short line, in the
 * company's number format.
 */
export function pickLabelQuantityText(
  item: PickLabel,
  formats: DocumentFormats
): string {
  return pickLabelQuantityParts(item, formats).join(" ");
}

/**
 * Where the bag goes: `To: HARDWARE INSERTION` (the work center, else the
 * lineside storage unit), then `Op 3 Hardware Insertion`. With no work center
 * the operation takes the `To:` line.
 */
export function pickLabelDestinationLines(item: PickLabel): string[] {
  const operation = [
    item.operationOrder != null ? `Op ${item.operationOrder}` : null,
    item.processName
  ]
    .filter(Boolean)
    .join(" ");
  if (item.destinationName) {
    return operation
      ? [`To: ${item.destinationName}`, operation]
      : [`To: ${item.destinationName}`];
  }
  return operation ? [`To: ${operation}`] : [];
}

/**
 * `Due Dec 1, 2026  By Jane Doe  PL000012`, the fields that are set, the date
 * in the company's format.
 */
function pickLabelFooterText(
  item: PickLabel,
  formats: DocumentFormats
): string {
  return [
    item.dueDate ? `Due ${formatDocumentDate(item.dueDate, formats)}` : null,
    item.pickedByName ? `By ${item.pickedByName}` : null,
    item.pickingListReadableId
  ]
    .filter(Boolean)
    .join("  ");
}

// The quantity's font height in inches: the largest from MAX down to MIN that
// fits the column. At MIN a quantity too long for one line breaks onto two.
const QUANTITY_MAX_SIZE = 0.24;
const QUANTITY_MIN_SIZE = 0.15;

export type PickLabelLine = {
  key: string;
  /** Top of the line, in inches from the top of the label. */
  y: number;
  size: number;
  text: string;
  bold?: boolean;
  muted?: boolean;
};

export type PickLabelLayout = {
  margin: number;
  textWidth: number;
  lines: PickLabelLine[];
  /** The QR code on the right; null when the line has no operation. */
  code: { url: string; size: number; x: number; y: number } | null;
};

/**
 * One pick label on a thermal label, in inches from the top-left corner. The
 * QR code takes the right side and the text runs down the left: the job, the
 * customer, the part, the picked item and its name, the quantity (the largest
 * line), where it goes, and a footer with the due date, the picker and the
 * picking list. Each line is cut to the column, but the quantity: it breaks
 * onto two lines rather than lose a digit. Dates and numbers print in the
 * company's `formats`. The PDF and the ZPL read the same layout, so both
 * print alike.
 */
export function getPickLabelLayout(
  item: PickLabel,
  width: number,
  height: number,
  mesUrl: string,
  formats: DocumentFormats
): PickLabelLayout {
  const margin = 0.08;
  const lineGap = 0.04;
  const columnGap = 0.1;

  const footer = pickLabelFooterText(item, formats);
  const footerSize = 0.1;
  // The footer runs the full width, under the code.
  const footerHeight = footer ? footerSize + lineGap : 0;

  const url = pickLabelCodeUrl(item, mesUrl);
  // The code is square: the height above the footer, but never more than a
  // third of the label's width, so the text keeps a usable column.
  const codeSize = url
    ? Math.min(height - 2 * margin - footerHeight, width * 0.32)
    : 0;
  const codeX = width - margin - codeSize;
  const textWidth = url ? codeX - columnGap - margin : width - 2 * margin;

  // The quantity is the largest line. When it does not fit on one line at
  // the smallest size, it breaks into its halves rather than lose a digit.
  const quantityParts = pickLabelQuantityParts(item, formats);
  const quantity = quantityParts.join(" ");
  const quantityFits =
    quantity.length <= charactersThatFit(textWidth, QUANTITY_MIN_SIZE);
  const quantityLines: Omit<PickLabelLine, "y">[] =
    quantityFits || quantityParts.length === 1
      ? [
          {
            key: "quantity",
            size: fitLabelFontSize(
              quantity,
              textWidth,
              QUANTITY_MAX_SIZE,
              QUANTITY_MIN_SIZE
            ),
            text: quantity,
            bold: true
          }
        ]
      : quantityParts.map((text, index) => ({
          key: `quantity-${index}`,
          size: QUANTITY_MIN_SIZE,
          text,
          bold: true
        }));

  const fields: Omit<PickLabelLine, "y">[] = [
    { key: "job", size: 0.17, text: item.jobReadableId, bold: true },
    item.customerName
      ? { key: "customer", size: 0.12, text: item.customerName }
      : null,
    item.partReadableId
      ? { key: "part", size: 0.12, text: `Part: ${item.partReadableId}` }
      : null,
    { key: "item", size: 0.15, text: item.itemReadableId, bold: true },
    item.itemName ? { key: "name", size: 0.12, text: item.itemName } : null,
    ...quantityLines,
    ...pickLabelDestinationLines(item).map((text, index) => ({
      key: `destination-${index}`,
      size: index === 0 ? 0.13 : 0.12,
      text,
      bold: index === 0
    }))
  ].filter((field): field is Omit<PickLabelLine, "y"> => field !== null);

  const lines: PickLabelLine[] = [];
  let y = margin;
  for (const field of fields) {
    lines.push({
      ...field,
      y,
      text: fitLabelText(field.text, textWidth, field.size)
    });
    y += field.size + lineGap;
  }

  if (footer) {
    lines.push({
      key: "footer",
      // Pinned to the bottom, below the last line when the label is short.
      y: Math.max(y, height - margin - footerSize),
      size: footerSize,
      text: fitLabelText(footer, width - 2 * margin, footerSize),
      muted: true
    });
  }

  return {
    margin,
    textWidth,
    lines,
    code: url ? { url, size: codeSize, x: codeX, y: margin } : null
  };
}

/** Generate the ZPL for one pick label, sized to a thermal label. */
export function generatePickLabelZPL(
  item: PickLabel,
  labelSize: LabelSize,
  mesUrl: string,
  formats: DocumentFormats
): string {
  if (!labelSize.zpl) {
    throw new Error("Invalid label size or missing ZPL configuration");
  }
  const { width, height } = labelSize.zpl;
  const dpi = labelSize.zpl.dpi || DEFAULT_LABEL_DPI;
  const dots = (inches: number) => Math.round(inches * dpi);

  const layout = getPickLabelLayout(item, width, height, mesUrl, formats);

  let zpl = `^XA^PW${dots(width)}^LL${dots(height)}^MNW^CI28`;

  for (const line of layout.lines) {
    zpl +=
      `^FO${dots(layout.margin)},${dots(line.y)}` +
      `^A0N,${dots(line.size)},${dots(line.size)}` +
      zplFieldData(line.text);
  }

  if (layout.code) {
    const slot = dots(layout.code.size);
    const modules = qrModuleCount(
      new TextEncoder().encode(layout.code.url).length
    );
    const magnification = fitQrModule(layout.code.url, 10, slot, slot);
    // Right-align the code in its slot: ZPL sizes it by whole modules.
    const offset = slot - magnification * modules;
    zpl +=
      `^FO${dots(layout.code.x) + offset},${dots(layout.code.y)}` +
      `^BQN,2,${magnification}^FDMA,${layout.code.url}^FS`;
  }

  zpl += "^XZ";
  return zpl;
}
