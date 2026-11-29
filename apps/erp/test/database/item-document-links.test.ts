// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database; skipped without one.

import { expect } from "vitest";
import { getItemDocumentDownloadUrl } from "~/modules/items/items.server";
import { twoCompanyTest } from "./two-companies";

twoCompanyTest("an item's file link needs View on the item's page, and an item of the company", async ({ ours, theirs, as }) => {
  const link = (
    held: Parameters<typeof as.apiKey>[0],
    itemId: string,
    name = "a.pdf"
  ) => getItemDocumentDownloadUrl(as.apiKey(held), { itemId, name });

  const others: Parameters<typeof as.apiKey>[0][] = [
    { sales: "all" },
    { "parts.tools": ["view"] }
  ];
  for (const held of others) {
    expect((await link(held, ours.partId)).error?.category).toBe("forbidden");
  }
  const parts = { "parts.parts": ["view" as const] };
  expect((await link(parts, theirs.partId)).error?.category).toBe("notFound");
  // Past the gate, where a name that leaves the item's folder is refused.
  expect(
    (await link(parts, ours.partId, "../../secret.pdf")).error?.category
  ).toBe("validation");
});
