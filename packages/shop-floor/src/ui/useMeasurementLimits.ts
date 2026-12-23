// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLingui } from "@lingui/react/macro";
import type { InstructionStep } from "../types";

/**
 * The limits a Measurement must fall within, in its unit, as the step lists
 * and the record windows state them. Both limits are inclusive: a value equal
 * to either one passes (`measurementInRange`).
 */
export function useMeasurementLimits(
  step: Pick<InstructionStep, "minValue" | "maxValue" | "unitOfMeasureCode">
) {
  const { t } = useLingui();
  const { minValue, maxValue } = step;
  const unitOfMeasureCode = step.unitOfMeasureCode ?? "";
  if (minValue !== null && maxValue !== null) {
    return t`Must be between ${minValue} and ${maxValue} ${unitOfMeasureCode}`;
  }
  if (minValue !== null)
    return t`Must be at least ${minValue} ${unitOfMeasureCode}`;
  if (maxValue !== null)
    return t`Must be at most ${maxValue} ${unitOfMeasureCode}`;
  return null;
}
