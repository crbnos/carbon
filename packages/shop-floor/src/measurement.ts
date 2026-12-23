// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MeasurementLimits } from "./types";

/**
 * Whether a measured value passes its step's limits. Both limits are
 * inclusive, and a missing limit does not bound.
 */
export function measurementInRange(
  value: number,
  { minValue, maxValue }: MeasurementLimits
): boolean {
  return !(
    (minValue != null && value < minValue) ||
    (maxValue != null && value > maxValue)
  );
}
