// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A rework job's units are the serials it took from stock, so the shop floor
// lists them as the job's units, in the job's own order.

import {
  getTrackedEntitiesByJobMakeMethodIds,
  getTrackedEntitiesByMakeMethodId
} from "@mes/services/operations.service";
import { releasedReworkJob, reworkStock } from "@tests/helpers/rework";
import { expect, test } from "@tests/helpers/test";
import { getLiveMakeMethodUnits } from "~/modules/production/production.service";

test("the shop floor lists a rework job's serials as its units", async ({
  as,
  client,
  company: f
}) => {
  const stock = await reworkStock(f);
  const { jobId } = await releasedReworkJob(
    as,
    f,
    stock,
    stock.serialItemId,
    "mes",
    [
      { trackedEntityId: stock.serial1, quantity: 1 },
      { trackedEntityId: stock.serial2, quantity: 1 }
    ]
  );
  const method = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", jobId)
    .where("parentMaterialId", "is", null)
    .executeTakeFirstOrThrow();
  const order = (
    await f.db
      .selectFrom("jobReworkUnit")
      .select("trackedEntityId")
      .where("jobId", "=", jobId)
      .orderBy("id")
      .execute()
  ).map((unit) => unit.trackedEntityId!);

  const units = await getTrackedEntitiesByMakeMethodId(
    client,
    method.id,
    f.companyId
  );
  expect(units.error).toBeNull();
  expect(units.data?.map((unit) => unit.id)).toEqual(order);

  // The units are Consumed while the job holds them, and still its units.
  expect(
    await getLiveMakeMethodUnits(f.db, {
      companyId: f.companyId,
      jobMakeMethodId: method.id
    })
  ).toEqual(order);

  const readable = await getTrackedEntitiesByJobMakeMethodIds(
    client,
    [method.id],
    f.companyId
  );
  const names = new Map([
    [stock.serial1, `${f.prefix}-SN-1`],
    [stock.serial2, `${f.prefix}-SN-2`]
  ]);
  expect(readable).toEqual({
    [method.id]: order.map((id) => names.get(id)).join(", ")
  });
});
