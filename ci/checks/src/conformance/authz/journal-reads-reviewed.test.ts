// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { journalReadsReviewed } from "./journal-reads-reviewed";

const SERVICE = "apps/erp/app/modules/sales/sales.service.ts";
const LIST = "ci/checks/src/conformance/authz/journal-reads.json";

const find = (
  contents: string,
  reviewed: Parameters<typeof journalReadsReviewed.find>[0]["reviewed"] = {},
  file = SERVICE
) => journalReadsReviewed.find({ files: [{ file, contents }], reviewed });

const reader = (read: string) =>
  `export async function reader(client, db, id) {\n  return ${read};\n}\n`;

// A building block shaped as the app writes one: it reads journal lines with
// the caller's client, and a service function gated on a Sales page calls it.
const unlisted = `export async function getOrderJournalLines(client, companyId, orderId) {
  return client
    .from("journalLines")
    .select("id, accountId, amount")
    .eq("companyId", companyId)
    .eq("documentId", orderId);
}
`;

const readsTwice = `export async function reader(client) {\n  await client.from("journal").select("*");\n  return client.from("journalLine").select("*");\n}\n`;

// A route that gates on Journal Entries itself and reads journals.
const gatedRoute = `export async function loader({ request }) {\n  const { client } = await authorize(request, { "accounting.journalEntries": "View" });\n  return client.from("journal").select("*");\n}\n`;

