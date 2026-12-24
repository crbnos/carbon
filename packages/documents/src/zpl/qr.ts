// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { fitQrModule, qrModuleCount } from "./ProductLabelZPL";
import { zplFieldData } from "./utils";

/**
 * A QR code of `url` in a square slot of `slot` dots whose top-left corner is
 * at `x`, `y` (dots). The largest whole module that fits, up to 10; ZPL sizes
 * a code by whole modules, so the code is right-aligned in its slot. The data
 * is escaped with ^FH like any field.
 */
export function zplQrCodeInSlot(
  url: string,
  { x, y, slot }: { x: number; y: number; slot: number }
): string {
  const modules = qrModuleCount(new TextEncoder().encode(url).length);
  const magnification = fitQrModule(url, 10, slot, slot);
  const offset = slot - magnification * modules;
  return `^FO${x + offset},${y}^BQN,2,${magnification}${zplFieldData(url, "MA,")}`;
}
