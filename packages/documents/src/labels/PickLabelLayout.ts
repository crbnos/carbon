// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The pick label's layout, in inches, read by both its formats: the ZPL
// (`generatePickLabelZPL`) and the PDF (`PickLabelPDF`). One layout keeps the
// two printing alike.

import type { PickLabelData } from "@carbon/database/pick-labels";
import { type LabelSize, labelSizes } from "@carbon/utils/labels";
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

/**
 * What every pick label of a company prints with: the MES its QR code opens,
 * and the company's date and number formats.
 */
export type PickLabelSettings = {
  mesUrl: string;
  formats: DocumentFormats;
};

/** The label size a pick label prints at when none is asked for, and the PDF page of one too small. */
export const DEFAULT_PICK_LABEL_SIZE_ID = "label4x2";

/** Whether a label is large enough for a pick label: 3" x 2" (100 x 50 mm passes). */
export function canHoldPickLabel(
  size: Pick<LabelSize, "width" | "height">
): boolean {
  return isAtLeast3x2(size);
}

/**
 * The page a PDF prints one pick label on: the label's own size when it holds
 * one, else 4" x 2". The MES download and the print job both choose it here.
 *
 * @throws when `labelSizes` has no 4" x 2" size.
 */
export function pickLabelPdfPageSize(size: LabelSize | undefined): LabelSize {
  if (size && canHoldPickLabel(size)) return size;
  const fallback = labelSizes.find((s) => s.id === DEFAULT_PICK_LABEL_SIZE_ID);
  if (!fallback) {
    throw new Error(`Missing label size ${DEFAULT_PICK_LABEL_SIZE_ID}`);
  }
  return fallback;
}

/** One line of text on the label, placed. */
export type PickLabelTextLine = {
  key: string;
  /** Top of the line, in inches from the top of the label. */
  y: number;
  /** The font's height, in inches. */
  size: number;
  /** The column the line is fitted to, in inches. */
  width: number;
  text: string;
  bold?: boolean;
  muted?: boolean;
};

/** A line of text before the layout gives it its place and its column. */
type UnplacedTextLine = Omit<PickLabelTextLine, "y" | "width">;

export type PickLabelLayout = {
  margin: number;
  textWidth: number;
  lines: PickLabelTextLine[];
  /** The QR code on the right; null when the line has no operation. */
  code: { url: string; size: number; x: number; y: number } | null;
};

/** The QR code: the operation in the MES. None when the line has no operation. */
function operationUrl(
  label: Pick<PickLabelData, "jobOperationId">,
  mesUrl: string
): string | null {
  return label.jobOperationId
    ? `${mesUrl}/x/operation/${label.jobOperationId}`
    : null;
}

/**
 * The quantity in the halves it breaks into when one line is too long:
 * `SHORT: 18000` and `of 20000 EA` on a Short line, else `QTY: 20000` and
 * `EA`. A line with no unit has one half.
 */
function quantityHalves(
  label: PickLabelData,
  formats: DocumentFormats
): string[] {
  const unit = label.unitOfMeasureCode ?? "";
  const quantity = (value: number) => formatDocumentQuantity(value, formats);
  if (label.isShort) {
    return [
      `SHORT: ${quantity(label.quantityPicked)}`,
      `of ${quantity(label.quantityToPick)}${unit ? ` ${unit}` : ""}`
    ];
  }
  const picked = `QTY: ${quantity(label.quantityPicked)}`;
  return unit ? [picked, unit] : [picked];
}

/**
 * Where the bag goes: `To: HARDWARE INSERTION` (the work center, else the
 * lineside storage unit), then `Op 3 Hardware Insertion`. With neither a work
 * center nor a lineside storage unit, the operation takes the `To:` line.
 */
function destinationTexts(label: PickLabelData): string[] {
  const operation = [
    label.operationOrder != null ? `Op ${label.operationOrder}` : null,
    label.processName
  ]
    .filter(Boolean)
    .join(" ");
  if (label.destinationName) {
    return operation
      ? [`To: ${label.destinationName}`, operation]
      : [`To: ${label.destinationName}`];
  }
  return operation ? [`To: ${operation}`] : [];
}

