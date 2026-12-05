// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
import { errorIn, expectRefusal } from "@carbon/testing/result";
import { expect, test } from "@tests/helpers/test";
import { getItemDocumentDownloadUrl } from "~/modules/items/items.server";

test("an item's file link needs View on the item's page, and an item of the company", async ({
  as,
  company,
  otherCompany
}) => {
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
    expect(expectRefusal(await link(held, company.partId)).category).toBe(
      "forbidden"
    );
  }
  const parts = { "parts.parts": ["view" as const] };
  expect(expectRefusal(await link(parts, otherCompany.partId)).category).toBe(
    "notFound"
  );
  // Past the gate, where a name that leaves the item's folder is refused.
  expect(
    errorIn(await link(parts, company.partId, "../../secret.pdf"))?.category
  ).toBe("validation");
});
