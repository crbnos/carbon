// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Production postings against the live database, before and after the
// company's accounting cutover. Before it, each journal is Provisional with no
// accounting period and no period is created; after it, the same posting is
// Posted in the period of the posting date. An empty labor absorption default
// becomes a stand-in line on retained earnings before the cutover and refuses
// the posting after it.

import {
  expectPostedJournals,
  expectProvisionalJournals,
  type Company,
  createJob,
  journalLinesOf,
  newJournals,
  seed,
  stampCutover,
  USER,
  unwrap,
  createWorkCenter
} from "@e2e/helpers/company";
import { fixtureDatabase } from "@e2e/helpers/database";
import { stockPart } from "@e2e/helpers/documents";
import { handlesOf } from "@e2e/helpers/handles";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { postProductionEvent } from "~/modules/production/production.service";
import { postMaintenanceEvent } from "~/modules/resources/resources.service";
import {
  TIME_ENTRY_BEFORE_CUTOVER_ERROR,
  invokePosting
} from "~/modules/shared/shared.service";

/** A completed one-hour labor event on the job's operation. */
async function laborEvent(
  company: Company,
  operationId: string,
  workCenterId: string
): Promise<string> {
  const event = await company.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: operationId,
      type: "Labor",
      startTime: sql<string>`now() - interval '1 hour'`,
      endTime: sql<string>`now()`,
      workCenterId,
      employeeId: USER,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return event.id;
}

/** A maintenance dispatch with one completed one-hour labor entry. */
async function maintenanceDispatch(
  company: Company,
  workCenterId: string,
  key: string
): Promise<string> {
  const dispatch = await company.db
    .insertInto("maintenanceDispatch")
    .values({
      maintenanceDispatchId: `MD-${key}`,
      severity: "Preventive",
      locationId: company.locationId,
      workCenterId,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await company.db
    .insertInto("maintenanceDispatchEvent")
    .values({
      maintenanceDispatchId: dispatch.id,
      employeeId: USER,
      workCenterId,
      startTime: sql<string>`now() - interval '1 hour'`,
      endTime: sql<string>`now()`,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  return dispatch.id;
}

async function setLaborAbsorption(company: Company, accountId: string | null) {
  await company.db
    .updateTable("accountDefault")
    .set({ laborAbsorptionAccount: accountId })
    .where("companyId", "=", company.companyId)
    .execute();
}

test("an operation backflush writes a Provisional journal before the cutover and a Posted one after it", async ({
  company,
  db
}) => {
  await stockPart(company, 10);

  const before = await createJob(company, "1");
  const provisional = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "jobOperation",
          id: before.operationId,
          quantity: 1
        },
        issue
      )
    )
  );
  await expectProvisionalJournals(company, provisional, "Job Consumption");
  const material = await db
    .selectFrom("jobMaterial")
    .select("quantityIssued")
    .where("id", "=", before.materialId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(Number(material.quantityIssued)).toBe(2);

  const periodId = await stampCutover(company);
  const after = await createJob(company, "2");
  const posted = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "jobOperation",
          id: after.operationId,
          quantity: 1
        },
        issue
      )
    )
  );
  await expectPostedJournals(company, posted, "Job Consumption", periodId);
});

test("a production event posts a labor absorption stand-in before the cutover and refuses an empty default after it", async ({
  company
}) => {
  const workCenterId = await createWorkCenter(company);
  const job = await createJob(company, "1");

  // Before the cutover, with no labor absorption default: one hour at 60
  // to WIP, the absorption side on retained earnings naming its role.
  const firstEvent = await laborEvent(company, job.operationId, workCenterId);
  const provisional = await newJournals(company, async () => {
    const result = unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-production-event",
        { productionEventId: firstEvent },
        postProductionEvent
      )
    );
    expect(result).toEqual({ success: true });
  });
  await expectProvisionalJournals(company, provisional, "Production Event");
  expect(await journalLinesOf(company, provisional)).toEqual([
    {
      accountId: company.account("retained-earnings"),
      amount: -60,
      accountDefaultRole: "laborAbsorptionAccount",
      documentType: "Production Event"
    },
    {
      accountId: company.account("wip"),
      amount: 60,
      accountDefaultRole: null,
      documentType: "Production Event"
    }
  ]);

  // After the cutover the empty default refuses the posting.
  const periodId = await stampCutover(company);
  const secondEvent = await laborEvent(company, job.operationId, workCenterId);
  const refused = await newJournals(company, async () => {
    const result = await invokePosting(
      handlesOf(company.ctx),
      "post-production-event",
      {
        productionEventId: secondEvent
      },
      postProductionEvent
    );
    expect(result.error?.message).toBe(
      "Set the Labor & Machine Absorption account in Accounting → Default Accounts."
    );
    expect(result.error?.status).toBe(400);
  });
  expect(refused).toEqual([]);

  // With the default set, the same event posts in the current period.
  await setLaborAbsorption(company, company.account("labor-absorption"));
  const posted = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-production-event",
        { productionEventId: secondEvent },
        postProductionEvent
      )
    )
  );
  await expectPostedJournals(company, posted, "Production Event", periodId);
  expect(await journalLinesOf(company, posted)).toEqual([
    {
      accountId: company.account("labor-absorption"),
      amount: -60,
      accountDefaultRole: null,
      documentType: "Production Event"
    },
    {
      accountId: company.account("wip"),
      amount: 60,
      accountDefaultRole: null,
      documentType: "Production Event"
    }
  ]);
});

