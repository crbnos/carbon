// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Sending a service job's estimate files its PDF before anything changes: a
// send that cannot make the PDF leaves the estimate and the job as they were.

import { PROJECT_TEST_USER as USER } from "@tests/helpers/project";
import { createServiceCompany } from "@tests/helpers/service-job";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sendServiceJobEstimate } from "~/modules/service/service.server";

test("changes nothing when the estimate PDF cannot be made", async ({
  db,
  client
}) => {
  const f = await createServiceCompany(db);
  const { locationId } = await f.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const job = await f.addJob({ locationId });
  await f.db
    .insertInto("serviceJobEstimateLine")
    .values({
      serviceJobId: job.id,
      itemId: f.serviceItemId,
      quantity: 2,
      unitPrice: 95,
      companyId: f.companyId,
      createdBy: USER
    })
    .execute();

  // Without its settings the company has no formats to print with.
  await f.db
    .deleteFrom("companySettings")
    .where("id", "=", f.companyId)
    .execute();
  const result = await sendServiceJobEstimate(
    operationContext(f, client, USER),
    { jobId: job.id, notification: "None" }
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to generate the estimate PDF"
  });
  expect(
    await f.db
      .selectFrom("serviceJob")
      .select(["status", "estimateStatus", "estimateSentAt"])
      .where("id", "=", job.id)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({
    status: "In Progress",
    estimateStatus: null,
    estimateSentAt: null
  });
});
