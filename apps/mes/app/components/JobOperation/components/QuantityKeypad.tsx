// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, Popover, PopoverContent, PopoverTrigger } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuDelete } from "react-icons/lu";

const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
const KEY =
  "h-16 rounded-xl border bg-background text-2xl font-semibold tabular-nums active:bg-accent";

/**
 * A count, typed on big keys: a station's own keyboard covers half the screen
 * and is no use in gloves. The trigger shows the count; tapping it opens the
 * pad.
 */
export function QuantityKeypad({
  label,
  value,
  max,
  onChange
}: {
  /** What is being counted, named on the pad and to a screen reader. */
  label: string;
  value: number;
  max?: number;
  onChange: (value: number) => void;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  // Empty until a key is pressed: the first digit replaces the count.
  const [draft, setDraft] = useState("");
  const typed = draft === "" ? value : Number(draft);
  const over = max !== undefined && typed > max;

  const press = (digit: string) =>
    setDraft((prev) => (prev + digit).replace(/^0+(?=\d)/, "").slice(0, 6));
  const set = (n: number) => {
    onChange(max === undefined ? n : Math.min(n, max));
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setDraft("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t`${label}: ${value}. Type a count`}
          className="h-14 min-w-16 rounded-xl border-2 border-foreground bg-background px-2 text-xl font-bold tabular-nums"
        >
          {value}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-4" side="left" align="center">
        <div className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate font-semibold">{label}</span>
            {max !== undefined && (
              <span className="shrink-0 text-sm text-muted-foreground">
                <Trans>Up to {max}</Trans>
              </span>
            )}
          </div>
          <output
            aria-live="polite"
            className={
              over
                ? "rounded-xl bg-destructive/10 px-4 py-3 text-right text-4xl font-bold tabular-nums text-destructive"
                : "rounded-xl bg-muted px-4 py-3 text-right text-4xl font-bold tabular-nums"
            }
          >
            {typed}
          </output>
          <div className="grid grid-cols-3 gap-2">
            {DIGITS.map((digit) => (
              <button
                key={digit}
                type="button"
                className={KEY}
                onClick={() => press(digit)}
              >
                {digit}
              </button>
            ))}
            {max !== undefined ? (
              <button
                type="button"
                className={`${KEY} text-base`}
                onClick={() => set(max)}
              >
                <Trans>All {max}</Trans>
              </button>
            ) : (
              <span />
            )}
            <button type="button" className={KEY} onClick={() => press("0")}>
              0
            </button>
            <button
              type="button"
              aria-label={t`Delete a digit`}
              className={`${KEY} flex items-center justify-center`}
              onClick={() => setDraft((prev) => prev.slice(0, -1))}
            >
              <LuDelete className="size-6" />
            </button>
          </div>
          <Button
            size="lg"
            className="h-16 text-lg"
            isDisabled={draft === "" || over}
            onClick={() => set(typed)}
          >
            <Trans>Set {typed}</Trans>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
