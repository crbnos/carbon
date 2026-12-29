// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { IconButton, NavRailItem } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { LuCamera, LuQrCode } from "react-icons/lu";
import { useMorePage } from "#/components/MoreSheet";
import { openCameraScan, useCameraScanEnabled } from "./useCameraScan";

/**
 * Scan in the navigation rail and the phone's More sheet: the camera reads a
 * traveler, start link, kanban or item label, and the page handles it as a
 * hand-held scanner's scan. Absent until Camera Scanning is on for the device.
 */
export function CameraScanNavItem() {
  const { t } = useLingui();
  const enabled = useCameraScanEnabled();
  const morePage = useMorePage();
  if (!enabled) return null;
  return (
    <NavRailItem
      icon={<LuCamera />}
      label={t`Scan`}
      onClick={() => {
        // The sheet closes first, so the code goes to the page behind it.
        morePage?.done();
        openCameraScan();
      }}
    />
  );
}

/**
 * The scan icon of a field a scanner types into: a button that reads a code
 * with the camera and types it into the field, then presses Enter, as a
 * scanner does. Only the icon until Camera Scanning is on for the device.
 */
export function CameraScanFieldButton({
  field,
  label
}: {
  /** The field, read when the button is pressed. */
  field: () => HTMLInputElement | null;
  label: string;
}) {
  const enabled = useCameraScanEnabled();
  if (!enabled) return <LuQrCode aria-hidden />;
  return (
    <IconButton
      aria-label={label}
      icon={<LuCamera />}
      variant="ghost"
      // Out of the tab order: a scanner that ends each scan with Tab moves
      // from field to field, not onto this button.
      tabIndex={-1}
      onClick={() => openCameraScan(field())}
    />
  );
}
