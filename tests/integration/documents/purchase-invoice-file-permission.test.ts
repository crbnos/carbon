// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A purchase invoice's files go to its bill in Ramp, so Documents alone must
// not be enough to put one there.

import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import { callersOf } from "@tests/helpers/callers";
import { createCompany, USER, unwrap } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  createDocument,
  insertUploadedDocument,
  updateDocument
} from "~/modules/documents/documents.server";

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
});
