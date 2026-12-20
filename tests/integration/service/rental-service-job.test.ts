// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Service jobs on units out on rent, against the live database: a job takes
// the rental line's unit, only while it is On Rent on the customer's
// agreement, never beside a sold unit, and counts on the customer assets list.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { ValidationRefusal } from "@carbon/database/refusal";
import { unwrap, USER } from "@tests/helpers/company";
import { createRental, type Rental } from "@tests/helpers/rental";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import {
  createServiceJob,
  getCustomerAssets,
  updateServiceJob
} from "~/modules/service/service.server";

async function service(f: Rental) {
  const client = getTestServiceRoleClient();
  if (!client) throw new Error("This test needs the local stack");
  const { companyGroupId } = await f.db
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", f.companyId)
    .executeTakeFirstOrThrow();
  if (!companyGroupId) throw new Error("The rental company has no group");
  return createServiceContext({
    actor: { type: "system", onBehalfOf: "system" },
    company: { id: f.companyId, groupId: companyGroupId },
    caller: client as never,
    system: () => client as never,
    pg: () => f.db,
    kv: () => {
      throw new Error("The operation takes no kv");
    }
  });
}

/** Unit 1 On Rent, unit 2 Returned, unit 3 still Pending. */
async function rental(db: Rental["db"]) {
  const f = await createRental(db, { units: 3 });
  const [onRent, returned] = f.lineIds;
  await f.db
    .insertInto("sequence")
    .values({
      table: "serviceJob",
      name: "serviceJob",
      prefix: "SJ-",
      companyId: f.companyId
    })
    .onConflict((oc) => oc.doNothing())
    .execute();
  await f.db
    .updateTable("rentalAgreementLine")
    .set({ status: "On Rent", deliveredAt: "2026-09-01" })
    .where("id", "=", onRent!)
    .where("companyId", "=", f.companyId)
    .execute();
  await f.db
    .updateTable("rentalAgreementLine")
    .set({
      status: "Returned",
      deliveredAt: "2026-09-01",
      returnedAt: "2026-10-01"
    })
    .where("id", "=", returned!)
    .where("companyId", "=", f.companyId)
    .execute();
  return f;
}

function jobInput(f: Rental, rentalAgreementLineId: string) {
  return {
    customerId: f.customerId,
    locationId: f.locationId,
    workSite: "Customer Site" as const,
    billingMethod: "Time and Materials" as const,
    priority: "Medium" as const,
    rentalAgreementLineId
  };
}

async function otherCustomer(f: Rental) {
  const id = `${f.customerId}-other`;
  await f.db
    .insertInto("customer")
    .values({ id, name: id, readableId: id, companyId: f.companyId })
    .execute();
  return id;
}

