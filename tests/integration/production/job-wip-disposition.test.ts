// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { expectOk } from "@carbon/testing/result";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import { systemServiceOf } from "@tests/helpers/handles";
import {
  holdUnits,
  raiseIssueOnUnit,
  serialJob
} from "@tests/helpers/job-unit-hold";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { assignSerialNumbers } from "~/modules/production/production.service";
import {
  createIssueAssociation,
  deleteIssue
} from "~/modules/quality/quality.server";
import {
  closeIssue,
  deleteIssueAssociation,
  linkJobOperationLot
} from "~/modules/quality/quality.service";

/** Puts the unit on a disposition row of the issue, and starts the issue. */
async function addDisposition(
  company: Company,
  issue: string,
  unit: string,
  disposition: "Scrap" | "Return to Supplier" | "Use As Is"
) {
  await seed(company, async (trx) => {
    await trx
      .updateTable("nonConformance")
      .set({ status: "In Progress" })
      .where("id", "=", issue)
      .where("companyId", "=", company.companyId)
      .execute();
    const row = await trx
      .insertInto("nonConformanceItem")
      .values({
        nonConformanceId: issue,
        itemId: company.assemblyId,
        quantity: 1,
        disposition,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("nonConformanceItemTrackedEntity")
      .values({
        nonConformanceId: issue,
        trackedEntityId: unit,
        nonConformanceItemId: row.id,
        quantity: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
}

function close(
  company: Company,
  client: SupabaseClient<Database>,
  nonConformanceId: string
) {
  return closeIssue(client, company.db, {
    nonConformanceId,
    companyId: company.companyId,
    userId: USER
  });
}

async function statusOf(company: Company, unit: string) {
  const row = await company.db
    .selectFrom("trackedEntity")
    .select("status")
    .where("id", "=", unit)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return row.status;
}

async function reject(
  company: Company,
  client: SupabaseClient<Database>,
  unit: string,
  issueNumber: number,
  disposition: "Scrap" | "Return to Supplier"
) {
  const issue = await raiseIssueOnUnit(company, unit, issueNumber);
  await addDisposition(company, issue, unit, disposition);
  expect((await close(company, client, issue)).error).toBeNull();
  expect(await statusOf(company, unit)).toBe("Rejected");
}

/** A received, Rejected serial of the job's item: in stock, so not job WIP. */
async function rejectedStockedSerial(company: Company) {
  await serialJob(company, 1);
  const unit = `${company.prefix}-unit-1`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("itemLedger")
      .values({
        entryType: "Positive Adjmt.",
        itemId: company.assemblyId,
        locationId: company.locationId,
        trackedEntityId: unit,
        quantity: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("trackedEntity")
      .set({ status: "Rejected" })
      .where("id", "=", unit)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  return unit;
}

test("an issue on a serial outside the first page of job output links only that serial", async ({
  client,
  company,
  db
}) => {
  const job = await serialJob(company, 1001);
  const page = await client
    .from("trackedEntity")
    .select("id, quantity")
    .eq("attributes->>Job Make Method", job.makeMethodId)
    .eq("companyId", company.companyId)
    .limit(1000)
    .throwOnError();
  expect(page.data).toHaveLength(1000);
  const paged = new Set(page.data.map((unit) => unit.id));
  const selected = Array.from(
    { length: 1001 },
    (_, n) => `${company.prefix}-unit-${n + 1}`
  ).find((id) => !paged.has(id))!;
  const issue = await raiseIssueOnUnit(company, selected, 1);
  await linkJobOperationLot(operationContext(company, client, USER), {
    nonConformanceId: issue,
    jobOperationId: job.operationId,
    trackedEntityIds: [selected]
  });
  for (const table of [
    "nonConformanceTrackedEntity",
    "nonConformanceItemTrackedEntity"
  ] as const) {
    const links = await db
      .selectFrom(table)
      .select("trackedEntityId")
      .where("companyId", "=", company.companyId)
      .where("nonConformanceId", "=", issue)
      .execute();
    expect(links).toEqual([{ trackedEntityId: selected }]);
  }
});

test("attaching an operation to an existing issue holds all 1,001 output serials", async ({
  client,
  company,
  db
}) => {
  await holdUnits(company, true);
  const job = await serialJob(company, 1001);
  const issue = await raiseIssueOnUnit(company, `${company.prefix}-unit-1`, 1);
  await db
    .deleteFrom("nonConformanceTrackedEntity")
    .where("nonConformanceId", "=", issue)
    .where("companyId", "=", company.companyId)
    .execute();

  const attached = await createIssueAssociation(
    operationContext(company, client, USER),
    {
      nonConformanceId: issue,
      type: "jobOperations",
      id: job.jobId,
      lineId: job.operationId
    }
  );
  expectOk(attached);
  const held = await db
    .selectFrom("unitQualityHold")
    .select("trackedEntityId")
    .where("issueId", "=", issue)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(held).toHaveLength(1001);
  expect(new Set(held.map((row) => row.trackedEntityId))).toEqual(
    new Set(
      Array.from({ length: 1001 }, (_, n) => `${company.prefix}-unit-${n + 1}`)
    )
  );
});

test("an issue naming only a component links the whole operation output for disposition", async ({
  client,
  company,
  db
}) => {
  const job = await serialJob(company, 3);
  const component = await db
    .insertInto("trackedEntity")
    .values({
      itemId: company.partId,
      quantity: 1,
      companyId: company.companyId,
      createdBy: USER,
      sourceDocument: "Item",
      sourceDocumentId: company.partId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const issue = await raiseIssueOnUnit(company, component.id, 1);
  await linkJobOperationLot(operationContext(company, client, USER), {
    nonConformanceId: issue,
    jobOperationId: job.operationId,
    trackedEntityIds: [component.id]
  });
  const links = await db
    .selectFrom("nonConformanceItemTrackedEntity")
    .select("trackedEntityId")
    .where("companyId", "=", company.companyId)
    .where("nonConformanceId", "=", issue)
    .orderBy("trackedEntityId")
    .execute();
  expect(links.map((link) => link.trackedEntityId)).toEqual(
    [1, 2, 3].map((n) => `${company.prefix}-unit-${n}`)
  );
});

test("the last issue to close releases a stocked serial that an earlier close accepted", async ({
  client,
  company
}) => {
  await holdUnits(company, true);
  const unit = await rejectedStockedSerial(company);
  const accepting = await raiseIssueOnUnit(company, unit, 1);
  await addDisposition(company, accepting, unit, "Use As Is");
  const headerOnly = [
    await raiseIssueOnUnit(company, unit, 2),
    await raiseIssueOnUnit(company, unit, 3)
  ];

  // The open issues keep the unit in stock held.
  expect((await close(company, client, accepting)).error).toBeNull();
  expect(await statusOf(company, unit)).toBe("Rejected");
  expect((await close(company, client, headerOnly[0])).error).toBeNull();
  expect(await statusOf(company, unit)).toBe("Rejected");
  // The last one names the unit only at its header and still releases it.
  expect((await close(company, client, headerOnly[1])).error).toBeNull();
  expect(await statusOf(company, unit)).toBe("Available");
});

test("unlinking a stocked serial releases its earlier acceptance only after the last association is gone", async ({
  client,
  company,
  db
}) => {
  await holdUnits(company, true);
  const unit = await rejectedStockedSerial(company);
  const accepting = await raiseIssueOnUnit(company, unit, 1);
  await addDisposition(company, accepting, unit, "Use As Is");
  const other = await raiseIssueOnUnit(company, unit, 2);
  await addDisposition(company, other, unit, "Scrap");
  expect((await close(company, client, accepting)).error).toBeNull();
  expect(await statusOf(company, unit)).toBe("Rejected");
  const ctx = systemServiceOf(company.ctx, company.groupId);
  for (const [type, table, expected] of [
    ["items", "nonConformanceItem", "Rejected"],
    ["trackedEntities", "nonConformanceTrackedEntity", "Available"]
  ] as const) {
    const link = await db
      .selectFrom(table)
      .select("id")
      .where("nonConformanceId", "=", other)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect((await deleteIssueAssociation(ctx, type, link.id)).error).toBeNull();
    expect(await statusOf(company, unit)).toBe(expected);
  }
});

test("deleting the last holding issue releases a stocked serial accepted by an earlier issue", async ({
  client,
  company
}) => {
  await holdUnits(company, true);
  const unit = await rejectedStockedSerial(company);
  const accepting = await raiseIssueOnUnit(company, unit, 1);
  await addDisposition(company, accepting, unit, "Use As Is");
  const holding = await raiseIssueOnUnit(company, unit, 2);

  expect((await close(company, client, accepting)).error).toBeNull();
  expect(await statusOf(company, unit)).toBe("Rejected");
  const deleted = await deleteIssue(operationContext(company, client, USER), {
    nonConformanceId: holding
  });
  expectOk(deleted);
  expect(await statusOf(company, unit)).toBe("Available");
});

test("an issue raised after a serial's release leaves it held when the serial was rejected again", async ({
  client,
  company
}) => {
  await holdUnits(company, true);
  const unit = await rejectedStockedSerial(company);
  const accepting = await raiseIssueOnUnit(company, unit, 1);
  await addDisposition(company, accepting, unit, "Use As Is");
  expect((await close(company, client, accepting)).error).toBeNull();
  expect(await statusOf(company, unit)).toBe("Available");

  // Shipped and returned: the return holds it, not the earlier acceptance.
  await seed(company, async (trx) => {
    await trx
      .insertInto("itemLedger")
      .values(
        [-1, 1].map((quantity) => ({
          entryType:
            quantity < 0
              ? ("Negative Adjmt." as const)
              : ("Positive Adjmt." as const),
          itemId: company.assemblyId,
          locationId: company.locationId,
          trackedEntityId: unit,
          quantity,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .updateTable("trackedEntity")
      .set({ status: "Rejected" })
      .where("id", "=", unit)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  const later = await raiseIssueOnUnit(company, unit, 2);
  expect((await close(company, client, later)).error).toBeNull();
  expect(await statusOf(company, unit)).toBe("Rejected");
});

for (const disposition of ["Scrap", "Return to Supplier"] as const) {
  for (const holdsEnabled of [false, true]) {
    test(`${disposition} on real job WIP and stocked output, holds ${holdsEnabled}`, async ({
      client,
      company,
      db
    }) => {
      await holdUnits(company, holdsEnabled);
      await seed(company, async (trx) => {
        await trx
          .updateTable("item")
          .set({ itemTrackingType: "Serial" })
          .where("id", "=", company.assemblyId)
          .where("companyId", "=", company.companyId)
          .execute();
        await trx
          .insertInto("itemSerialSequence")
          .values({
            itemId: company.assemblyId,
            next: 0,
            size: 3,
            step: 1,
            prefix: "SN-",
            suffix: "",
            serialNumberTiming: "jobCreation",
            companyId: company.companyId,
            createdBy: USER
          })
          .execute();
      });
      const job = await createJob(company, "wip", 2);
      expect(
        await assignSerialNumbers(
          systemServiceOf(company.ctx, company.groupId),
          {
            jobId: job.jobId,
            at: "jobCreation"
          }
        )
      ).toEqual({ assigned: 2 });
      const units = await db
        .selectFrom("trackedEntity")
        .select(["id", "sourceDocument", "sourceDocumentId", "attributes"])
        .where("companyId", "=", company.companyId)
        .where("itemId", "=", company.assemblyId)
        .orderBy("readableId")
        .execute();
      expect(units).toHaveLength(2);
      const [bad, good] = units;
      expect(bad.sourceDocument).toBe("Item");
      await reject(company, client, bad.id, 1, disposition);

      const replacement = await db
        .insertInto("trackedEntity")
        .values({
          sourceDocument: good.sourceDocument,
          sourceDocumentId: good.sourceDocumentId,
          itemId: company.assemblyId,
          attributes: good.attributes,
          readableId: "SN-003",
          status: "Reserved",
          quantity: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await sql`select complete_job_to_inventory(p_job_id := ${job.jobId},
          p_quantity_complete := 2, p_company_id := ${company.companyId}, p_user_id := ${USER})`.execute(
        db
      );
      const movements = () =>
        db
          .selectFrom("itemLedger")
          .select(["trackedEntityId", "quantity"])
          .where("companyId", "=", company.companyId)
          .where("itemId", "=", company.assemblyId)
          .execute();
      const receipts = await movements();
      expect(receipts).toEqual(
        expect.arrayContaining([
          { trackedEntityId: good.id, quantity: 1 },
          { trackedEntityId: replacement.id, quantity: 1 }
        ])
      );
      expect(receipts.filter((row) => row.trackedEntityId === bad.id)).toEqual(
        []
      );
      expect(receipts.reduce((sum, row) => sum + Number(row.quantity), 0)).toBe(
        2
      );

      // The same disposition of a received job serial must relieve its stock once.
      await reject(company, client, good.id, 2, disposition);
      const after = await movements();
      expect(
        after
          .filter((row) => row.trackedEntityId === good.id)
          .map((row) => row.quantity)
          .sort()
      ).toEqual([-1, 1]);
      expect(after.reduce((sum, row) => sum + Number(row.quantity), 0)).toBe(1);
    });
  }
}
