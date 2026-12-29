// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PickLabelData } from "@carbon/database/pick-labels";
import type { LabelSize } from "@carbon/utils/labels";
import {
  getPickLabelLayout,
  type PickLabelSettings
} from "../labels/PickLabelLayout";
import { zplQrCodeInSlot } from "./qr";
import { getZplLabelGeometry, zplFieldData, zplLabelHeader } from "./utils";

/**
 * The ZPL for one pick label, drawn from `getPickLabelLayout` at the label's
 * size and the printer's dpi.
 *
 * @throws when `labelSize` has no ZPL configuration.
 */
export function generatePickLabelZPL(
  label: PickLabelData,
  labelSize: LabelSize,
  settings: PickLabelSettings
): string {
  if (!labelSize.zpl) {
    throw new Error("Invalid label size or missing ZPL configuration");
  }
  const geometry = getZplLabelGeometry(labelSize);
  const dots = (inches: number) => Math.round(inches * geometry.dpi);
  const layout = getPickLabelLayout(label, labelSize.zpl, settings);

  let zpl = zplLabelHeader(geometry);

  for (const line of layout.lines) {
    zpl +=
      `^FO${dots(layout.margin)},${dots(line.y)}` +
      `^A0N,${dots(line.size)},${dots(line.size)}` +
      zplFieldData(line.text);
  }

  if (layout.code) {
    zpl += zplQrCodeInSlot(layout.code.url, {
      x: dots(layout.code.x),
      y: dots(layout.code.y),
      slot: dots(layout.code.size)
    });
  }

  return `${zpl}^XZ`;
}
