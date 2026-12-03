// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { RecordContext } from "@carbon/testing/helpers";

/** Where `location` holds received goods until they are inspected, and those
 *  an inspection rejects: two of its storage units, by name. */
export async function setGoodsInStorage(
  { app, ui }: RecordContext,
  location: string,
  units: { inspection: string; rejected: string }
) {
  await app.open("/x/settings/quality");
  await ui.choose(`${location} inspection storage unit`, units.inspection);
  await ui.choose(`${location} rejected storage unit`, units.rejected);
}