test("two posts of one production event at once absorb its cost once", async ({
  company
}) => {
  const workCenterId = await createWorkCenter(company);
  const job = await createJob(company, "1");
  const eventId = await laborEvent(company, job.operationId, workCenterId);

  // The OEE sync posts a sensor event as it ends it while an operation
  // finish posts the same event: the second must not add it again.
  const results: { error: { status: number } | null }[] = [];
  const journals = await newJournals(company, async () => {
    results.push(
      ...(await Promise.all([
        invokePosting(
          handlesOf(company.ctx),
          "post-production-event",
          { productionEventId: eventId },
          postProductionEvent
        ),
        invokePosting(
          handlesOf(company.ctx),
          "post-production-event",
          { productionEventId: eventId },
          postProductionEvent
        )
      ]))
    );
  });

  const wip = (await journalLinesOf(company, journals))
    .filter((line) => line.accountId === company.account("wip"))
    .reduce((sum, line) => sum + line.amount, 0);
  expect(wip).toBe(60);
  for (const result of results) {
    if (result.error) expect(result.error.status).toBe(409);
  }
});

test("two reposts of one edited production event at once adjust it once", async ({
  company,
  db
}) => {
  const workCenterId = await createWorkCenter(company);
  const job = await createJob(company, "1");
  const eventId = await laborEvent(company, job.operationId, workCenterId);
  const posted = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-production-event",
        { productionEventId: eventId },
        postProductionEvent
      )
    )
  );

  // Edited to two hours, then reposted by two callers at once. Both read
  // the same prior lines: the second must not reverse 60 and add 120
  // on top of the first's adjustment.
  await db
    .updateTable("productionEvent")
    .set({ startTime: sql<string>`"endTime" - interval '2 hours'` })
    .where("id", "=", eventId)
    .execute();
  const results: { error: { status: number } | null }[] = [];
  const adjustments = await newJournals(company, async () => {
    results.push(
      ...(await Promise.all([
        invokePosting(
          handlesOf(company.ctx),
          "post-production-event",
          { productionEventId: eventId },
          postProductionEvent
        ),
        invokePosting(
          handlesOf(company.ctx),
          "post-production-event",
          { productionEventId: eventId },
          postProductionEvent
        )
      ]))
    );
  });

  const wip = (await journalLinesOf(company, [...posted, ...adjustments]))
    .filter((line) => line.accountId === company.account("wip"))
    .reduce((sum, line) => sum + line.amount, 0);
  expect(wip).toBe(120);
  for (const result of results) {
    if (result.error) expect(result.error.status).toBe(409);
  }
});

test("a maintenance event posts a labor absorption stand-in before the cutover and refuses an empty default after it", async ({
  company
}) => {
  const workCenterId = await createWorkCenter(company);

  const first = await maintenanceDispatch(company, workCenterId, "1");
  const provisional = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-maintenance-event",
        { maintenanceDispatchIds: [first] },
        postMaintenanceEvent
      )
    )
  );
  await expectProvisionalJournals(company, provisional, "Maintenance Event");
  expect(await journalLinesOf(company, provisional)).toEqual([
    {
      accountId: company.account("filler"),
      amount: 60,
      accountDefaultRole: null,
      documentType: "Maintenance Event"
    },
    {
      accountId: company.account("retained-earnings"),
      amount: -60,
      accountDefaultRole: "laborAbsorptionAccount",
      documentType: "Maintenance Event"
    }
  ]);

  const periodId = await stampCutover(company);
  const second = await maintenanceDispatch(company, workCenterId, "2");
  const refused = await newJournals(company, async () => {
    const result = await invokePosting(
      handlesOf(company.ctx),
      "post-maintenance-event",
      {
        maintenanceDispatchIds: [second]
      },
      postMaintenanceEvent
    );
    expect(result.error?.message).toBe(
      "Set the Labor & Machine Absorption account in Accounting → Default Accounts."
    );
  });
  expect(refused).toEqual([]);

  await setLaborAbsorption(company, company.account("labor-absorption"));
  const posted = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-maintenance-event",
        {
          maintenanceDispatchIds: [second]
        },
        postMaintenanceEvent
      )
    )
  );
  await expectPostedJournals(company, posted, "Maintenance Event", periodId);
});

