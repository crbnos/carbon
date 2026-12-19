// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PickLabel } from "@carbon/database/pick-labels";
import {
  DEFAULT_LABEL_DPI,
  type LabelSize,
  labelSizes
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
 * The page a PDF prints one pick label on: the label's own size when it holds
 * one, else 4" x 2". The MES download and the print job both choose it here.
 *
 * @throws when `labelSizes` has no 4" x 2" size.
 */
export function pickLabelPageSize(size: LabelSize | undefined): LabelSize {
  if (size && canHoldPickLabel(size)) return size;
  const fallback = labelSizes.find((s) => s.id === "label4x2");
  if (!fallback) throw new Error("Missing label size label4x2");
  return fallback;
}

/** The QR code: the operation in the MES. None when the line has no operation. */
function pickLabelCodeUrl(
  label: Pick<PickLabel, "jobOperationId">,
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
function pickLabelQuantityParts(
  label: PickLabel,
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
 * lineside storage unit), then `Op 3 Hardware Insertion`. With no work center
 * the operation takes the `To:` line.
 */
function pickLabelDestinationLines(label: PickLabel): string[] {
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
function pickLabelFooterText(
  label: PickLabel,
  formats: DocumentFormats
): string {
  return [
    label.dueDate ? `Due ${formatDocumentDate(label.dueDate, formats)}` : null,
    label.pickedByName ? `By ${label.pickedByName}` : null,
    label.pickingListReadableId
  ]
    .filter(Boolean)
    .join("  ");
}

// The quantity's font height in inches: the largest from MAX down to MIN that
// fits the column. At MIN a quantity too long for one line breaks onto two.
const QUANTITY_MAX_SIZE = 0.24;
const QUANTITY_MIN_SIZE = 0.15;

type PickLabelLine = {
  key: string;
  /** Top of the line, in inches from the top of the label. */
  y: number;
  size: number;
  /** The column the line is fitted to, in inches. */
  width: number;
  text: string;
  bold?: boolean;
  muted?: boolean;
};

type PickLabelLayout = {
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
 * picking list. Each line is cut to the column; the quantity first breaks
 * onto two lines, so only a half longer than the column is cut. Dates and
 * numbers print in the company's `formats`. The PDF and the ZPL read the same
 * layout, so both print alike.
 */
export function getPickLabelLayout(
  label: PickLabel,
  width: number,
  height: number,
  mesUrl: string,
  formats: DocumentFormats
): PickLabelLayout {
  const margin = 0.08;
  const lineGap = 0.04;
  const columnGap = 0.1;

  const footer = pickLabelFooterText(label, formats);
  const footerSize = 0.1;
  // The footer runs the full width, under the code.
  const footerHeight = footer ? footerSize + lineGap : 0;

  const url = pickLabelCodeUrl(label, mesUrl);
  // The code is square: the height above the footer, but never more than a
  // third of the label's width, so the text keeps a usable column.
  const codeSize = url
    ? Math.min(height - 2 * margin - footerHeight, width * 0.32)
    : 0;
  const codeX = width - margin - codeSize;
  const textWidth = url ? codeX - columnGap - margin : width - 2 * margin;

  // The quantity is the largest line. When it does not fit on one line at
  // the smallest size, it breaks into its halves before anything is cut.
  const quantityParts = pickLabelQuantityParts(label, formats);
  const quantity = quantityParts.join(" ");
  const quantityFits =
    quantity.length <= charactersThatFit(textWidth, QUANTITY_MIN_SIZE);
  const quantityLines: Omit<PickLabelLine, "y" | "width">[] =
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

  const fields: Omit<PickLabelLine, "y" | "width">[] = [
    { key: "job", size: 0.17, text: label.jobReadableId, bold: true },
    label.customerName
      ? { key: "customer", size: 0.12, text: label.customerName }
      : null,
    label.partReadableId
      ? { key: "part", size: 0.12, text: `Part: ${label.partReadableId}` }
      : null,
    { key: "item", size: 0.15, text: label.itemReadableId, bold: true },
    label.itemName ? { key: "name", size: 0.12, text: label.itemName } : null,
    ...quantityLines,
    ...pickLabelDestinationLines(label).map((text, index) => ({
      key: `destination-${index}`,
      size: index === 0 ? 0.13 : 0.12,
      text,
      bold: index === 0
    }))
  ].filter(
    (field): field is Omit<PickLabelLine, "y" | "width"> => field !== null
  );

  const lines: PickLabelLine[] = [];
  let y = margin;
  for (const field of fields) {
    lines.push({
      ...field,
      y,
      width: textWidth,
      text: fitLabelText(field.text, textWidth, field.size)
    });
    y += field.size + lineGap;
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

/**
 * Generate the ZPL for one pick label, sized to a thermal label.
 *
 * @throws when `labelSize` has no ZPL configuration.
 */
export function generatePickLabelZPL(
  label: PickLabel,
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

  const layout = getPickLabelLayout(label, width, height, mesUrl, formats);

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
