// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A purchase invoice's files go to its bill in Ramp, so Documents alone must
// not be enough to put one there.

import type { Database } from "@carbon/database";
import { getCompanyPrivateBucket } from "@carbon/files";
import type { SupabaseClient } from "@supabase/supabase-js";
import { callersOf, keyCaller } from "@tests/helpers/callers";
import {
  type Company,
  createCompany,
  seedBatch,
  USER,
  unwrap
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { createRampCompany } from "@tests/helpers/ramp";
import { employeeSession } from "@tests/helpers/session";
import { localEnv } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, describe, vi } from "vitest";
import {
  createDocument,
  insertUploadedDocument,
  updateDocument
} from "~/modules/documents/documents.server";
import { createPurchaseInvoice } from "~/modules/invoicing/invoicing.server";
import { action } from "~/routes/x+/documents+/new";

type Grant = Parameters<typeof employeeSession>[1][number];

beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    // The gateway knows the local stack's anonymous key, not the stub the app holds.
    const headers = new Headers(init?.headers);
    if (headers.get("apikey") === "test") {
      headers.set("apikey", localEnv().SUPABASE_ANON_KEY!);
    }
    return network(input, { ...init, headers });
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

/** A signed-in employee in their own group, which a document's access names. */
async function signIn(f: Company, grants: Grant[]) {
  const session = await employeeSession(f, grants);
  const { userId } = session;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("group")
      .values({ id: userId, name: userId, isIdentityGroup: true })
      .execute();
    await trx
      .insertInto("membership")
      .values({ groupId: userId, memberUserId: userId })
      .execute();
  });
  return session;
}

/** The grants of a person who may add and change documents. */
const DOCUMENTS: Grant[] = [
  { module: "Documents", page: "documents", level: "Edit" }
];
const INVOICES = (level: "Create" | "Edit"): Grant => ({
  module: "Invoicing",
  page: "invoicing.purchaseInvoices",
  level
});
const CLERK = { documents: ["create" as const, "update" as const] };
const REFUSED = { error: { category: "forbidden" } };

async function setup(db: Db, client: SupabaseClient<Database>) {
  const f = await createCompany(db);
  const as = callersOf(f, client);
  const path = `${f.companyId}/supplier-interaction/a/invoice.pdf`;
  const on = (sourceDocument: "Purchase Invoice" | "Purchase Order") => ({
    sourceDocument,
    sourceDocumentId: "record-1"
  });
  const groups = { readGroups: [USER], writeGroups: [USER] };
  return { as, path, on, groups };
}

