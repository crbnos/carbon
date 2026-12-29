// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  DEFAULT_LABEL_DPI,
  type LabelSize,
  type ProductLabelItem
} from "@carbon/utils/labels";
import {
  buildLabelVars,
  type LabelCompany
} from "../pdf/blocks/trackingLabel/vars";
import type { DocumentTemplate } from "../template";
import { interpolateString, resolveTemplate } from "../template";
import { getZplLabelGeometry, zplFieldData, zplLabelHeader } from "./utils";

/**
 * Map a barcode symbology to its ZPL command for a given dot height.
 * `qrModule` is the QR module size in dots (the ^BQ magnification); the caller
 * fits it to the space the QR has (`fitQrModule`).
 */
function zplBarcode(
  symbology: string,
  value: string,
  heightDots: number,
  qrModule: number,
  barWidth: number
): string {
  switch (symbology) {
    case "code128":
      return `^BY${barWidth}^BCN,${heightDots},N,N,N${zplFieldData(value)}`;
    case "datamatrix":
      return `^BXN,${Math.max(3, Math.floor(heightDots / 20))},200${zplFieldData(value)}`;
    case "qrcode":
      // `MA,` field-data prefix = error-correction level M + Automatic input
      // mode.
      return `^BQN,2,${qrModule}${zplFieldData(value, "MA,")}`;
    default: // pdf417
      return `^BY${barWidth}^B7N,${Math.max(2, Math.floor(heightDots / 20))},5,0,0,N${zplFieldData(value)}`;
  }
}

/** Level-M byte-mode capacities of QR versions 1-40. */
const QR_BYTE_CAPACITY_M = [
  14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450,
  504, 560, 624, 666, 711, 779, 857, 911, 997, 1059, 1125, 1190, 1264, 1370,
  1452, 1538, 1628, 1722, 1809, 1911, 1989, 2099, 2213, 2331
];

/**
 * Module count per side of the smallest level-M QR code that holds
 * `byteLength` bytes. Values past version 40 (no QR holds them) are sized as
 * version 40.
 */
export function qrModuleCount(byteLength: number): number {
  const index = QR_BYTE_CAPACITY_M.findIndex((cap) => byteLength <= cap);
  const version = index === -1 ? QR_BYTE_CAPACITY_M.length : index + 1;
  return 17 + 4 * version;
}

/**
 * The QR module size (the ^BQ magnification, 1-10) for `value` in a box of
 * `maxWidth` x `maxHeight` dots: `preferred`, made smaller until the whole
 * code fits, so the printer never crops it. A box too small even for module 1
 * gets module 1, the smallest the printer prints.
 */
export function fitQrModule(
  value: string,
  preferred: number,
  maxWidth: number,
  maxHeight: number
): number {
  const modules = qrModuleCount(new TextEncoder().encode(value).length);
  const fits = Math.floor(Math.min(maxWidth, maxHeight) / modules);
  return Math.max(1, Math.min(preferred, fits, 10));
}

/**
 * Generate ZPL for a tracked-entity label. Honors the `trackingLabel` template:
 * only visible fields are emitted, and the text fields stack in block order
 * (QR stays top-right, the entity id stays at the bottom — same partitioning as
 * the PDF). Extension/custom blocks are skipped (no ZPL equivalent).
 *
 * Sizing is driven by `getZplLabelGeometry` so margins, fonts and the QR scale
 * continuously with the stock and the printer's dpi (2"x1" at 203dpi baseline), and the header carries
 * `^MNW` (continuous media) + `^CI28` (UTF-8).
 */
