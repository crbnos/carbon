// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Stopping a service job's clock ends each running entry now, on the
// company's day it started. A stop that cannot be written leaves the clock
// running.

import { withRefusedWrites } from "@tests/helpers/database";
import { PROJECT_TEST_USER as USER } from "@tests/helpers/project";
import {
  type ServiceCompany,
  createServiceCompany
} from "@tests/helpers/service-job";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { stopServiceJobClock } from "~/modules/service/service.server";

const clockOf = (f: ServiceCompany, id: string) =>
  f.db
    .selectFrom("serviceJobTime")
    .select([
      "entryDate",
      "endTime",
      "hours",
      sql<string>`EXTRACT(EPOCH FROM ("endTime" - "startTime")) / 3600`.as(
        "elapsedHours"
      )
    ])
    .where("id", "=", id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

test("ends a running clock with the hours since it started, on the day it started", async ({
  db,
  client
}) => {
  const f = await createServiceCompany(db);
  const { locationId } = await f.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const job = await f.addJob({ locationId });
  // Started 2026-10-01 09:00 UTC: 05:00 that day in New York.
  const clock = await f.addTime(job.id, { hours: 0, running: true });

  const result = await stopServiceJobClock(operationContext(f, client, USER), {
    serviceJobId: job.id
  });

  expect(result).toBeOk({ ids: [clock.id], warning: null });
  const stopped = await clockOf(f, clock.id);
  expect(stopped.entryDate).toBe("2026-10-01");
  expect(Number(stopped.hours)).toBeCloseTo(Number(stopped.elapsedHours), 4);
  expect(Number(stopped.hours)).toBeGreaterThan(0);
});

test("leaves the clock running when its stop cannot be written", async ({
  db,
  client
}) => {
  const f = await createServiceCompany(db);
  const { locationId } = await f.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const job = await f.addJob({ locationId });
  const clock = await f.addTime(job.id, { hours: 0, running: true });

  const result = await withRefusedWrites(
    db,
    "serviceJobTime",
    sql`"serviceJobId" = ${sql.lit(job.id)} AND "endTime" IS NOT NULL`,
    () =>
      stopServiceJobClock(operationContext(f, client, USER), {
        serviceJobId: job.id
      })
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to stop the clock"
  });
  const running = await clockOf(f, clock.id);
  expect(running.endTime).toBeNull();
  expect(Number(running.hours)).toBe(0);
});
