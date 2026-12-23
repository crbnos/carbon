// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ReactNode } from "react";

/** One large action in a work screen's action sheet (⋮, Report problem). */
export function SheetAction({
  icon,
  children,
  ...props
}: {
  icon: ReactNode;
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="flex items-center gap-3 rounded-lg bg-accent px-4 py-4 text-accent-foreground ring-1 ring-black/5 transition-transform active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50"
      {...props}
    >
      <span className="flex size-4 shrink-0 text-muted-foreground [&>svg]:size-4">
        {icon}
      </span>
      <span className="text-base/6 font-medium">{children}</span>
    </button>
  );
}