test("a job on a unit On Rent takes its rental line, item and serial, and is Billable", async ({
  db
}) => {
  const f = await rental(db);

  const created = await createServiceJob(
    await service(f),
    jobInput(f, f.lineIds[0]!)
  );

  expect(created).toBeOk();
  const job = await f.db
    .selectFrom("serviceJob")
    .select([
      "customerAssetId",
      "rentalAgreementLineId",
      "itemId",
      "trackedEntityId",
      "coverage"
    ])
    .where("id", "=", unwrap(created).id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(job).toEqual({
    customerAssetId: null,
    rentalAgreementLineId: f.lineIds[0],
    itemId: f.itemId,
    trackedEntityId: f.trackedEntityIds[0],
    coverage: "Billable"
  });
});

test("a rental line with no serial of its own takes its fixed asset's", async ({
  db
}) => {
  const f = await rental(db);
  await f.db
    .updateTable("rentalAgreementLine")
    .set({ trackedEntityId: null })
    .where("id", "=", f.lineIds[0]!)
    .where("companyId", "=", f.companyId)
    .execute();

  const created = await createServiceJob(
    await service(f),
    jobInput(f, f.lineIds[0]!)
  );

  expect(created).toBeOk();
  const job = await f.db
    .selectFrom("serviceJob")
    .select("trackedEntityId")
    .where("id", "=", unwrap(created).id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(job.trackedEntityId).toBe(f.trackedEntityIds[0]);
});

test("a Returned or Pending rental line takes no new job", async ({ db }) => {
  const f = await rental(db);
  const ctx = await service(f);

  for (const lineId of [f.lineIds[1]!, f.lineIds[2]!]) {
    expect(await createServiceJob(ctx, jobInput(f, lineId))).toBeRefused({
      message: "The unit is not on rent"
    });
  }
});

test("a unit on another customer's agreement, or of another company, is refused", async ({
  db
}) => {
  const f = await rental(db);
  const other = await rental(db);
  const ctx = await service(f);
  const otherCustomerId = await otherCustomer(f);

  expect(
    await createServiceJob(ctx, {
      ...jobInput(f, f.lineIds[0]!),
      customerId: otherCustomerId
    })
  ).toBeRefused({ message: "The unit belongs to another customer" });
  expect(
    await createServiceJob(ctx, jobInput(f, other.lineIds[0]!))
  ).toBeRefused({ message: "The unit is not on rent" });
});

test("a job is on a sold unit or a rented one, never both", async ({ db }) => {
  const f = await rental(db);
  const sold = await f.db
    .insertInto("customerAsset")
    .values({
      trackedEntityId: f.trackedEntityIds[2]!,
      itemId: f.itemId,
      customerId: f.customerId,
      source: "Manual",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const result = await createServiceJob(await service(f), {
    ...jobInput(f, f.lineIds[0]!),
    customerAssetId: sold.id
  });
  expect(result).toBeRefused(ValidationRefusal);

  await expect(
    f.db
      .insertInto("serviceJob")
      .values({
        serviceJobId: `SJ-${f.companyId}-both`,
        coverage: "Billable",
        billingMethod: "Time and Materials",
        customerId: f.customerId,
        customerAssetId: sold.id,
        rentalAgreementLineId: f.lineIds[0]!,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  ).rejects.toThrow(/serviceJob_one_unit_check/);
});

test("a job on a rented unit keeps its customer, and setting a sold unit clears the rental line", async ({
  db
}) => {
  const f = await rental(db);
  const ctx = await service(f);
  const otherCustomerId = await otherCustomer(f);
  const job = unwrap(await createServiceJob(ctx, jobInput(f, f.lineIds[0]!)));

  expect(
    await updateServiceJob(ctx, {
      ids: [job.id],
      field: "customerId",
      value: otherCustomerId
    })
  ).toBeRefused({
    message:
      "A job from a return or on a customer asset or rental unit keeps its customer."
  });

  const sold = await f.db
    .insertInto("customerAsset")
    .values({
      trackedEntityId: f.trackedEntityIds[2]!,
      itemId: f.itemId,
      customerId: f.customerId,
      source: "Manual",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  expect(
    await updateServiceJob(ctx, {
      ids: [job.id],
      field: "customerAssetId",
      value: sold.id
    })
  ).toBeOk();
  const after = await f.db
    .selectFrom("serviceJob")
    .select(["customerAssetId", "rentalAgreementLineId", "trackedEntityId"])
    .where("id", "=", job.id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(after).toEqual({
    customerAssetId: sold.id,
    rentalAgreementLineId: null,
    trackedEntityId: f.trackedEntityIds[2]
  });
});

test("clearing a rented unit clears the job's item and serial, but not on a job on a sold unit", async ({
  db
}) => {
  const f = await rental(db);
  const ctx = await service(f);
  const rented = unwrap(
    await createServiceJob(ctx, jobInput(f, f.lineIds[0]!))
  );

  expect(
    await updateServiceJob(ctx, {
      ids: [rented.id],
      field: "customerAssetId",
      value: ""
    })
  ).toBeRefused({
    message: "The job is on a rented unit, not a customer asset"
  });
  expect(
    await updateServiceJob(ctx, {
      ids: [rented.id],
      field: "rentalAgreementLineId",
      value: ""
    })
  ).toBeOk();
  const after = await f.db
    .selectFrom("serviceJob")
    .select(["rentalAgreementLineId", "itemId", "trackedEntityId"])
    .where("id", "=", rented.id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(after).toEqual({
    rentalAgreementLineId: null,
    itemId: null,
    trackedEntityId: null
  });
});

test("a rented unit on the customer assets list counts its open service jobs", async ({
  db
}) => {
  const f = await rental(db);
  const ctx = await service(f);
  unwrap(await createServiceJob(ctx, jobInput(f, f.lineIds[0]!)));

  const result = await getCustomerAssets(ctx, {
    customerId: f.customerId,
    assetType: "Rental"
  });

  expect(result).toBeOk();
  expect(
    unwrap(result).rows.map((row) => [row.id, row.openServiceJobs])
  ).toEqual([[f.lineIds[0], 1]]);
});
