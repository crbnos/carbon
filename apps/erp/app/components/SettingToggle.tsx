// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Card,
  CardDescription,
  CardTitle,
  HStack,
  LabelWithHelp,
  Switch
} from "@carbon/react";
import type { ReactNode } from "react";

type ToggleProps = {
  label: string;
  /** Plain words on what on and off do; shown in the ⓘ beside the label. */
  help?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
};

/**
 * A toggle row inside a card that holds more than the toggle: a fixed label,
 * an optional ⓘ that says what on and off do, and the switch on the right.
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
}: ToggleProps) {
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

/**
 * A setting that is only a toggle: its name, what it does, and the switch,
 * as one row of a `SettingToggleGroup`. The name is the row's only heading.
 */
export function SettingToggleRow({
  label,
  help,
  description,
  note,
  checked,
  onCheckedChange,
  disabled
}: ToggleProps & {
  description?: ReactNode;
  /** A fixed line that is not about on and off, such as why it is locked. */
  note?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-6 px-6 py-4 max-md:px-4 max-md:py-3">
      <div className="flex min-w-0 flex-col gap-1.5">
        <CardTitle className="line-clamp-none">
          <LabelWithHelp termId={undefined} text={help} variant="inline">
            {label}
          </LabelWithHelp>
        </CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {note && <CardDescription>{note}</CardDescription>}
      </div>
      <Switch
        aria-label={label}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
      />
    </div>
  );
}

/** One card holding the toggle-only settings of a section, one row each. */
export function SettingToggleGroup({ children }: { children: ReactNode }) {
  return (
    <Card>
      <div className="flex flex-col divide-y divide-border">{children}</div>
    </Card>
  );
}
