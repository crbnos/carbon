// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The company a test works in. `insertCompany` writes what every company has;
// `createCompany` adds the items, locations and partners most tests use, and
// the other builders of this folder add their own domain's rows. Nothing here
// imports a service: every database test imports this file.

import type { Database } from "@carbon/database";
import type { KyselyDatabase } from "@carbon/database/client";
import { datetime } from "@carbon/utils/datetime";
import { endOfMonth } from "@internationalized/date";
import { type Insertable, sql, type Transaction } from "kysely";
import { expect } from "vitest";
import {
  batchedTransaction,
  type Db,
  testId,
  withoutTriggers
} from "./database";
import { systemServiceOf } from "./handles";

export const USER = "system";
export const TIME_ZONE = "America/New_York";

type AccountClass = Database["public"]["Enums"]["glAccountClass"];
type AccountDefault = Insertable<KyselyDatabase["accountDefault"]>;
type Trx = Transaction<KyselyDatabase>;

/** The ids of a company to insert. `account` is one of its accounts' id. */
export function newCompany<Account extends string = string>() {
  const prefix = testId();
  return {
    prefix,
    companyId: `${prefix}-company`,
    groupId: `${prefix}-group`,
    account: (name: Account) => `${prefix}-${name}`
  };
}

type NewCompany<Account extends string = string> = Omit<
  ReturnType<typeof newCompany<Account>>,
  "account"
> & { account?: (name: Account) => string };

/** What a company has beyond its group, its settings and US dollars. */
type Books<Account extends string> = {
  /** Its chart of accounts: each account's class. */
  accounts?: Record<Account, AccountClass>;
  /** The account of each default, by column. A required one not named here is
   *  `otherwise`. */
  defaults?: { otherwise: NoInfer<Account> } & {
    [
      Column in Exclude<keyof AccountDefault, "companyId">
    ]?: NoInfer<Account> | null;
  };
  /** The accounting cutover date: none when omitted. */
  cutover?: string;
  /** An open accounting period with these dates. */
  period?: { startDate: string; endDate: string };
  /** The prefix of each sequence, by table. */
  sequences?: Record<string, string>;
  currencies?: string[];
  /** Its group exists, with its currencies: the company only joins it. */
  joinsGroup?: boolean;
};

/** Writes a company, with its group, inside `seed`. */
export async function insertCompany<Account extends string>(
  trx: Db,
  {
    prefix,
    companyId,
    groupId,
    account = (name) => `${prefix}-${name}`
  }: NewCompany<Account>,
  {
    accounts,
    defaults,
    cutover,
    period,
    sequences = {},
    currencies = ["USD"],
    joinsGroup = false
  }: Books<Account> = {}
) {
  if (!joinsGroup) {
    await trx
      .insertInto("companyGroup")
      .values({ id: groupId, name: prefix, createdBy: USER })
      .execute();
  }
  await trx
    .insertInto("company")
    .values({
      id: companyId,
      name: prefix,
      companyGroupId: groupId,
      baseCurrencyCode: "USD",
      timezone: TIME_ZONE
    })
    .execute();
  if (!joinsGroup) {
    await trx
      .insertInto("currency")
      .values(
        currencies.map((code) => ({
          code,
          decimalPlaces: 2,
          companyGroupId: groupId,
          createdBy: USER
        }))
      )
      .execute();
  }
  // The company's insert made its settings.
  await trx
    .updateTable("companySettings")
    .set({ accountingCutoverDate: cutover ?? null })
    .where("id", "=", companyId)
    .execute();
  const tables = Object.entries(sequences);
  if (tables.length > 0) {
    await trx
      .insertInto("sequence")
      .values(
        tables.map(([table, prefix]) => ({
          table,
          name: table,
          prefix,
          companyId
        }))
      )
      .execute();
  }
  if (accounts) {
    await trx
      .insertInto("account")
      .values(
        Object.entries<AccountClass>(accounts).map(([name, accountClass]) => ({
          id: account(name as Account),
          name,
          class: accountClass,
          incomeBalance:
            accountClass === "Revenue" || accountClass === "Expense"
              ? ("Income Statement" as const)
              : ("Balance Sheet" as const),
          companyGroupId: groupId,
          createdBy: USER
        }))
      )
      .execute();
  }
  if (defaults) {
    const { otherwise, ...named } = defaults;
    await insertAccountDefaults(
      trx,
      companyId,
      account(otherwise),
      Object.fromEntries(
        Object.entries<Account | null | undefined>(named).map(
          ([column, name]) => [column, name ? account(name) : null]
        )
      )
    );
  }
  if (period) {
    await trx
      .insertInto("accountingPeriod")
      .values({
        ...period,
        id: `${prefix}-period`,
        fiscalYear: Number(period.endDate.slice(0, 4)),
        periodNumber: Number(period.startDate.slice(5, 7)),
        status: "Active",
        closeStatus: "Open",
        companyId,
        createdBy: USER
      })
      .execute();
  }
}

