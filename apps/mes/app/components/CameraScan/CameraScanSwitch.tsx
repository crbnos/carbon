// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DropdownMenuIcon, DropdownMenuItem, Switch } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { LuCamera } from "react-icons/lu";
import {
  setCameraScanEnabled,
  useCameraScanEnabled,
  useCameraScanOffered
} from "./useCameraScan";

/** The account menu's Camera Scanning switch, for this device. */
export function CameraScanMenuSwitch() {
  const offered = useCameraScanOffered();
  const enabled = useCameraScanEnabled();
  if (!offered) return null;
  return (
    // The item itself is the toggle; the switch only shows its state. The
    // menu stays open, so the person sees it change.
    <DropdownMenuItem
      role="menuitemcheckbox"
      aria-checked={enabled}
      onSelect={(event) => {
        event.preventDefault();
        setCameraScanEnabled(!enabled);
      }}
    >
      <div className="flex w-full items-center justify-between">
        <div className="flex items-center justify-start">
          <DropdownMenuIcon icon={<LuCamera />} />
          <Trans>Camera Scanning</Trans>
        </div>
        <Switch
          aria-hidden
          tabIndex={-1}
          className="pointer-events-none"
          checked={enabled}
        />
      </div>
    </DropdownMenuItem>
  );
}

/** The same switch as a row of the phone's More sheet. */
export function CameraScanSheetSwitch() {
  const offered = useCameraScanOffered();
  const enabled = useCameraScanEnabled();
  if (!offered) return null;
  return (
    <label className="flex h-10 items-center gap-4 px-2 text-sm text-foreground/70">
      <span className="flex size-6 shrink-0 items-center justify-center [&>svg]:size-4">
        <LuCamera />
      </span>
      <span className="min-w-0 flex-1 truncate font-medium">
        <Trans>Camera Scanning</Trans>
      </span>
      <Switch checked={enabled} onCheckedChange={setCameraScanEnabled} />
    </label>
  );
}
