// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { HStack, LabelWithHelp, Switch } from "@carbon/react";

/**
 * The row of a settings toggle card: a fixed label, an optional ⓘ that says
 * what on and off do, and the switch on the right.
 *
 * The label never changes with the switch: the switch shows the state, and
 * the save toast says what changed.
 */
export function SettingToggle({
  label,
  help,
  checked,
  onCheckedChange,
  disabled
}: {
  label: string;
  /** Plain words on what on and off do; shown in the ⓘ beside the label. */
  help?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <HStack className="w-full justify-between items-center gap-4">
      <span className="font-medium">
        <LabelWithHelp termId={undefined} text={help} variant="inline">
          {label}
        </LabelWithHelp>
      </span>
      <Switch
        aria-label={label}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
      />
    </HStack>
  );
}
