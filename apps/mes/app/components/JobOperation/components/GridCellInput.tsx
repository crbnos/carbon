// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import type { InputHTMLAttributes } from "react";

const cellClass =
  "block h-full min-h-12 w-full bg-transparent px-3 text-base outline-none transition-colors focus:ring-2 focus:ring-inset focus:ring-ring disabled:cursor-not-allowed disabled:opacity-40";

/**
 * A spreadsheet-style cell: a bare input (no stepper arrows) filling the cell,
 * its focus ring inset so it never breaks the grid lines. A numeric cell is
 * right-aligned monospace and selects its value on focus.
 */
export function GridCellInput({
  numeric = false,
  invalid = false,
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  numeric?: boolean;
  invalid?: boolean;
}) {
  return (
    <input
      type="text"
      inputMode={numeric ? "decimal" : undefined}
      aria-invalid={invalid || undefined}
      onFocus={numeric ? (e) => e.currentTarget.select() : undefined}
      {...props}
      className={cn(
        cellClass,
        numeric ? "text-right font-mono tabular-nums" : "font-sans",
        invalid && "ring-2 ring-inset ring-destructive",
        className
      )}
    />
  );
}