/**
 * `Due Dec 1, 2026  By Jane Doe  PL000012`, the fields that are set, the date
 * in the company's format.
 */
function footerText(label: PickLabelData, formats: DocumentFormats): string {
  return [
    label.dueDate ? `Due ${formatDocumentDate(label.dueDate, formats)}` : null,
    label.pickerName ? `By ${label.pickerName}` : null,
    label.pickingListReadableId
  ]
    .filter(Boolean)
    .join("  ");
}

// The quantity's font height in inches: the largest from MAX down to MIN that
// fits the column. At MIN a quantity too long for one line breaks onto two.
const QUANTITY_MAX_SIZE = 0.24;
const QUANTITY_MIN_SIZE = 0.15;

/** The quantity as one bold line, or as its two halves when one line is too long. */
function quantityLines(
  label: PickLabelData,
  formats: DocumentFormats,
  textWidth: number
): UnplacedTextLine[] {
  const halves = quantityHalves(label, formats);
  const quantity = halves.join(" ");
  const fitsOneLine =
    quantity.length <= charactersThatFit(textWidth, QUANTITY_MIN_SIZE);
  if (fitsOneLine || halves.length === 1) {
    return [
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
    ];
  }
  return halves.map((text, index) => ({
    key: `quantity-${index}`,
    size: QUANTITY_MIN_SIZE,
    text,
    bold: true
  }));
}

/**
 * One pick label on a thermal label of `size` (inches), from the top-left
 * corner. The QR code takes the right side and the text runs down the left:
 * the job, the customer, the part, the picked item and its name, the quantity
 * (the largest line), where it goes, and a footer with the due date, the
 * picker and the picking list. Each line is cut to the column; the quantity
 * first breaks onto two lines, so only a half longer than the column is cut.
 */
export function getPickLabelLayout(
  label: PickLabelData,
  size: Pick<LabelSize, "width" | "height">,
  settings: PickLabelSettings
): PickLabelLayout {
  const { width, height } = size;
  const margin = 0.08;
  const lineGap = 0.04;
  const columnGap = 0.1;

  const footer = footerText(label, settings.formats);
  const footerSize = 0.1;
  // The footer runs the full width, under the code.
  const footerHeight = footer ? footerSize + lineGap : 0;

  const url = operationUrl(label, settings.mesUrl);
  // The code is square: the height above the footer, but never more than a
  // third of the label's width, so the text keeps a usable column.
  const codeSize = url
    ? Math.min(height - 2 * margin - footerHeight, width * 0.32)
    : 0;
  const codeX = width - margin - codeSize;
  const textWidth = url ? codeX - columnGap - margin : width - 2 * margin;

  const unplaced: UnplacedTextLine[] = [
    { key: "job", size: 0.17, text: label.jobReadableId, bold: true },
    label.customerName
      ? { key: "customer", size: 0.12, text: label.customerName }
      : null,
    label.partReadableId
      ? { key: "part", size: 0.12, text: `Part: ${label.partReadableId}` }
      : null,
    { key: "item", size: 0.15, text: label.itemReadableId, bold: true },
    label.itemName ? { key: "name", size: 0.12, text: label.itemName } : null,
    ...quantityLines(label, settings.formats, textWidth),
    ...destinationTexts(label).map((text, index) => ({
      key: `destination-${index}`,
      size: index === 0 ? 0.13 : 0.12,
      text,
      bold: index === 0
    }))
  ].filter((line): line is UnplacedTextLine => line !== null);

  const lines: PickLabelTextLine[] = [];
  let y = margin;
  for (const line of unplaced) {
    lines.push({
      ...line,
      y,
      width: textWidth,
      text: fitLabelText(line.text, textWidth, line.size)
    });
    y += line.size + lineGap;
  }

  if (footer) {
    const footerWidth = width - 2 * margin;
    lines.push({
      key: "footer",
      // Pinned to the bottom, below the last line when the label is short.
      y: Math.max(y, height - margin - footerSize),
      size: footerSize,
      width: footerWidth,
      text: fitLabelText(footer, footerWidth, footerSize),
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
