// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import type { ReactNode } from "react";

/** The middle column's tab bar: pills from `op-md`, 44px underline tabs on phones. */
export function AssemblyTabs({
  label,
  children
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex shrink-0 items-center border-b border-border px-3 py-1.5 op-max-md:gap-5 op-max-md:px-4 op-max-md:py-0 op-max-md:[&>*]:flex-1"
    >
      {/* A segmented control from `op-md`; on phones its tabs sit in the bar. */}
      <div className="flex items-center gap-0.5 rounded-lg bg-muted p-1 op-max-md:contents">
        {children}
      </div>
    </div>
  );
}

/** One tab of `AssemblyTabs`: Instructions, Model, Notes. */
export function AssemblyTab({
  active,
  onClick,
  children
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "h-8 rounded-md px-3 text-sm font-medium transition-colors",
        "op-max-md:min-h-11 op-max-md:min-w-11 op-max-md:rounded-none op-max-md:border-b-2 op-max-md:border-transparent op-max-md:px-0 op-max-md:text-[0.9375rem]",
        active
          ? "bg-background text-foreground shadow-sm op-max-md:border-foreground op-max-md:bg-transparent op-max-md:shadow-none"
          : "text-muted-foreground hover:bg-muted hover:text-foreground op-max-md:hover:bg-transparent"
      )}
    >
      {children}
    </button>
  );
}

/** A large action in the phone's More sheet. */
export function AssemblyActionSheetButton({
  icon,
  label,
  onClick,
  disabled = false
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      className="flex items-center gap-3 rounded-lg bg-accent px-4 py-4 text-accent-foreground ring-1 ring-black/5 transition-transform active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50"
      onClick={onClick}
    >
      {icon}
      <span className="text-base/6 font-medium">{label}</span>
    </button>
  );
}
