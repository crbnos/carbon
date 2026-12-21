// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The tracked-entity list finds every unit of an item, whatever document the
// unit names as its source: a unit started on a job names the job.

import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { serialJob } from "@tests/helpers/job-unit-hold";
import { expect, test } from "@tests/helpers/test";
import { getTrackedEntities } from "~/modules/inventory/inventory.service";
import type { Filter } from "~/utils/query";

/**
 * Two units of a job's serial assembly, both naming the job, a unit that
 * names the assembly only as its source document, and a unit of another item.
 */
async function unitsOfTwoItems(f: Company) {
  await serialJob(f, 2);
  await seedBatch(f, (trx) =>
    trx
      .insertInto("trackedEntity")
      .values([
        {
          id: `${f.prefix}-unit-no-item`,
          readableId: "SN-OLD",
          quantity: 1,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: f.assemblyId,
          sourceDocumentReadableId: `${f.prefix}-ASSY`,
          itemId: null,
          companyId: f.companyId,
          createdBy: USER
        },
        {
          id: `${f.prefix}-unit-of-part`,
          readableId: "PART-SN-1",
          quantity: 1,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: f.partId,
          sourceDocumentReadableId: `${f.prefix}-PART`,
          itemId: f.partId,
          companyId: f.companyId,
          createdBy: USER
        }
      ])
      .execute()
  );
}

async function listed(
  client: SupabaseClient<Database>,
  f: Company,
  args: { search?: string; filters?: Filter[] }
) {
  const result = await getTrackedEntities(client, f.companyId, {
    limit: 100,
    search: args.search ?? null,
    filters: args.filters
  });
  expect(result.error).toBeNull();
  return (result.data ?? []).map((unit) => unit.readableId).sort();
}

test("a search for an item's number finds every unit of the item", async ({
  client,
  company
}) => {
  await unitsOfTwoItems(company);

  expect(
    await listed(client, company, { search: `${company.prefix}-ASSY` })
  ).toEqual(["SN-001", "SN-002", "SN-OLD"]);
});

test("a filter on the item finds every unit of the item and none of another", async ({
  client,
  company
}) => {
  await unitsOfTwoItems(company);

  expect(
    await listed(client, company, {
      filters: [{ column: "itemId", operator: "eq", value: company.assemblyId }]
    })
  ).toEqual(["SN-001", "SN-002", "SN-OLD"]);
});
