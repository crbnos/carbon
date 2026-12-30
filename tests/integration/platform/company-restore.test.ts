// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A backup of a company, restored into it and into another company. Storage is
// kept in memory (CI runs none); everything else is the real export and restore.

import { CHANGE_LOGGED_TABLES } from "@carbon/database/realtime-tables";
import { getNextSequence } from "@carbon/database/sequence";
import { createMappingService } from "@carbon/ee/accounting";
import { rebuildDerivedGroups } from "@carbon/jobs/backups";
import {
  buildScopeFilter,
  type Catalog,
  findExportScopeViolationsDetailed,
  getCompanyTableCatalog,
  IN_PLACE_SKIPPED_TABLES,
  isUserScopedIdentityTable,
  READABLE_ID_TABLES,
  readBackup,
  selectExportableTables,
  selectWipeableTables,
  type TableInfo,
  writeBackupManifest
} from "@packages/jobs/src/inngest/functions/tasks/company-backup";
import { loadSubstrateIds } from "@packages/jobs/src/inngest/functions/tasks/company-backup.transforms";
import { buildCompanyBackup } from "@packages/jobs/src/inngest/functions/tasks/company-export";
import { wipeAndLoad } from "@packages/jobs/src/inngest/functions/tasks/company-restore";
import {
  type Company,
  createJob,
  seed,
  stampCutover,
  USER
} from "@tests/helpers/company";
import {
  payInvoice,
  postServiceInvoice,
  receiveFromPurchaseOrder,
  shipSalesOrder,
  stockPart
} from "@tests/helpers/documents";
import { completeJob } from "@tests/helpers/outside-processing";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterAll, beforeAll, vi } from "vitest";

type Client = Parameters<typeof buildCompanyBackup>[0];

/** Storage's objects, by bucket and path. */
const objects = new Map<string, ArrayBuffer>();
beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input)
    );
    const [, path] = pathname.split("/storage/v1/object/");
    if (!path) return network(input, init);
    if (init?.method === "POST") {
      objects.set(path, await new Response(init.body).arrayBuffer());
      return Response.json({ Key: path, Id: path });
    }
    const body = objects.get(path);
    return body
      ? new Response(body)
      : Response.json({ statusCode: "404" }, { status: 400 });
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const typeOf = (f: Company) => `${f.prefix}-type`;

/** The company's groups and memberships, and an employee type, Buyer, with its. */
async function addGroups(f: Company) {
  await rebuildDerivedGroups(f.db, f.companyId, []);
  await f.db
    .insertInto("employeeType")
    .values({ id: typeOf(f), name: "Buyer", companyId: f.companyId })
    .execute();
}

/** Buys, makes, sells and is paid. */
async function trade(f: Company) {
  await addGroups(f);
  // Today's backup includes the company's own numbering and close preferences.
  await f.db
    .insertInto("sequence")
    .values({
      companyId: f.companyId,
      table: "bankReconciliation",
      name: "Reconciliation",
      prefix: "REC-",
      next: 73
    })
    .execute();
  await f.db
    .insertInto("periodCloseTaskDefinition")
    .values({
      companyId: f.companyId,
      name: "Check the bank",
      taskType: "Auto",
      autoCheckKey: "bank-reconciliation-complete",
      isSystem: true,
      active: false,
      createdBy: USER
    })
    .execute();
  await stockPart(f, 20);
  await receiveFromPurchaseOrder(f);
  await shipSalesOrder(f);
  await createJob(f);
  await payInvoice(f, await postServiceInvoice(f));
}

const tablesOf = (catalog: Catalog) =>
  new Map(catalog.tables.map((table) => [table.name, table]));

const isTimestamp = ({ dataType }: TableInfo["columns"][number]) =>
  dataType.startsWith("timestamp");

/** The company's rows of every table that has some: how many, and what their
 *  columns hold. `timestamps` says which columns: those that are timestamps, or
 *  all the others. */
async function contentsOf(
  f: Company,
  catalog: Catalog,
  tables: TableInfo[] = catalog.tables,
  { timestamps = false } = {}
) {
  const byName = tablesOf(catalog);
  const { rows } = await sql<{ name: string; n: number; hash: string }>`
    ${sql.join(
      tables.map((table) => {
        const columns = table.columns
          .filter((column) => isTimestamp(column) === timestamps)
          .map(({ name }) => sql.id("t", name));
        const row = sql`ROW(${sql.join(columns)})::text`;
        return sql`
          SELECT ${sql.lit(table.name)} AS name, count(*)::int AS n,
                 md5(string_agg(${row}, E'\n' ORDER BY ${row})) AS hash
            FROM ${sql.id(table.name)} t
           WHERE ${buildScopeFilter(table, byName, f.companyId, f.groupId)}`;
      }),
      sql` UNION ALL `
    )}`.execute(f.db);
  return Object.fromEntries(
    rows
      .filter(({ n }) => n > 0)
      .map(({ name, n, hash }) => [name, { n, hash }])
  );
}

