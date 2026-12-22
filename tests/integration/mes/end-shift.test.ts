// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// End shift ends every timer of the operator's, so it takes the timer End's
// gate: Edit on Jobs. The MES screens alone are not enough.

import { action as endShift } from "@mes/routes/x+/end-shift";
import { createJob, seedBatch } from "@tests/helpers/company";
import { callRoute } from "@tests/helpers/route";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";

test("an operator without Edit on Jobs cannot end their shift's timers", async ({
  company
}) => {
  const { headers, userId } = await employeeSession(company, [
    { module: "Mes", page: null, level: "View" },
    { module: "Production", page: "production.jobs", level: "View" }
  ]);
  const { operationId } = await createJob(company);
  const timer = await seedBatch(company, (trx) =>
    trx
      .insertInto("productionEvent")
      .values({
        jobOperationId: operationId,
        type: "Labor",
        startTime: "2026-12-08T08:00:00Z",
        employeeId: userId,
        companyId: company.companyId,
        createdBy: userId
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  );

  const refused = await callRoute(
    endShift,
    new Request("http://mes.test/x/end-shift", { method: "POST", headers })
  ).then(
    () => null,
    (thrown: unknown) => thrown
  );
  if (!(refused instanceof Response)) throw new Error("End shift ran");

  const running = await company.db
    .selectFrom("productionEvent")
    .select("endTime")
    .where("id", "=", timer.id)
    .executeTakeFirstOrThrow();
  expect({
    status: refused.status,
    location: refused.headers.get("Location"),
    endTime: running.endTime
  }).toEqual({ status: 302, location: "/x", endTime: null });
});
