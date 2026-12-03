// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCompanyTimeZone } from "@carbon/database";
import { datetime } from "@carbon/utils/datetime";
import {
  type ServiceCompany,
  createServiceCompany
} from "@tests/helpers/service-job";
import { expect, test } from "@tests/helpers/test";
import { SERVICE_LABOR_COST_RATE_MISSING } from "~/modules/service/service.service";

/** Runs `post-time` and returns the journal it wrote, or null. */
async function postTime(f: ServiceCompany, serviceJobId: string) {
  const posted = await f.postServiceJob({ action: "post-time", serviceJobId });
  expect(posted.error).toBeNull();
  return posted.data?.journalId ?? null;
}

async function jobFor(f: ServiceCompany) {
  const { locationId } = await f.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  return f.addJob({ locationId, coverage: "Billable" });
}

test("a closed entry posts hours × the cost rate, keyed by the entry", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const job = await jobFor(company);
  const entry = await company.addTime(job.id, { hours: 1.5 });

  const journalId = await postTime(company, job.id);
  expect(journalId).not.toBeNull();
  expect(await company.journalLines(journalId as string)).toEqual([
    [company.account("cost-of-service"), 60],
    [company.account("labor-absorption"), -60]
  ]);

  const references = await db
    .selectFrom("journalLine")
    .select(["documentType", "documentId", "documentLineReference"])
    .distinct()
    .where("journalId", "=", journalId as string)
    .execute();
  expect(references).toEqual([
    {
      documentType: "Service Job",
      documentId: job.id,
      documentLineReference: `service-job-time:${entry.id}`
    }
  ]);
  const journal = await db
    .selectFrom("journal")
    .select(["sourceType", "status"])
    .where("id", "=", journalId as string)
    .executeTakeFirstOrThrow();
  expect(journal).toEqual({ sourceType: "Service Job", status: "Posted" });

  // Nothing changed: no second journal.
  expect(await postTime(company, job.id)).toBeNull();
});

test("an edit posts the difference", async ({ db }) => {
  const company = await createServiceCompany(db);
  const job = await jobFor(company);
  const entry = await company.addTime(job.id, { hours: 1.5 });
  await postTime(company, job.id);

  await db
    .updateTable("serviceJobTime")
    .set({ hours: 2 })
    .where("id", "=", entry.id)
    .execute();
  const edited = await postTime(company, job.id);
  expect(await company.journalLines(edited as string)).toEqual([
    [company.account("cost-of-service"), 20],
    [company.account("labor-absorption"), -20]
  ]);
});

test("a deleted entry reverses its cost", async ({ db }) => {
  const company = await createServiceCompany(db);
  const job = await jobFor(company);
  const entry = await company.addTime(job.id, { hours: 2 });
  await postTime(company, job.id);

  await db.deleteFrom("serviceJobTime").where("id", "=", entry.id).execute();
  const removed = await postTime(company, job.id);
  expect(await company.journalLines(removed as string)).toEqual([
    [company.account("labor-absorption"), 80],
    [company.account("cost-of-service"), -80]
  ]);

  // The entry nets to 0 across its journals.
  const net = await db
    .selectFrom("journalLine")
    .select((eb) => eb.fn.sum<number>("amount").as("amount"))
    .where("documentLineReference", "=", `service-job-time:${entry.id}`)
    .where("accountId", "=", company.account("cost-of-service"))
    .executeTakeFirstOrThrow();
  expect(Number(net.amount)).toBe(0);
});

test("a posted entry keeps its rate; a new entry takes the new one", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const job = await jobFor(company);
  const first = await company.addTime(job.id, { hours: 1 });
  await postTime(company, job.id);

  await db
    .updateTable("companySettings")
    .set({ serviceLaborCostRate: 50 })
    .where("id", "=", company.companyId)
    .execute();
  const second = await company.addTime(job.id, { hours: 1 });
  const journalId = await postTime(company, job.id);
  expect(await company.journalLines(journalId as string)).toEqual([
    [company.account("cost-of-service"), 50],
    [company.account("labor-absorption"), -50]
  ]);

  const rates = await db
    .selectFrom("serviceJobTime")
    .select(["id", "unitCost"])
    .where("serviceJobId", "=", job.id)
    .execute();
  const rateOf = (id: string) =>
    Number(rates.find((row) => row.id === id)?.unitCost);
  expect(rateOf(first.id)).toBe(40);
  expect(rateOf(second.id)).toBe(50);
});

test("a running clock posts nothing", async ({ db }) => {
  const company = await createServiceCompany(db);
  const job = await jobFor(company);
  const running = await company.addTime(job.id, { hours: 1, running: true });

  expect(await postTime(company, job.id)).toBeNull();
  const row = await db
    .selectFrom("serviceJobTime")
    .select(["unitCost"])
    .where("id", "=", running.id)
    .executeTakeFirstOrThrow();
  expect(row.unitCost).toBeNull();
});

