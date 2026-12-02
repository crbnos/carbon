// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Action, LEVEL_ACTION, type Level } from "@carbon/database/access";
import { useLingui } from "@lingui/react/macro";

/** A level by the action it adds (`LEVEL_ACTION`), as the access grid's columns name it. */
export function useLevelWord() {
  const { t } = useLingui();
  const words: Record<Action, string> = {
    view: t`View`,
    create: t`Create`,
    update: t`Update`,
    delete: t`Delete`
  };
  return (level: Level) =>
    level === "None" ? t`None` : words[LEVEL_ACTION[level]];
}