export function generateProductLabelZPL(
  item: ProductLabelItem,
  labelSize: LabelSize,
  template?: DocumentTemplate | null,
  logo?: { gfa?: string | null; widthDots?: number } | null,
  /** Fills the `company.*` variables, as the PDF label's company does. */
  company?: LabelCompany | null
): string {
  const geometry = getZplLabelGeometry(labelSize);
  const { dpi, widthDots, heightDots, hScale, scale, margin } = geometry;

  const titleFont = Math.round(25 * scale);
  const descFont = Math.round(18 * scale);
  const smallFont = Math.round(12 * scale);
  const headingGap = titleFont + Math.round(10 * hScale);
  const descGap = Math.round(25 * scale);

  // Top-right code slot, scaled to the stock. All dot values are rounded —
  // ZPL coordinates and sizes must be integers.
  // Caps and bar widths are in 203dpi dots, scaled to the printer's dpi.
  const dpiScale = dpi / DEFAULT_LABEL_DPI;
  const qrModuleSize = Math.max(
    2,
    Math.min(10, Math.round(8 * dpiScale), Math.round(4 * scale))
  );
  const barWidth = Math.max(2, Math.round(2 * dpiScale));
  const qrSlotSize = Math.round(Math.min(heightDots * 0.7, widthDots * 0.3));
  const qrStartX = widthDots - qrSlotSize - margin;
  // Reserve for the bottom entity-id line so flowed barcodes clear it.
  const bottomReserve = smallFont + Math.round(18 * hScale);

  const resolved = resolveTemplate("trackingLabel", template ?? null);
  const visibleBlocks = resolved.blocks.filter((block) => block.visible);
  const vars = buildLabelVars(item, company);

  let zpl = zplLabelHeader(geometry);

  // Text fields stack from the top, following block order.
  let yPosition = Math.round(30 * hScale);
  const textLine = (size: number, text: string) => {
    zpl += `^FO${margin},${yPosition}^A0N,${size},${size}${zplFieldData(text)}`;
  };

  for (const block of visibleBlocks) {
    switch (block.type) {
      case "labelHeading":
        if (item.itemId) {
          textLine(titleFont, item.itemId);
          yPosition += headingGap;
        }
        break;
      case "labelRevision":
        if (item.revision) {
          textLine(descFont, `${block.label || "Rev"}: ${item.revision}`);
          yPosition += descGap;
        }
        break;
      case "labelQuantity":
        if (["Serial", "Batch"].includes(item.trackingType)) {
          textLine(descFont, `${block.label || "Qty"}: ${item.quantity}`);
          yPosition += descGap;
        }
        break;
      case "labelTracking":
        if (item.number && ["Serial", "Batch"].includes(item.trackingType)) {
          const defaultName = item.trackingType === "Serial" ? "S/N" : "Batch";
          textLine(descFont, `${block.label || defaultName}: ${item.number}`);
          yPosition += descGap;
        }
        break;
      case "labelEntityId": {
        // Human-readable identifier text at the bottom (interpolated value).
        const value = interpolateString(block.value ?? "", vars);
        if (value) {
          const idY = heightDots - smallFont - Math.round(10 * hScale);
          zpl += `^FO${margin},${idY}^A0N,${smallFont},${smallFont}${zplFieldData(value)}`;
        }
        break;
      }
      case "labelLogo":
        if (logo?.gfa) {
          // Top-right, like the QR slot.
          const logoW = logo.widthDots ?? Math.round(widthDots * 0.3);
          const logoX = widthDots - logoW - margin;
          zpl += `^FO${logoX > 0 ? logoX : margin},${Math.round(20 * hScale)}${logo.gfa}^FS`;
        }
        break;
      case "labelBarcode": {
        const value = interpolateString(block.value ?? "", vars);
        if (value) {
          if (block.placement === "full") {
            // Full-width band that flows below the text, sized to the space
            // left between the text and the bottom entity-id line.
            const gap = Math.round(6 * hScale);
            const bcY = yPosition + gap;
            const avail = heightDots - bottomReserve - bcY;
            const bcHeight = Math.max(
              20,
              Math.min(Math.round(110 * scale), avail)
            );
            zpl += `^FO${margin},${bcY}`;
            zpl += zplBarcode(
              block.symbology,
              value,
              bcHeight,
              fitQrModule(value, qrModuleSize, widthDots - 2 * margin, avail),
              barWidth
            );
            yPosition = bcY + bcHeight;
          } else if (block.placement === "center") {
            // Centered square that flows below the text (e.g. QR-only label).
            const gap = Math.round(6 * hScale);
            const bcY = yPosition + gap;
            const avail = heightDots - bottomReserve - bcY;
            const bcSize = Math.max(20, Math.min(qrSlotSize, avail));
            const bcX = Math.max(margin, Math.round((widthDots - bcSize) / 2));
            zpl += `^FO${bcX},${bcY}`;
            zpl += zplBarcode(
              block.symbology,
              value,
              bcSize,
              fitQrModule(value, qrModuleSize, widthDots - 2 * margin, avail),
              barWidth
            );
            yPosition = bcY + bcSize;
          } else {
            // Top-right slot. A QR is fitted to the label below its top
            // (a long traveler URL needs a bigger version, which at the
            // stock's module size runs off the bottom), then positioned by
            // its real pixel width.
            const isQr = block.symbology === "qrcode";
            const bcY = Math.round(30 * hScale);
            const module = fitQrModule(
              value,
              qrModuleSize,
              widthDots - 2 * margin,
              heightDots - bcY - margin
            );
            const qrPixelSize =
              module * qrModuleCount(new TextEncoder().encode(value).length);
            const bcX = isQr ? widthDots - qrPixelSize - margin : qrStartX;
            zpl += `^FO${bcX > 0 ? bcX : margin},${bcY}`;
            zpl += zplBarcode(
              block.symbology,
              value,
              Math.round(110 * scale),
              module,
              barWidth
            );
          }
        }
        break;
      }
      case "field": {
        // A single authored line: "label: value" (or just the value).
        // A value that resolves empty prints nothing, label included, as the PDF does.
        const value = interpolateString(block.value ?? "", vars);
        if (value) {
          const text = block.label ? `${block.label}: ${value}` : value;
          textLine(descFont, text);
          yPosition += descGap;
        }
        break;
      }
      case "customField": {
        const value = item.customFields?.[block.fieldId];
        if (value != null && value !== "") {
          // An empty label prints the value alone, as the PDF does.
          textLine(
            descFont,
            block.label ? `${block.label}: ${value}` : String(value)
          );
          yPosition += descGap;
        }
        break;
      }
      // Rich text / key-value lists / spacers / shared sections have no
      // single-line ZPL equivalent — skip.
      default:
        break;
    }
  }

  zpl += "^XZ"; // End format
  return zpl;
}
