// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLingui } from "@lingui/react/macro";

export type CorrectionSummaryProps = {
  name: string;
  /** Where the unit goes after the correction's last operation. */
  returnTo: "Re-inspect" | "Continue" | "Earlier Operation" | string;
  /** The operation an Earlier Operation correction goes back to: "2", "3a". Null when it is gone. */
  targetOperation: string | number | null;
  /** The number of the step the operation it goes back to starts at; null for its first. */
  targetStep: number | null;
  /** How many times this unit has run the correction. */
  uses: number;
  /** Null: no limit. */
  maxAttempts: number | null;
};

/**
 * The correction a step result calls for, as the prompt that offers it shows
 * it: its name, where the unit goes afterwards, and how much of its attempt
 * limit the unit has used.
 */
export function CorrectionSummary({
  name,
  returnTo,
  targetOperation,
  targetStep,
  uses,
  maxAttempts
}: CorrectionSummaryProps) {
  const { t } = useLingui();
  const after =
    returnTo === "Continue"
      ? t`Then continues to the next operation`
      : returnTo === "Earlier Operation"
        ? targetOperation !== null
          ? targetStep !== null
            ? t`Then back to Op ${targetOperation} · Step ${targetStep}`
            : t`Then back to Op ${targetOperation}`
          : t`Back to a removed operation`
        : targetStep !== null
          ? t`Then re-inspects here from step ${targetStep}`
          : t`Then re-inspects here`;
  return (
    <div className="flex w-full flex-col rounded-md border p-3">
      <span className="font-medium">{name}</span>
      <span className="text-sm text-muted-foreground">
        {after}
        {maxAttempts !== null && ` · ${t`Used ${uses} of ${maxAttempts}`}`}
      </span>
    </div>
  );
}
