// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Service jobs on rented units, from the MES: the serial lookup finds a sold
// unit or one On Rent for any technician, and New Job opens a job on it, only
// while it is On Rent on the customer's agreement.
import { getSessionFlash } from "@carbon/auth/session.server";
import { loader as serviceUnits } from "@mes/routes/api+/service-units";
import { action as newServiceJob } from "@mes/routes/x+/service.new";
import { USER } from "@tests/helpers/company";
import { createRental, type Rental } from "@tests/helpers/rental";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";

/** Unit 1 On Rent, unit 2 Returned, unit 3 still Pending; labor rates set. */
async function rental(db: Rental["db"]) {
  const f = await createRental(db, { units: 3 });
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
    .updateTable("companySettings")
    .set({ serviceLaborCostRate: 40, serviceLaborBillRate: 90 })
    .where("id", "=", f.companyId)
    .execute();
  await f.db
    .updateTable("rentalAgreementLine")
    .set({ status: "On Rent", deliveredAt: "2026-09-01" })
    .where("id", "=", f.lineIds[0]!)
    .where("companyId", "=", f.companyId)
    .execute();
  await f.db
    .updateTable("rentalAgreementLine")
    .set({
      status: "Returned",
      deliveredAt: "2026-09-01",
      returnedAt: "2026-10-01"
    })
    .where("id", "=", f.lineIds[1]!)
    .where("companyId", "=", f.companyId)
    .execute();
  return f;
}

/** A technician who may create service jobs and open the MES Service
 *  screen, with no customer asset or rental agreement access. */
async function technician(f: Rental) {
  return employeeSession(
    { db: f.db, companyId: f.companyId, groupId: f.ctx.companyGroupId },
    [
      { module: "Service", page: "service.jobs", level: "Create" },
      // The MES Service screen, which its New Job form sits under.
      { module: "Mes", page: "mes.service", level: "View" }
    ]
  );
}