test("an entry with no cost rate is refused", async ({ db }) => {
  const company = await createServiceCompany(db);
  const job = await jobFor(company);
  await db
    .updateTable("companySettings")
    .set({ serviceLaborCostRate: null })
    .where("id", "=", company.companyId)
    .execute();
  await company.addTime(job.id, { hours: 1 });

  const refused = await company.postServiceJob({
    action: "post-time",
    serviceJobId: job.id
  });
  expect(refused.error?.message).toBe(SERVICE_LABOR_COST_RATE_MISSING);
});

/**
 * Splits the fixture's one open period: January 2025 Open, February 2025 in
 * `february`, and the fixture's period from March 2025 on (it holds today).
 * Returns the two new periods' ids.
 */
async function splitPeriods(
  f: ServiceCompany,
  february: "Open" | "Closed" | "Locked"
) {
  await f.db
    .updateTable("accountingPeriod")
    .set({ startDate: "2025-03-01" })
    .where("id", "=", `${f.prefix}-period`)
    .where("companyId", "=", f.companyId)
    .execute();
  const rows = await f.db
    .insertInto("accountingPeriod")
    .values(
      (
        [
          ["2025-01-01", "2025-01-31", 1, "Open"],
          ["2025-02-01", "2025-02-28", 2, february]
        ] as const
      ).map(([startDate, endDate, periodNumber, closeStatus]) => ({
        startDate,
        endDate,
        fiscalYear: 2025,
        periodNumber,
        status: "Inactive" as const,
        closeStatus,
        companyId: f.companyId,
        createdBy: "system"
      }))
    )
    .returning(["id", "periodNumber"])
    .execute();
  const idOf = (periodNumber: number) =>
    rows.find((row) => row.periodNumber === periodNumber)?.id;
  return { january: idOf(1), february: idOf(2) };
}

/** A closed entry dated `entryDate`. */
async function addTimeOn(
  f: ServiceCompany,
  serviceJobId: string,
  args: { hours: number; entryDate: string }
) {
  const entry = await f.addTime(serviceJobId, { hours: args.hours });
  await f.db
    .updateTable("serviceJobTime")
    .set({ entryDate: args.entryDate })
    .where("id", "=", entry.id)
    .where("companyId", "=", f.companyId)
    .execute();
  return entry;
}

/** The job's time journals, oldest posting date first, with their lines. */
async function timeJournals(f: ServiceCompany, serviceJobId: string) {
  const journals = await f.db
    .selectFrom("journal")
    .select(["id", "postingDate", "accountingPeriodId"])
    .where("companyId", "=", f.companyId)
    .where("id", "in", (eb) =>
      eb
        .selectFrom("journalLine")
        .select("journalId")
        .where("documentType", "=", "Service Job")
        .where("documentId", "=", serviceJobId)
        .where("companyId", "=", f.companyId)
    )
    .orderBy("postingDate")
    .execute();
  return Promise.all(
    journals.map(async (journal) => ({
      ...journal,
      lines: await f.journalLines(journal.id)
    }))
  );
}

async function companyToday(f: ServiceCompany) {
  return datetime.today(await getCompanyTimeZone(f.db, f.companyId)).toString();
}

for (const closeStatus of ["Closed", "Locked"] as const) {
  test(`an entry in a ${closeStatus} period posts on today's date`, async ({
    db
  }) => {
    const company = await createServiceCompany(db);
    await splitPeriods(company, closeStatus);
    const job = await jobFor(company);
    await addTimeOn(company, job.id, { hours: 1, entryDate: "2025-02-15" });

    await postTime(company, job.id);
    const journals = await timeJournals(company, job.id);
    expect(journals).toEqual([
      {
        id: expect.any(String),
        postingDate: await companyToday(company),
        accountingPeriodId: `${company.prefix}-period`,
        lines: [
          [company.account("cost-of-service"), 40],
          [company.account("labor-absorption"), -40]
        ]
      }
    ]);
  });
}

test("entries on two dates post two journals, each balanced on its date", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const periods = await splitPeriods(company, "Open");
  const job = await jobFor(company);
  await addTimeOn(company, job.id, { hours: 1, entryDate: "2025-01-15" });
  await addTimeOn(company, job.id, { hours: 2, entryDate: "2025-02-10" });

  await postTime(company, job.id);
  const journals = await timeJournals(company, job.id);
  expect(
    journals.map((journal) => ({
      postingDate: journal.postingDate,
      accountingPeriodId: journal.accountingPeriodId,
      lines: journal.lines
    }))
  ).toEqual([
    {
      postingDate: "2025-01-15",
      accountingPeriodId: periods.january,
      lines: [
        [company.account("cost-of-service"), 40],
        [company.account("labor-absorption"), -40]
      ]
    },
    {
      postingDate: "2025-02-10",
      accountingPeriodId: periods.february,
      lines: [
        [company.account("cost-of-service"), 80],
        [company.account("labor-absorption"), -80]
      ]
    }
  ]);
  // Both accounts are Expense: a balanced journal sums to 0.
  for (const journal of journals) {
    const sum = journal.lines.reduce(
      (total, [, amount]) => total + Number(amount),
      0
    );
    expect(sum).toBe(0);
  }
});
