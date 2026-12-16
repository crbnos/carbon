// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What `resolveWorkUnit` reads before it decides (`decideWorkUnit`, tested by
// value beside it): the operation, its units in order, what is already
// complete here, and the units on hold, all of one company.

import { childrenConsumedInto } from "@mes/services/operations.service";
import { readUnitHolds } from "@mes/services/unit-hold.server";
import {
  resolveWorkUnit,
  SELECT_UNIT_FIRST
} from "@mes/services/work-unit.server";
import { createClient } from "@supabase/supabase-js";
import { type Company, seed, USER, seedBatch } from "@tests/helpers/company";
import {
  holdUnits,
  raiseIssue,
  raiseIssueOnUnit
} from "@tests/helpers/job-unit-hold";
import { addActivity, mesFloor } from "@tests/helpers/mes-floor";
import { expect, test } from "@tests/helpers/test";

type Client = Parameters<typeof resolveWorkUnit>[0]["client"];
type Resolve = Partial<Parameters<typeof resolveWorkUnit>[0]>;

/** `resolveWorkUnit` for the fixture's operation, unless told otherwise. */
const resolver =
  (client: Client, company: Company, operationId: string) => (args: Resolve) =>
    resolveWorkUnit({
      client,
      companyId: company.companyId,
      operationId,
      mode: "require",
      ...args
    });

async function setIssueStatus(
  company: Company,
  issueId: string,
  status: "Closed" | "In Progress"
) {
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("nonConformance")
      .set({ status })
      .where("id", "=", issueId)
      .execute();
  });
}

test("a unit with an open issue is refused until the issue closes or the company stops holding", async ({
  client,
  company
}) => {
  const { operationId, unit } = await mesFloor(company);
  const resolve = resolver(client, company, operationId);
  const issueId = await raiseIssue(company, 2);
  const held = {
    kind: "refuse",
    pickUnit: true,
    message: "This unit is on hold for issue NCR-2"
  };
  const worked = { kind: "unit", unitId: unit(2) };

  expect(await resolve({ requestedUnitId: unit(2) })).toMatchObject(worked);
  await holdUnits(company, true);
  expect(await resolve({ requestedUnitId: unit(2) })).toEqual(held);
  expect(await resolve({ requestedUnitId: unit(1) })).toMatchObject({
    kind: "unit",
    unitId: unit(1)
  });
  // A quality issue or a correction still names it.
  expect(
    await resolve({ requestedUnitId: unit(2), mode: "member" })
  ).toMatchObject(worked);
  await setIssueStatus(company, issueId, "Closed");
  expect(await resolve({ requestedUnitId: unit(2) })).toMatchObject(worked);
});

test("the one unit not on hold is the one left when none is named", async ({
  client,
  company
}) => {
  const { operationId, unit } = await mesFloor(company, { quantity: 2 });
  await holdUnits(company, true);
  await raiseIssue(company, 1);
  expect(
    await resolver(client, company, operationId)({ requestedUnitId: null })
  ).toMatchObject({ kind: "unit", unitId: unit(2), via: "sole" });
});