/** A company's account defaults: `named` by column, and `otherwise` in every
 *  other column that needs an account. */
export async function insertAccountDefaults(
  db: Db,
  companyId: string,
  otherwise: string,
  named: Partial<Record<keyof AccountDefault, string | null>> = {}
) {
  // The record is a FROM item, built once. Written `(record).*` in the SELECT
  // list, Postgres builds it again for each of its 76 columns.
  await db
    .insertInto("accountDefault")
    .expression(
      sql`SELECT defaults.*
      FROM jsonb_populate_record(NULL::"accountDefault",
        (SELECT jsonb_object_agg(attname, ${otherwise}::text) FROM pg_attribute
          WHERE attrelid = '"accountDefault"'::regclass AND attnum > 0
            AND NOT attisdropped AND attnotnull)
        || ${JSON.stringify({ ...named, companyId })}::jsonb) AS defaults`
    )
    .execute();
}

/** A location's row. */
export const locationOf = (
  { companyId }: { companyId: string },
  id: string,
  name = "Headquarters"
) => ({
  id,
  name,
  addressLine1: "1 Main St",
  city: "Springfield",
  postalCode: "00000",
  timezone: TIME_ZONE,
  companyId,
  createdBy: USER
});

// The interceptors that keep the rows of a company made by onboarding, which a
// test's is not, stay off.
const AS_SETUP = `SET LOCAL "app.sync_in_progress" = 'true'`;

/** Writes rows as a company's setup, each when it is awaited: for a test that
 *  holds a write's locks or expects its error. */
export function seed<T>(
  { db }: { db: Db },
  fn: (trx: Trx) => Promise<T>
): Promise<T> {
  return db.transaction().execute(async (trx) => {
    await sql.raw(AS_SETUP).execute(trx);
    return fn(trx);
  });
}

/** Writes rows as a company's setup in one round trip (`batchedTransaction`):
 *  for a builder, whose rows only need to be there when it returns. */
export function seedBatch<T>(
  { db }: { db: Db },
  fn: (trx: Trx) => Promise<T>
): Promise<T> {
  return batchedTransaction(db, [AS_SETUP], fn);
}

/**
 * An active Email integration, so the company can email documents: without
 * one, an operation that emails a document is refused.
 */
export const withEmail = (company: { db: Db; companyId: string }) =>
  seedBatch(company, (trx) =>
    trx
      .insertInto("companyIntegration")
      .values({
        id: "email",
        companyId: company.companyId,
        active: true,
        metadata: JSON.stringify({
          provider: "resend",
          fromEmail: "billing@example.com"
        })
      })
      .execute()
  );

export const ACCOUNTS = {
  filler: "Asset",
  inventory: "Asset",
  "finished-goods": "Asset",
  wip: "Asset",
  receivables: "Asset",
  bank: "Asset",
  grni: "Liability",
  payables: "Liability",
  "retained-earnings": "Equity",
  sales: "Revenue",
  cogs: "Expense",
  "adjustment-variance": "Expense",
  "sales-discount": "Expense",
  supplies: "Expense",
  scrap: "Expense",
  "labor-absorption": "Expense"
} as const satisfies Record<string, AccountClass>;

export type AccountName = keyof typeof ACCOUNTS;

