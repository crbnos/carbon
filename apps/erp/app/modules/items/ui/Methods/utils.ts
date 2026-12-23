// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ItemType } from "~/modules/shared/types";
import { path } from "~/utils/path";

/** The method editor of one make method version. */
export function getPathToMakeMethod(methodId: string | null | undefined) {
  return methodId ? path.to.method("make", methodId) : "#";
}

/** The item's page, showing one of its method versions. */
export function getPathToItemMethodVersion(
  type: ItemType,
  id: string,
  methodId: string
) {
  switch (type) {
    case "Part":
      return `${path.to.partDetails(id)}?methodId=${methodId}`;
    case "Tool":
      return `${path.to.toolDetails(id)}?methodId=${methodId}`;
    case "Service":
      return `${path.to.serviceDetails(id)}?methodId=${methodId}`;
    default:
      return "#";
  }
}
