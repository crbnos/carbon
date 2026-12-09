// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { round } from "@carbon/database/precision";

type Bin = { storageUnitId: string; storageUnitName: string; quantity: number };

/**
 * The bin a scan names, among the bins that hold the requested part: by id,
 * or by its name as a bin label prints it (case and surrounding spaces
 * ignored). A scan of any other bin matches none, so the feeder cannot pick
 * the wrong one.
 */
export function matchScannedBin<B extends Bin>(
  bins: readonly B[],
  input: string
): B | null {
  const scanned = input.trim().toLowerCase();
  if (!scanned) return null;
  return (
    bins.find(
      (bin) =>
        bin.storageUnitId === input.trim() ||
        bin.storageUnitName.trim().toLowerCase() === scanned
    ) ?? null
  );
}

/**
 * What the delivery form starts with: the bin the feeder chose, or the only
 * bin there is, and the quantity asked for, capped at what that bin holds.
 */
export function deliveryDefaults<B extends Bin>(args: {
  bins: readonly B[];
  chosenBinId: string | null;
  requested: number | null;
}): { bin: B | null; quantity: number } {
  const bin =
    args.bins.find((b) => b.storageUnitId === args.chosenBinId) ??
    (args.bins.length === 1 ? args.bins[0]! : null);
  const asked = args.requested && args.requested > 0 ? args.requested : 1;
  return {
    bin,
    quantity: bin ? round(Math.min(asked, bin.quantity)) : asked
  };
}

/**
 * The bins a delivery lists: the fullest `limit` of them, and the chosen one
 * wherever it falls, so a bin picked by a scan is in sight. `hidden` counts
 * the rest; a `limit` of null lists every bin.
 */
export function listedBins<B extends Bin>(args: {
  bins: readonly B[];
  chosenBinId: string | null;
  limit: number | null;
}): { bins: B[]; hidden: number } {
  if (args.limit === null || args.bins.length <= args.limit) {
    return { bins: [...args.bins], hidden: 0 };
  }
  const listed = args.bins.filter(
    (bin, index) =>
      index < args.limit! || bin.storageUnitId === args.chosenBinId
  );
  return { bins: listed, hidden: args.bins.length - listed.length };
}
