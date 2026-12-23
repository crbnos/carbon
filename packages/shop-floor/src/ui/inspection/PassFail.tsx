// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { KeyboardEvent } from "react";
import { LuCheck, LuX } from "react-icons/lu";

/** A chosen Pass, the same in the inspection matrix and the record window. */
export const PASS_TONE =
  "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400";
/** A chosen Fail. */
export const FAIL_TONE = "bg-red-500/15 text-red-600 dark:text-red-400";

/**
 * An operator's Pass or Fail, as two labelled touch-sized buttons. `null` is
 * no choice yet: neither is pressed, and nothing is assumed.
 */
export function PassFailButtons({
  value,
  onChange,
  onKeyDown,
  disabled = false,
  className
}: {
  value: boolean | null;
  onChange: (passed: boolean) => void;
  /** Enter on a button: the window records with this result. */
  onKeyDown?: (
    passed: boolean,
    event: KeyboardEvent<HTMLButtonElement>
  ) => void;
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useLingui();
  const option = (passed: boolean) =>
    cn(
      "flex h-12 min-w-28 flex-1 items-center justify-center gap-2 px-4 text-base font-medium transition-colors focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
      value === passed
        ? passed
          ? PASS_TONE
          : FAIL_TONE
        : "text-muted-foreground hover:bg-accent"
    );
  return (
    <div
      role="group"
      aria-label={t`Result`}
      className={cn(
        "flex overflow-hidden rounded-lg border bg-card divide-x",
        className
      )}
    >
      <button
        type="button"
        aria-pressed={value === true}
        disabled={disabled}
        onClick={() => onChange(true)}
        onKeyDown={(event) => onKeyDown?.(true, event)}
        className={option(true)}
      >
        <LuCheck className="size-5" aria-hidden />
        <Trans>Pass</Trans>
      </button>
      <button
        type="button"
        aria-pressed={value === false}
        disabled={disabled}
        onClick={() => onChange(false)}
        onKeyDown={(event) => onKeyDown?.(false, event)}
        className={option(false)}
      >
        <LuX className="size-5" aria-hidden />
        <Trans>Fail</Trans>
      </button>
    </div>
  );
}