test("units keep the order they were made in, whatever their serial numbers", async ({
  client,
  company
}) => {
  const { operationId, unit } = await mesFloor(company);
  await seed(company, async (trx) => {
    // An older unit of another make method has no place among them.
    await trx
      .insertInto("trackedEntity")
      .values({
        id: unit(9),
        readableId: "SN-009",
        quantity: 1,
        status: "Available",
        sourceDocument: "Job",
        sourceDocumentId: "another-job",
        itemId: company.assemblyId,
        createdAt: "2020-01-01T00:00:00Z",
        attributes: { "Job Make Method": "another-method" },
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    for (const [number, createdAt] of [
      [3, "2026-01-01T00:00:01Z"],
      [1, "2026-01-01T00:00:02Z"],
      [2, "2026-01-01T00:00:03Z"]
    ] as const) {
      await trx
        .updateTable("trackedEntity")
        .set({ createdAt })
        .where("id", "=", unit(number))
        .execute();
    }
  });
  const resolve = resolver(client, company, operationId);
  const index = async (number: number) => {
    const work = await resolve({ requestedUnitId: unit(number) });
    return work.kind === "unit" ? work.unitIndex : work;
  };
  expect([await index(3), await index(1), await index(2)]).toEqual([0, 1, 2]);
});

test("only an operation of the same make method before it makes an operation later", async ({
  client,
  company,
  otherCompany
}) => {
  const first = await mesFloor(company, { later: false });
  const later = await mesFloor(otherCompany);
  expect(
    await resolver(client, company, first.operationId)({ mode: "advance" })
  ).toMatchObject({ kind: "unit", unitId: first.unit(1), via: "advanced" });
  const atLater = resolver(client, otherCompany, later.operationId);
  expect(await atLater({ mode: "advance" })).toEqual({
    kind: "refuse",
    pickUnit: true,
    message: SELECT_UNIT_FIRST
  });
  // A subassembly that finishes first is another make method.
  await seedBatch(otherCompany, async (trx) => {
    const subassembly = await trx
      .insertInto("jobMakeMethod")
      .values({
        jobId: later.jobId,
        itemId: otherCompany.partId,
        parentMaterialId: later.materialId,
        companyId: otherCompany.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("jobOperation")
      .set({ jobMakeMethodId: subassembly.id })
      .where("jobId", "=", later.jobId)
      .where("id", "!=", later.operationId)
      .execute();
  });
  expect(await atLater({ mode: "advance" })).toMatchObject({
    kind: "unit",
    unitId: later.unit(1)
  });
});

test("a reopened job advances past the serial it received, and not past another job's", async ({
  client,
  company
}) => {
  const { jobId, operationId, unit } = await mesFloor(company, {
    later: false
  });
  const receive = (documentId: string, number: number) => ({
    itemId: company.assemblyId,
    quantity: 1,
    entryType: "Assembly Output" as const,
    documentType: "Job Receipt" as const,
    documentId,
    trackedEntityId: unit(number),
    locationId: company.locationId,
    companyId: company.companyId,
    createdBy: USER
  });
  await seed(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ quantityReceivedToInventory: 1 })
      .where("id", "=", jobId)
      .execute();
    await trx
      .insertInto("job")
      .values({
        id: `${jobId}-2`,
        jobId: "J-other",
        itemId: company.assemblyId,
        quantity: 1,
        quantityReceivedToInventory: 1,
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemLedger")
      .values([receive(jobId, 1), receive(`${jobId}-2`, 2)])
      .execute();
  });
  expect(
    await resolver(client, company, operationId)({ mode: "advance" })
  ).toMatchObject({ kind: "unit", unitId: unit(2), unitIndex: 1 });
});

test("a unit credited only by an older posting is complete here, and Quality may still review it", async ({
  client,
  company
}) => {
  const { operationId, unit } = await mesFloor(company, { later: false });
  const resolve = resolver(client, company, operationId);
  for (const [number, type, at] of [
    [1, "Complete", operationId],
    [2, "Produce", operationId],
    // Neither of these completes unit 3 here.
    [3, "Produce", "another-operation"],
    [3, "Unconsume", operationId]
  ] as const) {
    await addActivity(company, {
      type,
      operationId: at,
      outputs: [unit(number)]
    });
  }
  expect(await resolve({ mode: "advance" })).toMatchObject({
    kind: "unit",
    unitId: unit(3)
  });
  expect(await resolve({ requestedUnitId: unit(2) })).toMatchObject({
    kind: "refuse"
  });
  expect(
    await resolve({ requestedUnitId: unit(2), mode: "member" })
  ).toMatchObject({ kind: "unit", unitId: unit(2) });
});

test("a rework works only the units in its scope", async ({
  client,
  company,
  db
}) => {
  const { jobId, operationId, unit } = await mesFloor(company);
  const prior = await db
    .selectFrom("jobOperation")
    .select("id")
    .where("jobId", "=", jobId)
    .where("id", "!=", operationId)
    .executeTakeFirstOrThrow();
  const scope = (jobOperationId: string, number: number) => ({
    jobOperationId,
    trackedEntityId: unit(number),
    companyId: company.companyId,
    createdBy: USER
  });
  await seed(company, async (trx) => {
    await trx
      .insertInto("jobOperationTrackedEntity")
      .values([scope(operationId, 3), scope(prior.id, 1)])
      .execute();
  });
  const resolve = resolver(client, company, operationId);
  expect(await resolve({ mode: "advance" })).toMatchObject({
    kind: "unit",
    unitId: unit(3),
    unitIndex: 2
  });
  expect(await resolve({ requestedUnitId: unit(1) })).toMatchObject({
    kind: "refuse"
  });
});

test("a named unit past the first 1000 of a large job is found", async ({
  client,
  company
}) => {
  const { operationId, makeMethodId, jobId, unit } = await mesFloor(company);
  await seed(company, async (trx) => {
    await trx
      .updateTable("jobOperation")
      .set({ operationQuantity: 1001 })
      .where("id", "=", operationId)
      .execute();
    await trx
      .insertInto("trackedEntity")
      .values(
        Array.from({ length: 998 }, (_, index) => ({
          id: unit(index + 4),
          readableId: `SN-${index + 1004}`,
          quantity: 1,
          status: "Available" as const,
          sourceDocument: "Job",
          sourceDocumentId: jobId,
          itemId: company.assemblyId,
          attributes: { Job: jobId, "Job Make Method": makeMethodId },
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  expect(
    await resolver(
      client,
      company,
      operationId
    )({ requestedUnitId: unit(1001) })
  ).toMatchObject({ kind: "unit", unitId: unit(1001), unitIndex: 1000 });
});

test("another company's operation, units, scope and credits do not count", async ({
  client,
  company,
  otherCompany
}) => {
  const { jobId, operationId, makeMethodId, unit } = await mesFloor(company, {
    later: false
  });
  const resolve = resolver(client, company, operationId);
  const foreignUnit = `${otherCompany.prefix}-foreign`;
  await seed(otherCompany, async (trx) => {
    await trx
      .insertInto("trackedEntity")
      .values({
        id: foreignUnit,
        readableId: "SN-000",
        quantity: 1,
        status: "Available",
        sourceDocument: "Job",
        sourceDocumentId: jobId,
        itemId: otherCompany.assemblyId,
        createdAt: "2020-01-01T00:00:00Z",
        attributes: { Job: jobId, "Job Make Method": makeMethodId },
        companyId: otherCompany.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("jobOperationTrackedEntity")
      .values({
        jobOperationId: operationId,
        trackedEntityId: unit(3),
        companyId: otherCompany.companyId,
        createdBy: USER
      })
      .execute();
  });
  for (const companyId of [
    { output: otherCompany.companyId },
    { activity: otherCompany.companyId }
  ]) {
    await addActivity(company, {
      type: "Produce",
      operationId,
      outputs: [unit(1)],
      companyId
    });
  }

  expect(await resolve({ mode: "advance" })).toMatchObject({
    kind: "unit",
    unitId: unit(1),
    unitIndex: 0
  });
  expect(await resolve({ requestedUnitId: foreignUnit })).toMatchObject({
    kind: "refuse",
    pickUnit: true
  });
  expect(
    await resolve({ companyId: otherCompany.companyId, mode: "advance" })
  ).toEqual({
    kind: "refuse",
    pickUnit: false,
    message: "Job operation not found"
  });
});

test("work is refused, without asking for a unit, when any of its reads fails", async ({
  client,
  company
}) => {
  const { operationId, unit } = await mesFloor(company);
  await holdUnits(company, true);
  const { supabaseUrl, supabaseKey } = client as unknown as {
    supabaseUrl: string;
    supabaseKey: string;
  };
  const read: string[] = [];
  const failing = (table: string | null): Client =>
    createClient(supabaseUrl, supabaseKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: {
        fetch: async (input, init) => {
          const name = new URL(String(input)).pathname.split("/").at(-1)!;
          read.push(name);
          return name === table
            ? Response.json({ message: "down" }, { status: 400 })
            : fetch(input, init);
        }
      }
    });
  const resolve = (table: string | null) =>
    resolver(
      failing(table),
      company,
      operationId
    )({ requestedUnitId: unit(2) });

  expect(await resolve(null)).toMatchObject({ unitId: unit(2) });
  const tables = [...new Set(read)];
  expect(tables).toContain("unitQualityHold");
  for (const table of tables) {
    expect([table, await resolve(table)]).toEqual([
      table,
      {
        kind: "refuse",
        pickUnit: false,
        message: "Could not check this unit. Try again."
      }
    ]);
  }
});

test("each unit's holding issues come oldest first, with what the operator sees", async ({
  client,
  company
}) => {
  const { unit } = await mesFloor(company);
  await holdUnits(company, true);
  // The later number is the older issue.
  const second = await raiseIssueOnUnit(company, unit(1), 1);
  const first = await raiseIssueOnUnit(company, unit(1), 2);
  const started = await raiseIssueOnUnit(company, unit(2), 3);
  await seedBatch(company, async (trx) => {
    for (const [id, createdAt] of [
      [first, "2026-01-01T00:00:00+00:00"],
      [second, "2026-01-02T00:00:00+00:00"],
      [started, "2026-01-03T00:00:00+00:00"]
    ] as const) {
      await trx
        .updateTable("nonConformance")
        .set({ createdAt, description: "Found at final test" })
        .where("id", "=", id)
        .execute();
    }
  });
  await setIssueStatus(company, started, "In Progress");
  // More units than one read names.
  const units = [
    ...Array.from({ length: 250 }, (_, index) => unit(index + 100)),
    unit(1),
    unit(1),
    unit(2)
  ];
  const holds = await readUnitHolds(client, {
    companyId: company.companyId,
    unitIds: units
  });
  expect(holds.error).toBeNull();
  expect(
    Object.entries(holds.data ?? {}).map(([id, issues]) => [
      id,
      issues.map((issue) => issue.readableId)
    ])
  ).toEqual([
    [unit(1), ["NCR-2", "NCR-1"]],
    [unit(2), ["NCR-3"]]
  ]);
  expect(holds.data?.[unit(2)]).toEqual([
    {
      id: started,
      readableId: "NCR-3",
      name: "Cracked housing",
      description: "Found at final test",
      type: "Defect 3",
      status: "In Progress",
      createdAt: "2026-01-03T00:00:00+00:00"
    }
  ]);
});

test("a unit is held only by its own company's issues, and only when that company holds units", async ({
  client,
  company,
  otherCompany
}) => {
  const { unit } = await mesFloor(company);
  await holdUnits(company, true);
  await holdUnits(otherCompany, true);
  await raiseIssueOnUnit(otherCompany, unit(1), 1);
  await raiseIssueOnUnit(company, unit(2), 2);
  const held = async (companyId: string) => {
    const holds = await readUnitHolds(client, {
      companyId,
      unitIds: [unit(1), unit(2)]
    });
    return Object.keys(holds.data ?? {});
  };
  expect(await held(company.companyId)).toEqual([unit(2)]);
  await holdUnits(company, false);
  expect(await held(company.companyId)).toEqual([]);
});

test("a part was consumed into a unit only if its newest consumption says so", async ({
  client,
  company,
  otherCompany
}) => {
  const { unit } = await mesFloor(company, { quantity: 6 });
  const [p, q] = [unit(1), unit(2)];
  const [stays, moved, unconsumed, foreign] = [3, 4, 5, 6].map(unit) as [
    string,
    string,
    string,
    string
  ];
  await addActivity(company, {
    type: "Consume",
    createdAt: "2026-01-01T00:00:00Z",
    inputs: [stays, moved],
    outputs: [p]
  });
  await addActivity(company, {
    type: "Consume",
    createdAt: "2026-01-02T00:00:00Z",
    inputs: [moved],
    outputs: [q]
  });
  await addActivity(company, {
    type: "Unconsume",
    createdAt: "2026-01-03T00:00:00Z",
    inputs: [unconsumed],
    outputs: [p]
  });
  await addActivity(company, {
    type: "Consume",
    inputs: [foreign],
    outputs: [p],
    companyId: { input: otherCompany.companyId }
  });
  const check = async (...childIds: string[]) =>
    (
      await childrenConsumedInto(client, {
        companyId: company.companyId,
        parentTrackedEntityId: p,
        childIds
      })
    ).data;
  expect({
    stays: await check(stays),
    moved: await check(moved),
    oneOfTwo: await check(stays, moved),
    unconsumed: await check(unconsumed),
    neverConsumed: await check(q),
    foreign: await check(foreign)
  }).toEqual({
    stays: true,
    moved: false,
    oneOfTwo: false,
    unconsumed: false,
    neverConsumed: false,
    foreign: false
  });
});