/** A company with a chart of accounts, account defaults, two locations, a
 *  bought stock part, a made assembly and a service item. It has no
 *  accounting cutover and no accounting period. The labor and overhead
 *  absorption defaults are empty. */
export async function createCompany(db: Db) {
  const company = newCompany<AccountName>();
  const { prefix, companyId, groupId, account } = company;
  const locationId = `${prefix}-location`;
  const otherLocationId = `${prefix}-location-2`;
  const partId = `${prefix}-part`;
  const assemblyId = `${prefix}-assembly`;
  const serviceId = `${prefix}-service`;
  const customerId = `${prefix}-customer`;
  const supplierId = `${prefix}-supplier`;

  await seedBatch({ db }, async (trx) => {
    await insertCompany(trx, company, {
      accounts: ACCOUNTS,
      defaults: {
        otherwise: "filler",
        rawMaterialsAccount: "inventory",
        finishedGoodsAccount: "finished-goods",
        workInProgressAccount: "wip",
        receivablesAccount: "receivables",
        bankCashAccount: "bank",
        goodsReceivedNotInvoicedAccount: "grni",
        payablesAccount: "payables",
        retainedEarningsAccount: "retained-earnings",
        salesAccount: "sales",
        costOfGoodsSoldAccount: "cogs",
        inventoryAdjustmentVarianceAccount: "adjustment-variance",
        salesDiscountAccount: "sales-discount",
        scrapAccount: "scrap"
      },
      sequences: { receipt: "RCV-", shipment: "SHP-", journalEntry: "JE-" }
    });
    await trx
      .insertInto("unitOfMeasure")
      .values({ code: "EA", name: "Each", companyId, createdBy: USER })
      .execute();
    await trx
      .insertInto("location")
      .values([
        locationOf(company, locationId),
        locationOf(company, otherLocationId, "Warehouse")
      ])
      .execute();
    await trx
      .insertInto("item")
      .values([
        {
          id: partId,
          readableId: `${prefix}-PART`,
          name: "Bracket",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId,
          createdBy: USER
        },
        {
          id: assemblyId,
          readableId: `${prefix}-ASSY`,
          name: "Assembly",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Make",
          companyId,
          createdBy: USER
        },
        {
          id: serviceId,
          readableId: `${prefix}-SVC`,
          name: "Installation",
          type: "Service",
          itemTrackingType: "Non-Inventory",
          companyId,
          createdBy: USER
        }
      ])
      .execute();
    // The item insert creates a FIFO itemCost row; give the part a cost.
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO", unitCost: 10 })
      .where("itemId", "=", partId)
      .where("companyId", "=", companyId)
      .execute();
    await trx
      .insertInto("customer")
      .values({ id: customerId, name: `${prefix} customer`, companyId })
      .execute();
    await trx
      .insertInto("supplier")
      .values({ id: supplierId, name: `${prefix} supplier`, companyId })
      .execute();
  });

  const ctx = { db, companyId, userId: USER, companyGroupId: groupId };
  const service = systemServiceOf(ctx, groupId);
  const today = datetime.today(TIME_ZONE);
  // The first day of the current month: on or before today, so a document
  // posted today is on or after the cutover and one dated the day before it
  // is before the cutover.
  const cutover = today.set({ day: 1 });

  return {
    db,
    ctx,
    service,
    today: today.toString(),
    cutoverDate: cutover.toString(),
    beforeCutover: cutover.subtract({ days: 1 }).toString(),
    periodEnd: endOfMonth(today).toString(),
    fiscalYear: today.year,
    periodNumber: today.month,
    prefix,
    companyId,
    groupId,
    locationId,
    otherLocationId,
    partId,
    assemblyId,
    serviceId,
    customerId,
    supplierId,
    account
  };
}

/** The data of a building block's `{ data, error }`, or a service function's
 *  value: throws its error, or fails naming the refusal. */