async function serialOf(f: Rental, trackedEntityId: string) {
  const entity = await f.db
    .selectFrom("trackedEntity")
    .select("readableId")
    .where("id", "=", trackedEntityId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return entity.readableId!;
}

async function lookUp(headers: Record<string, string>, serial: string) {
  const url = new URL("http://mes.test/api/service-units");
  url.searchParams.set("serial", serial);
  return serviceUnits({
    request: new Request(url, { headers }),
    params: {},
    context: {}
  } as unknown as Parameters<typeof serviceUnits>[0]);
}

/** Posts New Job: a redirect when it opened, else the toast it shows. */
async function openJob(
  f: Rental,
  headers: Record<string, string>,
  fields: Record<string, string>
) {
  const body = new FormData();
  body.set("customerId", f.customerId);
  body.set("problem", "Leaks oil");
  body.set("workSite", "Customer Site");
  body.set("coverage", "Billable");
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  // The MES session's user context: only the location is read.
  const context = { get: () => ({ locationId: f.locationId }) };
  try {
    const result = await newServiceJob({
      request: new Request("http://mes.test/x/service/new", {
        method: "POST",
        headers,
        body
      }),
      params: {},
      context
    } as unknown as Parameters<typeof newServiceJob>[0]);
    return { opened: false as const, toast: await toast(result) };
  } catch (thrown) {
    if (!(thrown instanceof Response)) throw thrown;
    return { opened: true as const, location: thrown.headers.get("Location") };
  }
}

/** The toast a `data` result's flash cookie carries, or its field errors. */
async function toast(result: unknown) {
  const init = (result as { init?: { headers?: HeadersInit; status?: number } })
    .init;
  const cookie =
    new Headers(init?.headers).get("Set-Cookie")?.split(";")[0] ?? "";
  if (!cookie)
    return { status: init?.status, data: (result as { data?: unknown }).data };
  const flash = await getSessionFlash(
    new Request("http://mes.test", { headers: { Cookie: cookie } })
  );
  return flash?.result.message;
}

test("the serial lookup finds a sold unit or one On Rent without customer asset or rental access", async ({
  db
}) => {
  const f = await rental(db);
  const rented = await serialOf(f, f.trackedEntityIds[0]!);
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
  const { headers } = await technician(f);

  expect(await lookUp(headers, rented)).toMatchObject([
    {
      id: f.lineIds[0],
      assetType: "Rental",
      customerId: f.customerId,
      serialNumber: rented,
      rentalAgreementReadableId: f.agreementReadableId
    }
  ]);
  expect(
    await lookUp(headers, await serialOf(f, f.trackedEntityIds[2]!))
  ).toMatchObject([{ id: sold.id, assetType: "Sale" }]);
  expect(
    await lookUp(headers, await serialOf(f, f.trackedEntityIds[1]!))
  ).toEqual([]);
});

test("a rented unit with no serial of its own is found by its fixed asset's", async ({
  db
}) => {
  const f = await rental(db);
  const serial = await serialOf(f, f.trackedEntityIds[0]!);
  await f.db
    .updateTable("rentalAgreementLine")
    .set({ trackedEntityId: null })
    .where("id", "=", f.lineIds[0]!)
    .where("companyId", "=", f.companyId)
    .execute();

  const { headers } = await technician(f);
  expect(await lookUp(headers, serial)).toMatchObject([
    { id: f.lineIds[0], serialNumber: serial }
  ]);
  expect(await lookUp(headers, f.trackedEntityIds[0]!)).toMatchObject([
    { id: f.lineIds[0] }
  ]);
});

test("New Job on a unit On Rent opens on its rental line, item and serial", async ({
  db
}) => {
  const f = await rental(db);
  const { headers, userId } = await technician(f);

  const result = await openJob(f, headers, {
    rentalAgreementLineId: f.lineIds[0]!
  });

  expect(result.opened).toBe(true);
  const job = await f.db
    .selectFrom("serviceJob")
    .select([
      "status",
      "customerAssetId",
      "rentalAgreementLineId",
      "itemId",
      "trackedEntityId",
      "assignee"
    ])
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(job).toEqual({
    status: "In Progress",
    customerAssetId: null,
    rentalAgreementLineId: f.lineIds[0],
    itemId: f.itemId,
    trackedEntityId: f.trackedEntityIds[0],
    assignee: userId
  });
});

test("New Job refuses a unit not On Rent, on another customer's agreement, or beside a sold unit", async ({
  db
}) => {
  const f = await rental(db);
  const { headers } = await technician(f);
  const otherCustomerId = `${f.customerId}-other`;
  await f.db
    .insertInto("customer")
    .values({
      id: otherCustomerId,
      name: otherCustomerId,
      readableId: otherCustomerId,
      companyId: f.companyId
    })
    .execute();

  for (const lineId of [f.lineIds[1]!, f.lineIds[2]!]) {
    expect(
      await openJob(f, headers, { rentalAgreementLineId: lineId })
    ).toEqual({ opened: false, toast: "Customer or asset not found" });
  }
  expect(
    await openJob(f, headers, {
      customerId: otherCustomerId,
      rentalAgreementLineId: f.lineIds[0]!
    })
  ).toEqual({ opened: false, toast: "Customer or asset not found" });
  expect(
    await openJob(f, headers, {
      rentalAgreementLineId: f.lineIds[0]!,
      customerAssetId: "any-sold-unit"
    })
  ).toMatchObject({
    opened: false,
    toast: {
      status: 422,
      data: {
        fieldErrors: {
          rentalAgreementLineId:
            "A job is on a sold unit or a rented one, not both"
        }
      }
    }
  });

  const jobs = await f.db
    .selectFrom("serviceJob")
    .select("id")
    .where("companyId", "=", f.companyId)
    .execute();
  expect(jobs).toEqual([]);
});
