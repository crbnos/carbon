// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { RecordContext } from "@carbon/testing/helpers";

/** Where `location` holds received goods until they are inspected, and those
 *  an inspection rejects: two of its storage units, by name. Returns the two
 *  it held before, to put back. */
export async function setGoodsInStorage(
  { app, ui }: RecordContext,
  location: string,
  units: { inspection: string; rejected: string }
) {
  await app.goto("/x/settings/quality");
  const inspection = `${location} inspection storage unit`;
  const rejected = `${location} rejected storage unit`;
  const before = {
    inspection: await ui.chosen(inspection),
    rejected: await ui.chosen(rejected)
  };
  await ui.choose(inspection, units.inspection);
  await ui.choose(rejected, units.rejected);
  return before;
}