describe("journal-reads-reviewed", () => {
  it("journal-reads-reviewed flags an unlisted reader of journal records", () => {
    const [violation, ...rest] = find(unlisted);
    expect(rest).toEqual([]);
    expect(violation).toMatchObject({
      file: SERVICE,
      line: 3,
      snippet: 'getOrderJournalLines: from("journalLines")'
    });
    expect(violation?.message).toContain(
      "Permissions.Accounting.JournalEntries"
    );
    expect(violation?.message).toContain(LIST);
  });

  it("passes the same reader once it has a reviewed entry", () => {
    expect(find(unlisted, { [SERVICE]: ["getOrderJournalLines"] })).toEqual([]);
  });

  it("flags a listed function that reads no journal records any more", () => {
    const violations = find(
      `export async function getOrder(client, id) {\n  return client.from("salesOrder").select("*").eq("id", id);\n}\n`,
      { [SERVICE]: ["getOrder"] }
    );
    expect(violations).toMatchObject([
      { file: LIST, snippet: `${SERVICE}: getOrder` }
    ]);
  });

  // The gate is in the function that reads: the person already holds Journal Entries.
  it.each([
    [
      "a service function's permission",
      `export const getEntryLines = defineServiceFn({\n  permission: { "accounting.journalEntries": "View" },\n  handler: async (ctx, id) => ctx.asCaller.supabase.from("journalLine").select("*").eq("journalId", id)\n});\n`
    ],
    ["a route's authorize", gatedRoute],
    [
      "its Permissions entry",
      `export async function loader({ request }) {\n  const { client } = await authorize(request, Permissions.Accounting.JournalEntries.View);\n  return client.from("journalLine").select("*");\n}\n`
    ],
    [
      "the journal-line read gate",
      `export async function loader({ request }) {\n  const { client } = await authorize(request, { "accounting.reporting": "View", ...journalLinesReadGate });\n  return client.from("journalLine").select("*");\n}\n`
    ]
  ])(
    "needs no entry for a read gated on Journal Entries by %s",
    (_name, gated) => {
      expect(find(gated, {}, "apps/erp/app/routes/x+/ledger.tsx")).toEqual([]);
    }
  );

  it("flags a listed function that now gates on Journal Entries", () => {
    expect(find(gatedRoute, { [SERVICE]: ["loader"] })).toMatchObject([
      { file: LIST, snippet: `${SERVICE}: loader` }
    ]);
  });

  it("still flags a read whose function names Journal Entries only in a message", () => {
    const named = `export async function reader(client) {\n  // gated on "accounting.journalEntries": by the caller\n  console.log("needs accounting.journalEntries");\n  return client.from("journal").select("*");\n}\n`;
    expect(find(named).map((v) => v.snippet)).toEqual([
      'reader: from("journal")'
    ]);
  });

  it.each([
    ["an embed", `client.from("payment").select("id, journalLine(amount)")`],
    [
      "an embed through a foreign key",
      `client.from("depreciationRunLine").select("id, journal:journalId(postingDate)")`
    ],
    ["the pivot RPC", `client.rpc("journalDimensionPivotLines", {})`],
    [
      "a Kysely read",
      `db.selectFrom("journalLine as jl").selectAll().execute()`
    ],
    [
      "a Kysely join",
      `db.selectFrom("taxLedger").innerJoin("journal", (j) => j).selectAll().execute()`
    ],
    [
      "a paging helper",
      `fetchAllFromTable(client, "journal", "id, sourceType", (q) => q)`
    ],
    ["raw SQL", 'sql`SELECT jl."amount" FROM "journalLine" jl`.execute(db)'],
    [
      "raw SQL with an optional clause",
      'sql`SELECT 1 FROM "journal" j WHERE j."id" = ${id} ${and}`.execute(db)'
    ],
    [
      "a raw SQL expression",
      'sql`EXISTS (SELECT 1 FROM "journalLine" jl WHERE jl."id" = ${id})`'
    ]
  ])("flags a read through %s", (_name, read) => {
    expect(find(reader(read))).toHaveLength(1);
  });

  it.each([
    [
      "an insert",
      `client.from("journalLine").insert([{ amount: 1 }]).select("id")`
    ],
    [
      "an update",
      `client.from("journal").update({ status: "Posted" }).eq("id", id)`
    ],
    [
      "a count",
      `(client.from("journal") as any).select("id", { count: "exact", head: true })`
    ],
    ["a Kysely write", `db.insertInto("journalLine").values([]).execute()`],
    [
      "a Kysely update that joins",
      `db.updateTable("journal").from("journalLine").set({ status: "Posted" }).execute()`
    ],
    ["a balance RPC", `client.rpc("accountTreeBalancesByCompany", {})`],
    ["a realtime subscription", `useRealtime("journal")`],
    [
      "an UPDATE in raw SQL",
      'sql`UPDATE "journal" SET "status" = 1 FROM "journalLine"`'
    ],
    [
      "raw SQL naming a journal in a string",
      `sql\`SELECT 'FROM "journal"' AS "note" FROM "salesOrder"\``
    ]
  ])("does not count %s as a read", (_name, call) => {
    expect(find(reader(call))).toEqual([]);
  });

  it.each([
    ["a Kysely insert", `await db.insertInto("journal").values({}).execute();`],
    [
      "a supabase update",
      `await client.from("journalLine").update({ amount: 0 }).eq("id", id);`
    ],
    [
      "a raw SQL delete",
      'await sql`DELETE FROM "journalLineDimension"`.execute(db);'
    ],
    [
      "a write that selects rows back",
      `await client.from("journal").update({ description: "x" }).eq("id", id).select("*");`
    ]
  ])(
    "needs no entry for a posting that also writes journals: %s",
    (_name, write) => {
      // A void reads the journal it reverses; the posting's own gate covers it.
      const posting = `export async function voidDocument(client, db, id) {\n  const lines = await db.selectFrom("journalLine").selectAll().execute();\n  ${write}\n  return lines;\n}\n`;
      expect(find(posting)).toEqual([]);
    }
  );

  it("flags a listed posting, which needs no entry", () => {
    const posting = `export async function voidDocument(db) {\n  await db.selectFrom("journal").selectAll().execute();\n  return db.insertInto("journal").values({}).execute();\n}\n`;
    expect(find(posting, { [SERVICE]: ["voidDocument"] })).toMatchObject([
      { file: LIST, snippet: `${SERVICE}: voidDocument` }
    ]);
  });

  // A lock is taken to write the rows (a reversal, a void); it shows them to no one.
  it.each(["forUpdate", "forNoKeyUpdate"])(
    "needs no entry for a read that locks journals with %s",
    (lock) => {
      const locker = `async function lockJournals(trx, ids) {\n  return trx.selectFrom("journal").select(["id", "status"]).where("id", "in", ids).${lock}().execute();\n}\n`;
      expect(find(locker)).toEqual([]);
    }
  );

  // The building block reads; the operations that call it hold the gate.
  const SERVER = "apps/erp/app/modules/sales/sales.server.ts";
  const operation = (name: string, gate: string, body: string) =>
    `export const ${name} = defineServiceFn({\n  permission: ${gate},\n  run: (ctx) => ${body}\n});\n`;
  const withCallers = (...operations: string[]) =>
    journalReadsReviewed.find({
      files: [
        { file: SERVICE, contents: unlisted },
        { file: SERVER, contents: operations.join("") }
      ],
      reviewed: {}
    });

  it("needs no entry for a reader every caller of which gates on Journal Entries", () => {
    expect(
      withCallers(
        operation(
          "getLines",
          "Permissions.Accounting.JournalEntries.View",
          "service.getOrderJournalLines(ctx.client)"
        ),
        operation(
          "getTotals",
          "Permissions.Accounting.JournalEntries.View",
          "sumLines(ctx)"
        ),
        `async function sumLines(ctx) {\n  return service.getOrderJournalLines(ctx.client);\n}\n`
      )
    ).toEqual([]);
  });

  it("flags a reader one of whose callers does not gate on Journal Entries", () => {
    expect(
      withCallers(
        operation(
          "getLines",
          "Permissions.Accounting.JournalEntries.View",
          "service.getOrderJournalLines(ctx.client)"
        ),
        operation(
          "getOrderTotals",
          "Permissions.Sales.SalesOrders.View",
          "service.getOrderJournalLines(ctx.client)"
        )
      ).map((v) => v.snippet)
    ).toEqual(['getOrderJournalLines: from("journalLines")']);
  });

  it("does not count a call to the operation through api as a call to the reader", () => {
    expect(
      withCallers(
        operation(
          "getOrderJournalLines",
          "Permissions.Accounting.JournalEntries.View",
          "service.getOrderJournalLines(ctx.client)"
        ),
        `export async function loader({ request }) {\n  const { api } = await authorize(request, Permissions.Sales.SalesOrders.View);\n  return api.sales.getOrderJournalLines({});\n}\n`
      )
    ).toEqual([]);
  });

  it("keeps a reader whose sibling function writes journals", () => {
    const file = `export async function reader(db) {\n  return db.selectFrom("journal").selectAll().execute();\n}\nexport async function writer(db) {\n  return db.insertInto("journal").values({}).execute();\n}\n`;
    expect(find(file).map((v) => v.snippet)).toEqual([
      'reader: selectFrom("journal")'
    ]);
  });

  it("keys a class method by Class.method", () => {
    const syncer = `export class JournalSyncer {\n  async fetchLocal(db) {\n    return db.selectFrom("journal").selectAll().execute();\n  }\n}\n`;
    expect(find(syncer).map((v) => v.snippet)).toEqual([
      'JournalSyncer.fetchLocal: selectFrom("journal")'
    ]);
  });

  it("keys a route by its export", () => {
    const route = `export async function loader({ request }) {\n  const { client } = await authorize(request, { "invoicing.charges": "View" });\n  return client.from("journal").select("id, journalEntryId");\n}\n`;
    expect(
      find(route, {}, "apps/erp/app/routes/x+/invoicing+/charges.$id.tsx").map(
        (v) => v.snippet
      )
    ).toEqual(['loader: from("journal")']);
  });

  it("reports one violation per function", () => {
    expect(find(readsTwice).map((v) => v.snippet)).toEqual([
      'reader: from("journal")'
    ]);
  });

  it("skips files outside the ERP and ee", () => {
    expect(find(readsTwice, {}, "packages/jobs/src/inngest/reader.ts")).toEqual(
      []
    );
  });
});