describe("the permission to add a file to a purchase invoice", () => {
  test("refuses a caller who holds only Documents, by either way to add one", async ({
    db,
    client
  }) => {
    const { as, path, on, groups } = await setup(db, client);
    const file = { path, name: "invoice.pdf", size: 1 };
    for (const ctx of [as.employee(CLERK), as.apiKey(CLERK)]) {
      expect(
        await insertUploadedDocument(ctx, {
          ...file,
          ...on("Purchase Invoice")
        })
      ).toMatchObject(REFUSED);
      expect(
        await createDocument(ctx, {
          ...file,
          ...groups,
          ...on("Purchase Invoice")
        })
      ).toMatchObject(REFUSED);
      expect(
        await insertUploadedDocument(ctx, { ...file, ...on("Purchase Order") })
      ).toMatchObject({ status: "ok" });
    }
  });

  test("refuses moving a file to an invoice, or another file under an invoice's document", async ({
    db,
    client
  }) => {
    const { as, path, on, groups } = await setup(db, client);
    const add = async (source: "Purchase Invoice" | "Purchase Order") => {
      const added = await insertUploadedDocument(as.system(), {
        path,
        name: "invoice.pdf",
        size: 1,
        ...on(source)
      });
      return (unwrap(added) as { id: string }).id;
    };
    const clerk = as.employee(CLERK);
    const change = { name: "invoice.pdf", ...groups };
    const ofOrder = await add("Purchase Order");
    const ofInvoice = await add("Purchase Invoice");
    expect(
      await updateDocument(clerk, {
        id: ofOrder,
        ...change,
        ...on("Purchase Invoice")
      })
    ).toMatchObject(REFUSED);
    expect(
      await updateDocument(clerk, { id: ofInvoice, ...change, path })
    ).toMatchObject(REFUSED);
    expect(
      await updateDocument(clerk, { id: ofInvoice, ...change })
    ).toMatchObject({ status: "ok" });
  });

  test("lets a caller who can edit purchase invoices add one", async ({
    db,
    client
  }) => {
    const { as, path, on } = await setup(db, client);
    expect(
      await insertUploadedDocument(
        as.employee({ ...CLERK, "invoicing.purchaseInvoices": ["update"] }),
        { path, name: "invoice.pdf", size: 1, ...on("Purchase Invoice") }
      )
    ).toMatchObject({ status: "ok" });
  });

  test("holds in the upload route of the Files card", async ({
    db,
    client
  }) => {
    const f = await createCompany(db);
    const upload = async (
      grants: typeof DOCUMENTS,
      sourceDocument: "Purchase Invoice" | "Purchase Order"
    ) => {
      const { headers } = await signIn(f, grants);
      const body = new FormData();
      const path = `${f.companyId}/${crypto.randomUUID()}.pdf`;
      const fields = { path, name: "invoice.pdf", size: "1", sourceDocument };
      for (const [name, value] of Object.entries(fields)) {
        body.append(name, value);
      }
      body.append("sourceDocumentId", "record-1");
      const answer: unknown = await action({
        request: new Request("http://localhost/x/documents/new", {
          method: "POST",
          headers,
          body
        }),
        params: {},
        context: {}
      } as never).catch((refusal: unknown) => refusal);
      const added = await client
        .from("document")
        .select("sourceDocument")
        .eq("path", path);
      return {
        added: added.data?.length,
        sentTo: answer instanceof Response && answer.headers.get("Location")
      };
    };
    const accepted = { added: 1, sentTo: false };
    expect(await upload(DOCUMENTS, "Purchase Order")).toEqual(accepted);
    // Where `authorize` sends a caller it refuses. A failed write goes to Documents.
    expect(await upload(DOCUMENTS, "Purchase Invoice")).toEqual({
      added: 0,
      sentTo: "/x"
    });
    expect(
      await upload([...DOCUMENTS, INVOICES("Edit")], "Purchase Invoice")
    ).toEqual(accepted);
  });

  // PostgREST: no operation runs, so the database itself must refuse.
  test.for(["employee", "API key"])(
    "holds for an %s who writes the table directly",
    async (kind, { db }) => {
      const f = await createCompany(db);
      const callerWith = async (level?: "Edit") => {
        const grants = [...DOCUMENTS, ...(level ? [INVOICES(level)] : [])];
        if (kind === "employee") {
          const { client, userId } = await signIn(f, grants);
          return { client, userId };
        }
        const pages = grants.map(({ page, level }) => [page, level]);
        return {
          client: await keyCaller(f, Object.fromEntries(pages)),
          userId: USER
        };
      };
      const row = (
        userId: string,
        sourceDocument: "Purchase Invoice" | "Purchase Order"
      ) => ({
        path: `${f.companyId}/a/invoice.pdf`,
        name: "invoice.pdf",
        size: 1,
        type: "PDF" as const,
        sourceDocument,
        sourceDocumentId: "record-1",
        readGroups: [userId],
        writeGroups: [userId],
        companyId: f.companyId,
        createdBy: userId
      });

      const clerk = await callerWith();
      const table = clerk.client.from("document");
      const refused = await table.insert(row(clerk.userId, "Purchase Invoice"));
      expect(refused.error?.code).toBe("42501");

      const order = await table
        .insert(row(clerk.userId, "Purchase Order"))
        .select("id")
        .single();
      const moved = await table
        .update({ sourceDocument: "Purchase Invoice" })
        .eq("id", order.data!.id);
      expect(moved.error?.code).toBe("42501");

      const invoice = await db
        .insertInto("document")
        .values(row(clerk.userId, "Purchase Invoice"))
        .returning("id")
        .executeTakeFirstOrThrow();
      for (const change of [
        { path: `${f.companyId}/a/other.pdf` },
        { sourceDocumentId: "record-2" }
      ]) {
        const changed = await table.update(change).eq("id", invoice.id);
        expect(changed.error?.code).toBe("42501");
      }
      const renamed = await table
        .update({ name: "renamed.pdf", active: false })
        .eq("id", invoice.id)
        .select("name");
      expect(renamed.data).toEqual([{ name: "renamed.pdf" }]);

      const editor = await callerWith("Edit");
      const added = await editor.client
        .from("document")
        .insert(row(editor.userId, "Purchase Invoice"));
      expect(added.error).toBeNull();
    }
  );

  // Creating the invoice is enough for the document it was read from.
  test("does not drop the scan of an invoice created by someone who cannot edit one", async ({
    db,
    client
  }) => {
    const f = await createRampCompany(db);
    const session = await signIn(f, [
      ...DOCUMENTS,
      INVOICES("Create"),
      // Owns the supplier interaction every invoice has.
      {
        module: "Purchasing",
        page: "purchasing.purchaseOrders",
        level: "Create"
      }
    ]);
    const scan = `${f.companyId}/extractions/1_scan.pdf`;
    const bucket = getCompanyPrivateBucket(f.companyId);
    await client.storage.createBucket(bucket);
    const stored = await client.storage
      .from(bucket)
      .upload(scan, new Blob(["%PDF"], { type: "application/pdf" }));
    expect(stored.error).toBeNull();

    const created = await createPurchaseInvoice(
      callersOf(f, client).employee(
        { "invoicing.purchaseInvoices": ["create"] },
        { userId: session.userId, caller: session.client }
      ),
      {
        supplierId: f.supplierId,
        locationId: f.locationId,
        currencyCode: "USD",
        exchangeRate: 1,
        documentPath: scan
      }
    );
    const files = await db
      .selectFrom("document")
      .select("name")
      .where("sourceDocument", "=", "Purchase Invoice")
      .where("sourceDocumentId", "=", unwrap(created).id)
      .execute();
    expect(files).toEqual([{ name: "scan.pdf" }]);
  });
});