test("an operation scrap with no scrap account default posts to the variance account before the cutover", async ({
  company,
  db
}) => {
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: null })
    .where("companyId", "=", company.companyId)
    .execute();
  const scrapReason = await db
    .insertInto("scrapReason")
    .values({ name: "Damaged", companyId: company.companyId, createdBy: USER })
    .returning("id")
    .executeTakeFirstOrThrow();
  await stockPart(company, 10);
  const job = await createJob(company, "1");

  // Scrapping one assembly backflushes its two parts into WIP, then
  // relieves their 20 from WIP to the scrap account.
  const journals = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "jobOperationScrap",
          jobOperationId: job.operationId,
          quantity: 1,
          scrapReasonId: scrapReason.id
        },
        issue
      )
    )
  );
  await expectProvisionalJournals(company, journals, "Job Consumption");
  const scrapLines = (await journalLinesOf(company, journals)).filter(
    (line) => line.documentType === "Scrap"
  );
  expect(scrapLines).toEqual([
    {
      accountId: company.account("adjustment-variance"),
      amount: 20,
      accountDefaultRole: null,
      documentType: "Scrap"
    },
    {
      accountId: company.account("wip"),
      amount: -20,
      accountDefaultRole: null,
      documentType: "Scrap"
    }
  ]);
});

/** What the enable does to the journals of `journalIds`, dated before the
 *  cutover: it supersedes them and stamps the cutover. */
async function enableOver(company: Company, journalIds: string[]) {
  await seed({ db: fixtureDatabase(company.db) }, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .updateTable("journal")
      .set({ status: "Superseded" })
      .where("id", "in", journalIds)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  const periodId = await stampCutover(company);
  await setLaborAbsorption(company, company.account("labor-absorption"));
  return periodId;
}

test("a production event posted before the cutover refuses a re-post or a reversal after the enable", async ({
  company,
  db
}) => {
  const workCenterId = await createWorkCenter(company);
  const job = await createJob(company);
  const eventId = await laborEvent(company, job.operationId, workCenterId);
  const provisional = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-production-event",
        { productionEventId: eventId },
        postProductionEvent
      )
    )
  );
  await expectProvisionalJournals(company, provisional, "Production Event");
  await enableOver(
    company,
    provisional.map((journal) => journal.id)
  );

  // The event is edited to two hours. Its superseded journal is not a
  // chain the re-post can reverse, so posting it again would add 120 to a
  // WIP the opening journal already opened with 60.
  await db
    .updateTable("productionEvent")
    .set({ startTime: sql<string>`"endTime" - interval '2 hours'` })
    .where("id", "=", eventId)
    .execute();
  const refused = await newJournals(company, async () => {
    for (const reverse of [false, true]) {
      const result = await invokePosting(
        handlesOf(company.ctx),
        "post-production-event",
        {
          productionEventId: eventId,
          reverse
        },
        postProductionEvent
      );
      expect(result.error).toMatchObject({
        status: 400,
        message: TIME_ENTRY_BEFORE_CUTOVER_ERROR
      });
    }
  });
  expect(refused).toEqual([]);
});

test("a maintenance dispatch posted before the cutover posts only new time after the enable, and refuses an edit of the old", async ({
  company,
  db
}) => {
  const workCenterId = await createWorkCenter(company);
  const dispatchId = await maintenanceDispatch(company, workCenterId, "1");
  const provisional = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-maintenance-event",
        {
          maintenanceDispatchIds: [dispatchId]
        },
        postMaintenanceEvent
      )
    )
  );
  await expectProvisionalJournals(company, provisional, "Maintenance Event");
  const periodId = await enableOver(
    company,
    provisional.map((journal) => journal.id)
  );

  // A reconcile with nothing new posts nothing: the opening journal
  // already holds the hour posted before the cutover.
  const unchanged = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-maintenance-event",
        {
          maintenanceDispatchIds: [dispatchId]
        },
        postMaintenanceEvent
      )
    )
  );
  expect(unchanged).toEqual([]);

  // A second hour after the cutover posts only itself.
  await db
    .insertInto("maintenanceDispatchEvent")
    .values({
      maintenanceDispatchId: dispatchId,
      employeeId: USER,
      workCenterId,
      startTime: sql<string>`now() - interval '1 hour'`,
      endTime: sql<string>`now()`,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  const added = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-maintenance-event",
        {
          maintenanceDispatchIds: [dispatchId]
        },
        postMaintenanceEvent
      )
    )
  );
  await expectPostedJournals(company, added, "Maintenance Event", periodId);
  expect(
    (await journalLinesOf(company, added)).map((line) => Number(line.amount))
  ).toEqual([60, -60]);

  // An edit of the hour posted before the cutover is refused.
  const [oldEntry] = await db
    .selectFrom("maintenanceDispatchEvent")
    .select("id")
    .where("maintenanceDispatchId", "=", dispatchId)
    .orderBy("createdAt")
    .limit(1)
    .execute();
  await db
    .updateTable("maintenanceDispatchEvent")
    .set({ startTime: sql<string>`"endTime" - interval '3 hours'` })
    .where("id", "=", oldEntry!.id)
    .execute();
  const refused = await newJournals(company, async () => {
    const result = await invokePosting(
      handlesOf(company.ctx),
      "post-maintenance-event",
      {
        maintenanceDispatchIds: [dispatchId]
      },
      postMaintenanceEvent
    );
    expect(result.error).toMatchObject({
      status: 400,
      message: TIME_ENTRY_BEFORE_CUTOVER_ERROR
    });
  });
  expect(refused).toEqual([]);
});