export function unwrap<R extends { unwrap(): unknown }>(
  result: R
): ReturnType<R["unwrap"]>;
export function unwrap<T>(result: { data: T | null; error: Error | null }): T;
export function unwrap(
  result: { unwrap(): unknown } | { data: unknown; error: Error | null }
): unknown {
  // A service function's Result: better-result's own unwrap, which names the
  // refusal when it fails.
  if ("unwrap" in result) return result.unwrap();
  if (result.error) throw result.error;
  return result.data;
}

/** Gives the company a cutover on the first day of the current month and an
 *  open, active accounting period for the month. Returns the period id. */
export async function stampCutover(
  f: Pick<
    Company,
    | "db"
    | "prefix"
    | "companyId"
    | "cutoverDate"
    | "periodEnd"
    | "fiscalYear"
    | "periodNumber"
  >
): Promise<string> {
  const periodId = `${f.prefix}-period`;
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("companySettings")
      .set({ accountingCutoverDate: f.cutoverDate })
      .where("id", "=", f.companyId)
      .execute();
    await trx
      .insertInto("accountingPeriod")
      .values({
        id: periodId,
        startDate: f.cutoverDate,
        endDate: f.periodEnd,
        fiscalYear: f.fiscalYear,
        periodNumber: f.periodNumber,
        status: "Active",
        closeStatus: "Open",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return periodId;
}

export async function countAccountingPeriods(f: Company): Promise<number> {
  const row = await f.db
    .selectFrom("accountingPeriod")
    .select(sql<number>`count(*)::int`.as("count"))
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

export type JournalRow = {
  id: string;
  status: string;
  accountingPeriodId: string | null;
  sourceType: string | null;
};

/** The journals `action` writes: every journal of the company that did not
 *  exist before it ran. */
export async function newJournals(
  f: Company,
  action: () => Promise<unknown>
): Promise<JournalRow[]> {
  const before = new Set(
    (
      await f.db
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", f.companyId)
        .execute()
    ).map((row) => row.id)
  );
  await action();
  const after = await f.db
    .selectFrom("journal")
    .select(["id", "status", "accountingPeriodId", "sourceType"])
    .where("companyId", "=", f.companyId)
    .orderBy("journalEntryId")
    .execute();
  return after.filter((row) => !before.has(row.id)) as JournalRow[];
}

async function expectLines(f: Company, journals: JournalRow[]) {
  const lines = await f.db
    .selectFrom("journalLine")
    .select("journalId")
    .distinct()
    .where("companyId", "=", f.companyId)
    .where(
      "journalId",
      "in",
      journals.map((journal) => journal.id)
    )
    .execute();
  expect(lines.length).toEqual(journals.length);
}

/** The action wrote at least one journal, every one of `sourceType`,
 *  Provisional, with no period and with lines; the company has no period. */
export async function expectProvisionalJournals(
  f: Company,
  journals: JournalRow[],
  sourceType: string
) {
  expect(journals.length).toBeGreaterThan(0);
  for (const journal of journals) {
    expect(journal).toMatchObject({
      sourceType,
      status: "Provisional",
      accountingPeriodId: null
    });
  }
  await expectLines(f, journals);
  expect(await countAccountingPeriods(f)).toBe(0);
}

/** The action wrote at least one journal, every one of `sourceType`, Posted
 *  in `periodId` and with lines; the posting created no other period. */
export async function expectPostedJournals(
  f: Company,
  journals: JournalRow[],
  sourceType: string,
  periodId: string
) {
  expect(journals.length).toBeGreaterThan(0);
  for (const journal of journals) {
    expect(journal).toMatchObject({
      sourceType,
      status: "Posted",
      accountingPeriodId: periodId
    });
  }
  await expectLines(f, journals);
  expect(await countAccountingPeriods(f)).toBe(1);
}

/** The lines of the given journals, amounts as numbers, ordered by account. */
export async function journalLinesOf(f: Company, journals: JournalRow[]) {
  const lines = await f.db
    .selectFrom("journalLine")
    .select(["accountId", "amount", "accountDefaultRole", "documentType"])
    .where("companyId", "=", f.companyId)
    .where(
      "journalId",
      "in",
      journals.map((journal) => journal.id)
    )
    .orderBy("accountId")
    .orderBy("amount")
    .execute();
  return lines.map((line) => ({ ...line, amount: Number(line.amount) }));
}

/** A job for an assembly, one operation at a work center, and one planned
 *  material: two of the part per assembly. `key` keeps two jobs of one
 *  fixture apart. */
export async function createJob(f: Company, key = "1", quantity = 1) {
  const jobId = `${f.prefix}-job-${key}`;
  const processId = `${f.prefix}-process-${key}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("job")
      .values({
        id: jobId,
        jobId: `J-${key}`,
        itemId: f.assemblyId,
        quantity,
        unitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: `Assemble ${key}`,
        defaultStandardFactor: "Hours/Piece",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  // The job insert creates its top-level make method.
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", jobId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const operation = await f.db
    .insertInto("jobOperation")
    .values({
      jobId,
      jobMakeMethodId: makeMethod.id,
      processId,
      description: "Assemble",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const material = await f.db
    .insertInto("jobMaterial")
    .values({
      jobId,
      jobMakeMethodId: makeMethod.id,
      jobOperationId: operation.id,
      itemId: f.partId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      description: "Bracket",
      quantity: 2,
      estimatedQuantity: 2,
      unitOfMeasureCode: "EA",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { jobId, operationId: operation.id, materialId: material.id };
}

/** A work center at the fixture's location with a labor rate of 60 an
 *  hour and no machine or overhead rate. */
export async function createWorkCenter(f: Company): Promise<string> {
  const workCenter = await f.db
    .insertInto("workCenter")
    .values({
      name: `${f.prefix} bench`,
      laborRate: 60,
      locationId: f.locationId,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return workCenter.id;
}

/** An employee of the company, active unless `active` is false. `employee`
 *  and `employeeType` carry interceptors that need a company made by
 *  onboarding, which a test's is not, so the rows go in with triggers off. */
export async function createEmployee(
  f: Company,
  { active = true }: { active?: boolean } = {}
): Promise<string> {
  const id = `${f.prefix}-${testId()}`;
  await withoutTriggers(f.db, async (trx) => {
    await trx
      .insertInto("user")
      .values({
        id,
        email: `${id}@example.com`,
        firstName: "Test",
        lastName: "Employee"
      })
      .execute();
    await trx
      .insertInto("employeeType")
      .values({ id, name: "Employee", companyId: f.companyId })
      .execute();
    await trx
      .insertInto("employee")
      .values({ id, employeeTypeId: id, companyId: f.companyId, active })
      .execute();
  });
  return id;
}

type Member = {
  id: string;
  employeeTypeId: string;
  active?: boolean;
  email?: string;
  firstName?: string;
  lastName?: string;
  isConsoleOperator?: boolean;
  /** The person's own grants in the company. */
  grants?: Pick<
    Insertable<KyselyDatabase["permission"]>,
    "module" | "page" | "level"
  >[];
};

/** People of `companyId`, each a user, a member and an employee: inside
 *  `withoutTriggers`, as `employee` needs a company made by onboarding. */
export async function insertMembers(
  trx: Db,
  companyId: string,
  members: Member[]
) {
  await trx
    .insertInto("user")
    .values(
      members.map(
        ({
          id,
          email = `${id}@carbon.ms`,
          firstName = "Test",
          lastName = "Member",
          isConsoleOperator = false
        }) => ({ id, email, firstName, lastName, isConsoleOperator })
      )
    )
    .execute();
  await trx
    .insertInto("employee")
    .values(
      members.map(({ id, employeeTypeId, active = true }) => ({
        id,
        companyId,
        employeeTypeId,
        active
      }))
    )
    .execute();
  await trx
    .insertInto("userToCompany")
    .values(
      members.map(({ id }) => ({
        userId: id,
        companyId,
        role: "employee" as const
      }))
    )
    .execute();
  const grants = members.flatMap(({ id, grants = [] }) =>
    grants.map((grant) => ({
      ...grant,
      companyId,
      userId: id,
      createdBy: USER
    }))
  );
  if (grants.length > 0)
    await trx.insertInto("permission").values(grants).execute();
}

export type Company = Awaited<ReturnType<typeof createCompany>>;
