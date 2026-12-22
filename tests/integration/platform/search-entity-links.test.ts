// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Global search keeps only the index rows whose link starts with a page the
// person may open (`searchScope`). A link the index writes that the ERP's list
// does not name is never returned, to anyone, and nothing else fails.
// It lives here because the ERP's unit tests may not import a package file
// its package does not export.
import { Constants } from "@carbon/database";
import { SEARCH_ENTITY_CONFIGS } from "@packages/jobs/src/inngest/functions/events/search-config";
import { expect, test } from "@tests/helpers/test";
import { ENTITY_LINKS } from "~/routes/api+/search.server";

const ID = "record-id";

// An item's link depends on its type; every other entity's on its id alone.
const recordsOf = (entityType: string) =>
  entityType === "item"
    ? Constants.public.Enums.itemType.map((type) => ({ id: ID, type }))
    : [{ id: ID }];

// The configs are keyed by table; the index and ENTITY_LINKS by entity type.
test("search opens exactly the record links the index writes for each entity type", () => {
  const written = new Map<string, Set<string>>();
  for (const { entityType, getLink } of Object.values(SEARCH_ENTITY_CONFIGS)) {
    const links = written.get(entityType) ?? new Set<string>();
    for (const record of recordsOf(entityType)) {
      const link = getLink(record);
      if (link !== null) links.add(link.replace(new RegExp(`${ID}$`), ""));
    }
    written.set(entityType, links);
  }
  const searched = Object.fromEntries(
    Object.entries(ENTITY_LINKS).map(([entityType, links]) => [
      entityType,
      links.toSorted()
    ])
  );
  expect(
    Object.fromEntries(
      [...written].map(([entityType, links]) => [
        entityType,
        [...links].toSorted()
      ])
    )
  ).toEqual(searched);
});
