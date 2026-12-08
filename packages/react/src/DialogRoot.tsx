// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { createContext, useContext, useState } from "react";
import { DialogDepthContext } from "./RouteDialogScope";
import { openedByShortcut } from "./utils/shortcutOpen";

// A dialog held open with no `onOpenChange` cannot be closed by the X, Escape
// or a click outside, so it does not offer the X. Leave `onOpenChange` off to
// say "this cannot be dismissed" rather than passing a handler that does nothing.
const DismissableContext = createContext(true);
export const useDialogDismissable = () => useContext(DismissableContext);

// A dialog a keyboard shortcut opened shows and leaves with no animation on
// desktop: its content carries `data-instant`.
const InstantContext = createContext(false);
export const useDialogInstant = () => useContext(InstantContext);

export const DialogRoot = ({
  open,
  onOpenChange,
  ...props
}: DialogPrimitive.DialogProps) => {
  const depth = useContext(DialogDepthContext);
  // Read once per open, and kept while it closes so the exit matches the enter.
  const [seen, setSeen] = useState({ open: false, instant: false });
  const see = (next: boolean) =>
    setSeen({ open: next, instant: next ? openedByShortcut() : seen.instant });
  if (open !== undefined && open !== seen.open) see(open);
  return (
    <DialogDepthContext.Provider value={depth + 1}>
      <DismissableContext.Provider
        value={open === undefined || onOpenChange !== undefined}
      >
        <InstantContext.Provider value={seen.instant}>
          <DialogPrimitive.Root
            open={open}
            onOpenChange={(next) => {
              // Its own trigger opens an uncontrolled dialog.
              if (open === undefined) see(next);
              onOpenChange?.(next);
            }}
            {...props}
          />
        </InstantContext.Provider>
      </DismissableContext.Provider>
    </DialogDepthContext.Provider>
  );
};
