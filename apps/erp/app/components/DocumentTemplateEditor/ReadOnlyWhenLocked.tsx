// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import type { ReactNode } from "react";
import { useEditorStore } from "./context";

/**
 * A locked record's document is read-only. The rich text editor has no
 * read-only mode, so the subtree is made inert: no focus, no typing.
 */
export function ReadOnlyWhenLocked({ children }: { children: ReactNode }) {
  const locked = useEditorStore((s) => s.document?.locked ?? false);
  return (
    <div
      ref={(el) => {
        if (!el) return;
        if (locked) el.setAttribute("inert", "");
        else el.removeAttribute("inert");
      }}
      className={cn(locked && "opacity-60")}
    >
      {children}
    </div>
  );
}
