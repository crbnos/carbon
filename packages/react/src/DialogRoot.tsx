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

// Whether the dialog is open, for a part Carbon adds around Radix's own (the
// drawer's positioning layer).
const OpenContext = createContext(false);
export const useDialogOpen = () => useContext(OpenContext);

export const DialogRoot = ({
  open: openProp,
  defaultOpen,
  onOpenChange,
  ...props
}: DialogPrimitive.DialogProps) => {
  const depth = useContext(DialogDepthContext);
  // An uncontrolled dialog's state lives here, not in Radix: Radix reports
  // its change only after the render that shows it, one render late.
  const [ownOpen, setOwnOpen] = useState(defaultOpen ?? false);
  const open = openProp ?? ownOpen;
  // Read once per open, and kept while it closes so the exit matches the enter.
  const [seen, setSeen] = useState({ open: false, instant: false });
  if (open !== seen.open) {
    setSeen({ open, instant: open ? openedByShortcut() : seen.instant });
  }
  return (
    <DialogDepthContext.Provider value={depth + 1}>
      <DismissableContext.Provider
        value={openProp === undefined || onOpenChange !== undefined}
      >
        <InstantContext.Provider value={seen.instant}>
          <OpenContext.Provider value={open}>
            <DialogPrimitive.Root
              open={open}
              onOpenChange={(next) => {
                // Its own trigger opens an uncontrolled dialog.
                if (openProp === undefined) setOwnOpen(next);
                onOpenChange?.(next);
              }}
              {...props}
            />
          </OpenContext.Provider>
        </InstantContext.Provider>
      </DismissableContext.Provider>
    </DialogDepthContext.Provider>
  );
};