async function backUp(f: Company, client: Client) {
  const { name, manifest } = await buildCompanyBackup(client, f.db, {
    companyId: f.companyId,
    userId: USER,
    includeStorage: "none"
  });
  await writeBackupManifest(client, f.companyId, name, manifest);
  return readBackup(client, f.companyId, name);
}

const restoreOwn = (
  f: Company,
  catalog: Catalog,
  backup: Awaited<ReturnType<typeof backUp>>
) =>
  wipeAndLoad(f.db, catalog, backup, {
    companyId: f.companyId,
    userId: USER,
    remap: false,
    includeGroup: true,
    targetGroupId: f.groupId
  });

/** Says what a restore tells the app's open lists. */
const CHANGE_LOG = "tableChange";

/** The tables a restore replaces. */
const restorable = (catalog: Catalog) =>
  selectWipeableTables(catalog, { includeGroup: true }).filter(
    ({ name }) => name !== CHANGE_LOG
  );

test("restore puts an untouched zero-cost job back in FIFO at its original receipt time", async ({
  company,
  client
}) => {
  const { db, companyId, assemblyId } = company;
  await stampCutover(company);
  await db
    .updateTable("itemCost")
    .set({ costingMethod: "FIFO", unitCost: 25 })
    .where("companyId", "=", companyId)
    .where("itemId", "=", assemblyId)
    .execute();
  const { jobId } = await createJob(company, "free", 5);
  await db
    .deleteFrom("jobMaterial")
    .where("companyId", "=", companyId)
    .where("jobId", "=", jobId)
    .execute();
  await completeJob(company, jobId, 5);
  const catalog = await getCompanyTableCatalog(db);
  const backup = await backUp(company, client);
  // Older backups contain the physical output but no entry for a zero-cost layer.
  backup.manifest.schemaVersion = "20261230142255";
  backup.data.costLedger = (backup.data.costLedger ?? []).filter(
    (row) => row.documentId !== jobId || row.documentType !== "Job Receipt"
  );
  await restoreOwn(company, catalog, backup);
  // A backup taken after the first repair must keep a single receipt layer.
  await restoreOwn(company, catalog, await backUp(company, client));
  const layers = await db
    .selectFrom("costLedger as cl")
    .innerJoin("itemLedger as il", (join) =>
      join
        .onRef("il.companyId", "=", "cl.companyId")
        .onRef("il.id", "=", "cl.externalDocumentId")
        .onRef("il.createdAt", "=", "cl.createdAt")
        .onRef("il.postingDate", "=", "cl.postingDate")
    )
    .select([
      "cl.itemLedgerType",
      "cl.cost",
      "cl.quantity",
      "cl.remainingQuantity"
    ])
    .where("cl.companyId", "=", companyId)
    .where("cl.documentId", "=", jobId)
    .where("cl.documentType", "=", "Job Receipt")
    .execute();
  expect(layers).toEqual([
    {
      itemLedgerType: "Positive Adjmt.",
      cost: 0,
      quantity: 5,
      remainingQuantity: 5
    }
  ]);
});

test("restoring a backup from before banking adds reconciliation numbering and the close blocker alongside manual checks", async ({
  company,
  client
}) => {
  const { db, companyId } = company;
  await db
    .insertInto("periodCloseTaskDefinition")
    .values({ companyId, name: "Reconcile bank accounts", createdBy: USER })
    .execute();
  const catalog = await getCompanyTableCatalog(db);
  const backup = await backUp(company, client);
  backup.manifest.schemaVersion = "20261224000000";
  await restoreOwn(company, catalog, backup);

  const tasks = await db
    .selectFrom("periodCloseTaskDefinition")
    .selectAll()
    .where("companyId", "=", companyId)
    .execute();
  expect(tasks).toHaveLength(2);
  expect(tasks).toContainEqual(
    expect.objectContaining({
      name: "Reconcile bank accounts",
      taskType: "Manual"
    })
  );
  expect(tasks).toContainEqual(
    expect.objectContaining({
      taskType: "Auto",
      autoCheckKey: "bank-reconciliation-complete",
      required: true,
      severity: "Blocker",
      active: true,
      isSystem: true
    })
  );
  expect(
    await db
      .transaction()
      .execute((trx) => getNextSequence(trx, "bankReconciliation", companyId))
  ).toBe("BR-000001");
});

