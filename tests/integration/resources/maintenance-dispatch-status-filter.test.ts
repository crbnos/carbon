// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A status sent to the dispatch lists narrows them. An API caller asking for
// the open dispatches must not get the completed ones too.

import { USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import {
  getMaintenanceDispatches,
  getMaintenanceDispatchesByLocation
} from "~/modules/resources/resources.service";

test("the dispatch lists return only the status asked for", async ({
  company,
  client
}) => {
  await seedBatch(company, (trx) =>
    trx
      .insertInto("maintenanceDispatch")
      .values(
        (["Open", "Completed"] as const).map((status) => ({
          id: `${company.prefix}-md-${status}`,
          maintenanceDispatchId: `${company.prefix}-MD-${status}`,
          status,
          source: "Reactive" as const,
          severity: "Support Required" as const,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute()
  );
  const args = {
    search: null,
    status: "Open" as const,
    limit: 10,
    offset: 0,
    sorts: [],
    filters: []
  };

  const byLocation = await getMaintenanceDispatchesByLocation(
    client,
    company.companyId,
    company.locationId,
    args
  );
  const all = await getMaintenanceDispatches(client, company.companyId, args);

  expect(byLocation.data?.map((row) => row.id)).toEqual([
    `${company.prefix}-md-Open`
  ]);
  expect(all.data?.map((row) => row.id)).toEqual([`${company.prefix}-md-Open`]);
});
