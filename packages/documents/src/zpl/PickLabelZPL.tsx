// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DEFAULT_LABEL_DPI, type LabelSize } from "@carbon/utils/labels";
import { fitQrModule, qrModuleCount } from "./ProductLabelZPL";
import { zplFieldData } from "./utils";

/**
 * One picked picking list line: what was picked, for which job, and where it
 * goes. Read by `getPickLabel` (`@carbon/database/pick-labels`).
 */
export type PickLabelItem = {
  pickingListLineId: string;
  pickingListReadableId?: string | null;
  jobReadableId: string;
  customerName?: string | null;
  /** The job's part, with its revision. */
  partReadableId?: string | null;
  itemReadableId: string;
  itemName: string;
  quantityPicked: number;
  quantityToPick: number;
  /** The line is Short: it prints `SHORT: picked of to pick`. */
  isShort: boolean;
  unitOfMeasureCode?: string | null;
  jobOperationId?: string | null;
  operationOrder?: number | null;
  processName?: string | null;
  /** The operation's work center, else the lineside storage unit. */
  destinationName?: string | null;
  /** The job's due date as stored (YYYY-MM-DD). */
  dueDate?: string | null;
  pickedByName?: string | null;
};

/** The smallest label a pick label fits on: 3" x 2" (100 x 50 mm passes). */
export function canHoldPickLabel(size: Pick<LabelSize, "width" | "height">) {
  return size.width >= 2.9 && size.height >= 1.9;
}

/** The QR code: the operation in the MES. None when the line has no operation. */
export function pickLabelCodeUrl(
  item: Pick<PickLabelItem, "jobOperationId">,
  mesUrl: string
): string | null {
  return item.jobOperationId
    ? `${mesUrl}/x/operation/${item.jobOperationId}`
    : null;
}

function formatQuantity(value: number) {
  // Picked quantities are stored with up to 10 decimal places; print what a
  // person counted, not floating-point noise.
  return String(Number(value.toFixed(4)));
}

/** `QTY: 20000 EA`, or `SHORT: 18000 of 20000 EA` for a Short line. */
export function pickLabelQuantityText(item: PickLabelItem): string {
  const unit = item.unitOfMeasureCode ? ` ${item.unitOfMeasureCode}` : "";
  return item.isShort
    ? `SHORT: ${formatQuantity(item.quantityPicked)} of ${formatQuantity(
        item.quantityToPick
      )}${unit}`
    : `QTY: ${formatQuantity(item.quantityPicked)}${unit}`;
}

/**
 * Where the bag goes: `To: HARDWARE INSERTION` (the work center, else the
 * lineside storage unit), then `Op 3 Hardware Insertion`. With no work center
 * the operation takes the `To:` line.
 */
export function pickLabelDestinationLines(item: PickLabelItem): string[] {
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

/** `Due 2026-12-01  By Jane Doe  PL000012`, the fields that are set. */
export function pickLabelFooterText(item: PickLabelItem): string {
  return [
    item.dueDate ? `Due ${item.dueDate}` : null,
    item.pickedByName ? `By ${item.pickedByName}` : null,
    item.pickingListReadableId
  ]
    .filter(Boolean)
    .join("  ");
}

/** Average glyph width as a share of the font height (Helvetica and ZPL font 0). */
const GLYPH_WIDTH = 0.55;

function charactersThatFit(width: number, fontSize: number) {
  return Math.max(1, Math.floor(width / (fontSize * GLYPH_WIDTH)));
}

/** Cut `text` to what fits in `width` at a font `fontSize` high (both in inches). */
export function fitPickLabelText(
  text: string,
  width: number,
  fontSize: number
): string {
  const max = charactersThatFit(width, fontSize);
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

/** The largest font from `max` down to `min` that fits `text` on one line. */
function fitFontSize(text: string, width: number, max: number, min: number) {
  let size = max;
  while (size > min && charactersThatFit(width, size) < text.length) {
    size = Math.round((size - 0.01) * 100) / 100;
  }
  return size;
}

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
 * picking list. Each line is cut to the column. The PDF and the ZPL read the
 * same layout, so both print alike.
 */
export function getPickLabelLayout(
  item: PickLabelItem,
  width: number,
  height: number,
  mesUrl: string
): PickLabelLayout {
  const margin = 0.08;
  const lineGap = 0.04;
  const columnGap = 0.1;

  const footer = pickLabelFooterText(item);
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

  const quantity = pickLabelQuantityText(item);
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
    {
      key: "quantity",
      size: fitFontSize(quantity, textWidth, 0.24, 0.15),
      text: quantity,
      bold: true
    },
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
      text: fitPickLabelText(field.text, textWidth, field.size)
    });
    y += field.size + lineGap;
  }

  if (footer) {
    lines.push({
      key: "footer",
      // Pinned to the bottom, below the last line when the label is short.
      y: Math.max(y, height - margin - footerSize),
      size: footerSize,
      text: fitPickLabelText(footer, width - 2 * margin, footerSize),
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
  item: PickLabelItem,
  labelSize: LabelSize,
  mesUrl: string
): string {
  if (!labelSize.zpl) {
    throw new Error("Invalid label size or missing ZPL configuration");
  }
  const { width, height } = labelSize.zpl;
  const dpi = labelSize.zpl.dpi || DEFAULT_LABEL_DPI;
  const dots = (inches: number) => Math.round(inches * dpi);

  const layout = getPickLabelLayout(item, width, height, mesUrl);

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