async function addRegister(source: Company) {
  const { db } = source;
  await db
    .updateTable("account")
    .set({ accountType: "Bank" })
    .where("companyGroupId", "=", source.groupId)
    .where("id", "=", source.account("bank"))
    .execute();
  return db
    .insertInto("bankAccount")
    .values({
      companyId: source.companyId,
      name: "Checking",
      glAccountId: source.account("bank"),
      openingStatementBalance: 50,
      currencyCode: "USD",
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

test("an own restore keeps bank consent but removes feed mappings, checkpoints and reviews", async ({
  company,
  client
}) => {
  const { db, companyId } = company;
  const { id: bankAccountId } = await addRegister(company);
  const integration = "plaid";
  const { id: connectionId } = await db
    .insertInto("bankFeedConnection")
    .values({ companyId, integration, createdBy: USER })
    .returning("id")
    .executeTakeFirstOrThrow();
  const feed = await db
    .insertInto("bankFeed")
    .values({
      companyId,
      bankAccountId,
      connectionId,
      accountRefHash: "account-hash",
      checkpoint: "cursor",
      startDate: "2026-06-01",
      createdBy: USER
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  const review = await db
    .insertInto("bankFeedReview")
    .values({
      companyId,
      feedId: feed.id,
      externalLineHash: "line-hash",
      fingerprint: "change",
      reason: "removed",
      createdBy: USER
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  await createMappingService(db, companyId).linkBatch([
    {
      entityType: "bankFeedConnection",
      entityId: connectionId,
      integration,
      externalId: "item"
    },
    {
      entityType: "bankFeed",
      entityId: feed.id,
      integration,
      externalId: "account"
    }
  ]);
  const catalog = await getCompanyTableCatalog(db);
  const backup = await backUp(company, client);
  expect(backup.manifest.excludedTables).toEqual(
    expect.arrayContaining(["bankFeedConnection", "bankFeed", "bankFeedReview"])
  );
  expect(backup.data.externalIntegrationMapping ?? []).not.toContainEqual(
    expect.objectContaining({ integration })
  );

  // Even an older archive that contains a binding cannot restart the feed.
  backup.data.bankFeed = [feed];
  backup.data.bankFeedReview = [review];
  await restoreOwn(company, catalog, backup);
  const restored = await contentsOf(company, catalog);
  expect(restored.bankAccount?.n).toBe(1);
  expect(restored.bankFeedConnection?.n).toBe(1);
  expect(restored.bankFeed).toBeUndefined();
  expect(restored.bankFeedReview).toBeUndefined();
  expect(
    await db
      .selectFrom("externalIntegrationMapping")
      .select(["entityType", "entityId"])
      .where("companyId", "=", companyId)
      .where("integration", "=", integration)
      .execute()
  ).toEqual([{ entityType: "bankFeedConnection", entityId: connectionId }]);
});

test("a foreign restore refuses bank registers in another base currency before the wipe starts", async ({
  company: source,
  otherCompany: target,
  client
}) => {
  const { db } = source;
  await addRegister(source);
  await seed(target, async (trx) => {
    await sql`SET LOCAL app.base_currency_change = 'true'`.execute(trx);
    await trx
      .updateTable("company")
      .set({ baseCurrencyCode: "CAD" })
      .where("id", "=", target.companyId)
      .execute();
  });
  const catalog = await getCompanyTableCatalog(db);
  const backup = await backUp(source, client);
  const onProgress = vi.fn();
  await expect(
    wipeAndLoad(db, catalog, backup, {
      companyId: target.companyId,
      userId: USER,
      remap: true,
      includeGroup: true,
      targetGroupId: target.groupId,
      substrateIds: await loadSubstrateIds(db, catalog, backup.data),
      onProgress
    })
  ).rejects.toThrow(/bank.*base currency/i);
  expect(onProgress).not.toHaveBeenCalled();
});

test("a restore puts back exactly the company's rows, and leaves its people's access and every other company alone", async ({
  company,
  otherCompany,
  client
}) => {
  const { db, companyId } = company;
  await trade(company);
  await trade(otherCompany);
  const catalog = await getCompanyTableCatalog(db);
  const tables = restorable(catalog);
  const before = await contentsOf(company, catalog, tables);
  // The backup is of something.
  expect(Object.keys(before)).toEqual(
    expect.arrayContaining([
      "account",
      "customer",
      "group",
      "item",
      "itemLedger",
      "job",
      "journalLine",
      "payment",
      "purchaseOrderLine",
      "receiptLine",
      "salesInvoiceLine",
      "shipmentLine"
    ])
  );
  const backup = await backUp(company, client);

  // Changed, removed and added since: stock, a document, a partner's group.
  await stockPart(company, 5);
  await createJob(company, "2");
  await seed(company, async (trx) => {
    await trx
      .updateTable("item")
      .set({ name: "Renamed" })
      .where("companyId", "=", companyId)
      .execute();
    await trx
      .deleteFrom("jobMaterial")
      .where("companyId", "=", companyId)
      .execute();
    await trx
      .deleteFrom("membership")
      .where("memberGroupId", "=", company.customerId)
      .execute();
    await trx
      .updateTable("account")
      .set({ name: "Renamed" })
      .where("id", "=", company.account("sales"))
      .execute();
    await trx
      .insertInto("permission")
      .values({
        module: "Sales",
        page: "sales.quotes",
        level: "View",
        employeeTypeId: typeOf(company),
        companyId,
        createdBy: USER
      })
      .execute();
  });
  const kept = catalog.tables.filter(({ name }) =>
    IN_PLACE_SKIPPED_TABLES.has(name)
  );
  const access = await contentsOf(company, catalog, kept);
  const others = await contentsOf(otherCompany, catalog);
  expect(await contentsOf(company, catalog, tables)).not.toEqual(before);

  await restoreOwn(company, catalog, backup);

  expect(await contentsOf(company, catalog, tables)).toEqual(before);
  expect(await contentsOf(company, catalog, kept)).toEqual(access);
  expect(await contentsOf(otherCompany, catalog)).toEqual(others);

  const told = await db
    .selectFrom("tableChange")
    .select("table")
    .where("companyId", "=", companyId)
    .where("rowId", "is", null)
    .execute();
  expect(new Set(told.map(({ table }) => table))).toEqual(
    new Set(CHANGE_LOGGED_TABLES)
  );
});

test("a restore puts back a timestamp to the microsecond, with a time zone or without", async ({
  company,
  client
}) => {
  const { db, partId, locationId } = company;
  const at = "2026-10-13 09:00:00.123456";
  await sql`UPDATE "item" SET "createdAt" = ${`${at}+00`} WHERE id = ${partId}`.execute(
    db
  );
  await sql`UPDATE "location" SET "createdAt" = ${at} WHERE id = ${locationId}`.execute(
    db
  );
  const catalog = await getCompanyTableCatalog(db);

  await restoreOwn(company, catalog, await backUp(company, client));

  const { rows } = await sql`
    SELECT to_char(i."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') AS zoned,
           to_char(l."createdAt", 'YYYY-MM-DD HH24:MI:SS.US') AS zoneless
      FROM "item" i, "location" l
     WHERE i.id = ${partId} AND l.id = ${locationId}`.execute(db);
  expect(rows).toEqual([{ zoned: at, zoneless: at }]);
});

/** The tables a foreign restore brings in: the source's people are not the
 *  target's, so what is theirs does not come. */
const importable = (catalog: Catalog) =>
  restorable(catalog).filter((table) => !isUserScopedIdentityTable(table));

/** The ids of the company's rows. A part number is one too, and is kept. */
async function idsOf(f: Company, catalog: Catalog) {
  const byName = tablesOf(catalog);
  const tables = importable(catalog).filter(
    ({ name, columns }) =>
      !READABLE_ID_TABLES.has(name) &&
      columns.some(
        (column) =>
          column.name === "id" &&
          !column.isGenerated &&
          ["text", "uuid"].includes(column.dataType)
      )
  );
  const { rows } = await sql<{ id: string }>`
    ${sql.join(
      tables.map(
        (table) => sql`
          SELECT id::text FROM ${sql.id(table.name)}
           WHERE ${buildScopeFilter(table, byName, f.companyId, f.groupId)}`
      ),
      sql` UNION `
    )}`.execute(f.db);
  return [f.companyId, f.groupId, ...rows.map(({ id }) => id)];
}

/** The company's rows of every importable table, as text. */
async function rowsOf(f: Company, catalog: Catalog) {
  const byName = tablesOf(catalog);
  const { rows } = await sql<{ name: string; row: string }>`
    ${sql.join(
      importable(catalog).map(
        (table) => sql`
          SELECT ${sql.lit(table.name)} AS name, t::text AS row
            FROM ${sql.id(table.name)} t
           WHERE ${buildScopeFilter(table, byName, f.companyId, f.groupId)}`
      ),
      sql` UNION ALL `
    )}`.execute(f.db);
  return rows;
}

/** Restores a trading company's backup into another company. */
async function restoreForeign(
  source: Company,
  target: Company,
  client: Client
) {
  await trade(source);
  // What the target held is replaced. Its own Buyer type stays, and takes the
  // source's Buyer group.
  await addGroups(target);
  await stockPart(target, 3);
  const { db } = target;
  const catalog = await getCompanyTableCatalog(db);
  const backup = await backUp(source, client);
  const before = await contentsOf(source, catalog);
  await wipeAndLoad(db, catalog, backup, {
    companyId: target.companyId,
    userId: USER,
    remap: true,
    includeGroup: true,
    targetGroupId: target.groupId,
    substrateIds: await loadSubstrateIds(db, catalog, backup.data)
  });
  return { catalog, before };
}

test("another company's backup comes in under the company's own scope, with its documents linked, and leaves that company alone", async ({
  company: source,
  otherCompany: target,
  client
}) => {
  const { catalog, before } = await restoreForeign(source, target, client);
  const { db } = target;

  const counts = async (f: Company) =>
    Object.fromEntries(
      Object.entries(await contentsOf(f, catalog, importable(catalog))).map(
        ([name, { n }]) => [name, n]
      )
    );
  expect(await counts(target)).toEqual(await counts(source));
  expect(await contentsOf(source, catalog)).toEqual(before);

  const { violations } = await findExportScopeViolationsDetailed(
    db,
    selectExportableTables(catalog).exportable,
    tablesOf(catalog),
    target.companyId,
    target.groupId
  );
  expect(violations).toEqual([]);

  const received = await db
    .selectFrom("purchaseOrderLine")
    .innerJoin(
      "purchaseOrder",
      "purchaseOrder.id",
      "purchaseOrderLine.purchaseOrderId"
    )
    .innerJoin("receiptLine", "receiptLine.lineId", "purchaseOrderLine.id")
    .innerJoin("receipt", "receipt.id", "receiptLine.receiptId")
    .innerJoin("item", "item.id", "receiptLine.itemId")
    .select(["item.name", "purchaseOrder.purchaseOrderId", "receipt.status"])
    .where("receipt.companyId", "=", target.companyId)
    .execute();
  expect(received).toEqual([
    { name: "Bracket", purchaseOrderId: "PO-1", status: "Posted" }
  ]);
});

// A sandbox holds a copy of live data. If a restore turned it live again, the
// daily billing job would email the copied invoices to real customers.
test("a live company's backup restored into a sandbox leaves it a sandbox, with its allowlist", async ({
  company: source,
  otherCompany: target,
  client
}) => {
  const setSandbox = (isSandbox: boolean, sandboxRecipients: string[]) =>
    target.db
      .updateTable("company")
      .set({ isSandbox, sandboxRecipients })
      .where("id", "=", target.companyId)
      .execute();
  await setSandbox(true, ["@example.com"]);
  try {
    await restoreForeign(source, target, client);
    const sandbox = await target.db
      .selectFrom("company")
      .select(["isSandbox", "sandboxRecipients"])
      .where("id", "=", target.companyId)
      .executeTakeFirstOrThrow();
    expect(sandbox).toEqual({
      isSandbox: true,
      sandboxRecipients: ["@example.com"]
    });
  } finally {
    await setSandbox(false, []);
  }
});

// A reference kept in JSON or in text has no foreign key to carry it over.
test("no column of another company's backup, once in, still holds the id of one of its rows", async ({
  company: source,
  otherCompany: target,
  client
}) => {
  const { catalog } = await restoreForeign(source, target, client);

  const sourceIds = await idsOf(source, catalog);
  const held = (await rowsOf(target, catalog)).flatMap(({ name, row }) =>
    sourceIds
      .filter((id) => new RegExp(`(?<![\\w-])${id}(?![\\w-])`).test(row))
      .map((id) => `${name} holds ${id}`)
  );

  expect(held).toEqual([]);
});
