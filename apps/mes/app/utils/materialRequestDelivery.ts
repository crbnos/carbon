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

type Lot = {
  trackedEntityId: string;
  readableId: string | null;
  quantity: number;
};

/** A serial or batch taken for a delivery, and how much of it. */
export type ScannedLot = { trackedEntityId: string; quantity: number };

/**
 * The lot a scan names, among the serials or batches of the part a delivery
 * may take: by id, as a lot label prints it, or by its number (case and
 * surrounding spaces ignored).
 */
export function matchScannedLot<L extends Lot>(
  lots: readonly L[],
  input: string
): L | null {
  const scanned = input.trim();
  if (!scanned) return null;
  const number = scanned.toLowerCase();
  return (
    lots.find((lot) => lot.trackedEntityId === scanned) ??
    lots.find((lot) => lot.readableId?.trim().toLowerCase() === number) ??
    null
  );
}

/**
 * Adds a scanned lot to a delivery. A serial is one piece; a batch gives what
 * is still asked for, up to what it holds. A lot already taken, or a scan
 * once nothing more is asked for, changes nothing and says why.
 */
export function addScannedLot(args: {
  scanned: readonly ScannedLot[];
  lot: Lot;
  serial: boolean;
  requested: number | null;
}):
  | { scanned: ScannedLot[]; refusal: null }
  | { scanned: readonly ScannedLot[]; refusal: "taken" | "enough" } {
  if (
    args.scanned.some((s) => s.trackedEntityId === args.lot.trackedEntityId)
  ) {
    return { scanned: args.scanned, refusal: "taken" };
  }
  const remaining =
    args.requested === null
      ? null
      : round(args.requested - scannedTotal(args.scanned));
  if (remaining !== null && remaining <= 0) {
    return { scanned: args.scanned, refusal: "enough" };
  }
  const quantity = args.serial
    ? 1
    : round(
        remaining === null
          ? args.lot.quantity
          : Math.min(remaining, args.lot.quantity)
      );
  return {
    scanned: [
      ...args.scanned,
      { trackedEntityId: args.lot.trackedEntityId, quantity }
    ],
    refusal: null
  };
}

/** How much a delivery's lots add up to. */
export function scannedTotal(scanned: readonly ScannedLot[]): number {
  return round(scanned.reduce((sum, lot) => sum + lot.quantity, 0));
}

/**
 * A delivery of lots is ready when it takes something, and no more than was
 * asked for: the posting refuses more.
 */
export function canDeliverLots(
  scanned: readonly ScannedLot[],
  requested: number | null
): boolean {
  const total = scannedTotal(scanned);
  return (
    scanned.length > 0 &&
    scanned.every((lot) => lot.quantity > 0) &&
    (requested === null || total <= requested)
  );
}
