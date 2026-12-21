// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DataType } from "~/modules/shared/types";

/** Only rendered controls can satisfy required-field validation. */
export function visibleCustomInputs<
  T extends { dataTypeId: number; sortOrder: number; tags: string[] | null }
>(fields: T[], tags: string[]) {
  return fields
    .filter(
      (field) =>
        field.dataTypeId !== DataType.File &&
        (!field.tags?.length || field.tags.some((tag) => tags.includes(tag)))
    )
    .sort((a, b) => a.sortOrder - b.sortOrder);
}
