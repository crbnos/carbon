// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A file shared with you is in All Documents, but it is not one of yours: My
// Documents lists only what you uploaded. The page, its count and the
// background CSV export all read the list through `fetchListPage`.

import {
  type Company,
  createCompany,
  createEmployee,
  seedBatch
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { documentsList } from "~/utils/list-registry/documents.server";
import { fetchListPage } from "~/utils/list-registry/index.server";

let f: Company;
let ann: string;
let bob: string;

test.beforeAll(async ({ db }) => {
  f = await createCompany(db);
  ann = await createEmployee(f);
  bob = await createEmployee(f);
  const file = (name: string, createdBy: string, active = true) => ({
    path: `${f.companyId}/${name}`,
    name,
    size: 1,
    type: "PDF" as const,
    active,
    companyId: f.companyId,
    createdBy
  });
  await seedBatch(f, (trx) =>
    trx
      .insertInto("document")
      .values([
        file("ann.pdf", ann),
        file("ann-trashed.pdf", ann, false),
        file("bob.pdf", bob)
      ])
      .execute()
  );
});

/** The file names and the count Ann gets for a URL search. */
const annSees = async (
  client: Parameters<typeof documentsList.query>[0],
  search: string
) => {
  const page = await fetchListPage(
    documentsList,
    client,
    f.companyId,
    new URLSearchParams(search),
    undefined,
    { userId: ann }
  );
  expect(page.error).toBeNull();
  return { names: page.rows.map((row) => row.name).sort(), count: page.count };
};

describe("documents list views", () => {
  test("My Documents lists only the active files the reader uploaded", async ({
    client
  }) => {
    expect(await annSees(client, "q=my")).toEqual({
      names: ["ann.pdf"],
      count: 1
    });
  });

  test("My Documents without a reader fails instead of listing every file", async ({
    client
  }) => {
    const page = await fetchListPage(
      documentsList,
      client,
      f.companyId,
      new URLSearchParams("q=my")
    );
    expect(page).toEqual({
      rows: [],
      count: 0,
      nextCursor: null,
      error: { message: "My Documents needs the reader's userId" }
    });
  });

  test("All Documents lists the files of every uploader", async ({
    client
  }) => {
    expect(await annSees(client, "")).toEqual({
      names: ["ann.pdf", "bob.pdf"],
      count: 2
    });
  });
});
