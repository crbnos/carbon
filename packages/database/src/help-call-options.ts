// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The icon and colour keys a help call reason may store. The ERP form offers
// them and the MES draws them, so both read this one list. Browser-safe.

/** The icon keys of a help call tile; the MES maps each to its glyph. */
export const HELP_CALL_ICONS = [
  "hand",
  "question",
  "supervisor",
  "tool",
  "material",
  "machine",
  "quality",
  "safety"
] as const;

export type HelpCallIcon = (typeof HELP_CALL_ICONS)[number];

/** The colour keys of a help call tile: theme names, never a hex value. */
export const HELP_CALL_COLORS = [
  "gray",
  "blue",
  "green",
  "yellow",
  "orange",
  "red",
  "purple"
] as const;

export type HelpCallColor = (typeof HELP_CALL_COLORS)[number];

/** A stored icon key the sheet draws; anything else shows the default. */
export function asHelpCallIcon(value: string | null): HelpCallIcon | undefined {
  return HELP_CALL_ICONS.find((key) => key === value);
}

/** A stored colour key the sheet draws; anything else shows gray. */
export function asHelpCallColor(
  value: string | null
): HelpCallColor | undefined {
  return HELP_CALL_COLORS.find((key) => key === value);
}
