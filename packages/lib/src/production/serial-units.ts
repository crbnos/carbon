// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * The units a serial completion makes after the one it completes. An unsplit
 * seed is cut to one unit, and its other units go to the next unit. Otherwise
 * the next unit is made while the make method's units number fewer than the
 * operation quantity. The ERP's completion posting makes them; the MES confirm
 * for a scanned Complete reads the same rule to tell whether the scan moves on
 * to the next unit.
 */
export function serialCompletionSpawn(args: {
  /** The completed unit's quantity: above one for an unsplit seed. */
  unitQuantity: number;
  unitConsumed: boolean;
  /** The make method's units, whatever their status. */
  units: number;
  operationQuantity: number | null;
}): { seedUnitsLeft: number; nextUnits: number } {
  const seedUnitsLeft = args.unitConsumed
    ? 0
    : Math.max(args.unitQuantity - 1, 0);
  const nextUnits =
    seedUnitsLeft > 0
      ? seedUnitsLeft
      : args.units < (args.operationQuantity ?? 0)
        ? 1
        : 0;
  return { seedUnitsLeft, nextUnits };
}
