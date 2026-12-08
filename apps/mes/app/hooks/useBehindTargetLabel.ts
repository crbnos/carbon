// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

/**
 * "Behind target by N days", translated. A function declaration, so Lingui
 * folds `plural()` into the `t` message (.claude/rules/i18n-lingui-system.md,
 * Plurals).
 */
export function useBehindTargetLabel(days: number) {
  const { t } = useLingui();
  return t`${plural(days, {
    one: "Behind target by # day",
    other: "Behind target by # days"
  })}`;
}
