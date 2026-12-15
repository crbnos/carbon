// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Files of a purchase invoice on their way to its Ramp bills. Ramp's API and
// the file store are the fakes; the rows are real.

import type { Database } from "@carbon/database";
import {
  createPaymentRequest,
  transitionPaymentRequest
} from "@carbon/database/payment-requests";
import { sendRampAttachments } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-attachment";
import type { SupabaseClient } from "@supabase/supabase-js";
import { USER, seedBatch } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { draftSuppliesInvoice } from "@tests/helpers/documents";
import { createRamp, rampApi } from "@tests/helpers/ramp";
import { expect, test } from "@tests/helpers/test";
import { afterEach, beforeEach, describe, vi } from "vitest";

let api: ReturnType<typeof rampApi>;
beforeEach(() => {
  api = rampApi();
  vi.spyOn(globalThis, "fetch").mockImplementation(api.fetch);
});
afterEach(() => vi.restoreAllMocks());

/** A Ramp company with an Open invoice of 60 USD and no bill yet. */
async function createInvoice(db: Db, client: SupabaseClient<Database>) {
  const f = await createRamp(db, client);
  const { companyId } = f;
  const invoiceId = await draftSuppliesInvoice(f);
  await seedBatch(f, (trx) =>
    trx
      .updateTable("purchaseInvoice")
      .set({ status: "Open" })
      .where("id", "=", invoiceId)
      .execute()
  );
  const missing = new Set<string>();
  const ctx = f.contextOn(f.db);
  return {
    ...f,
    invoiceId,
    /** A request of the invoice whose draft bill Ramp holds. */
    async bill(draftId: string, sentAt?: string) {
      const { request } = await createPaymentRequest(f.db, {
        companyId,
        userId: USER,
        target: { purchaseInvoiceId: invoiceId },
        status: "Ready",
        amount: 25,
        dueDate: "2026-12-15"
      });
      await transitionPaymentRequest(f.db, {
        companyId,
        userId: USER,
        requestId: request.id,
        from: ["Ready"],
        to: "Sent"
      });
      await f.mapping.link("paymentRequest", request.id, "ramp", draftId);
      if (sentAt) {
        await f.db
          .updateTable("externalIntegrationMapping")
          .set({ createdAt: sentAt })
          .where("companyId", "=", companyId)
          .where("entityId", "=", request.id)
          .execute();
      }
      api.drafts.push({ id: draftId, remote_id: request.id });
      return request.id;
    },
    /** A file a person added to the invoice. Returns its document id. */
    async file(
      name: string,
      addedAt?: string,
      source: {
        sourceDocument: "Purchase Invoice" | "Purchase Order";
        sourceDocumentId: string;
      } = {
        sourceDocument: "Purchase Invoice",
        sourceDocumentId: invoiceId
      }
    ) {
      const document = await f.db
        .insertInto("document")
        .values({
          path: `${companyId}/supplier-interaction/${f.prefix}/${name}`,
          name,
          size: 1,
          type: "PDF",
          ...source,
          readGroups: [USER],
          writeGroups: [USER],
          companyId,
          createdBy: USER,
          ...(addedAt ? { createdAt: addedAt } : {})
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return document.id;
    },
    /** The stored file is gone; its document row stays. */
    deleteStored: (name: string) => missing.add(name),
    /** What Sync Activity's Retry and Skip buttons do to a file's row. */
    async press(button: "Retry" | "Skip", documentId: string, draftId: string) {
      const pressedAt = new Date().toISOString();
      await f.db
        .updateTable("accountingSyncOperation")
        .set({
          status: button === "Retry" ? "Pending" : "Skipped",
          updatedAt: pressedAt
        })
        .where("companyId", "=", companyId)
        .where("entityId", "=", `${documentId}:${draftId}`)
        .execute();
      // A run keeps a row pressed in the millisecond it starts in.
      await vi.waitUntil(() => new Date().toISOString() > pressedAt, {
        interval: 1
      });
    },
    send: () =>
      sendRampAttachments(ctx, {
        db: f.db,
        ramp: f.ramp,
        readFile: async (path) =>
          missing.has(path.split("/").pop()!) ? null : new Blob(["%PDF"])
      }),
    /** The company's Sync Activity rows for files. */
    activity: () =>
      f.db
        .selectFrom("accountingSyncOperation")
        .select(["entityId", "status", "errorMessage"])
        .where("companyId", "=", companyId)
        .where("entityType", "=", "attachment")
        .execute()
  };
}

/** Answers an upload to a bill, or lets the fake Ramp take it (null). */
function onUpload(
  answer: (billId: string) => Response | null | Promise<Response | null>
) {
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const billId = String(input).match(/\/([^/]+)\/attachments$/)?.[1];
    return (billId && (await answer(billId))) || api.fetch(input, init);
  });
}

const LONG_AGO = "2026-01-05T12:00:00Z";

describe("sending purchase invoice files to Ramp", () => {
  test("sends a file added after its bill, and sends it once", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a", LONG_AGO);
    await f.send();
    expect(api.attachments).toEqual([]);

    await f.file("invoice.pdf");
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });

    expect(api.attachments).toEqual([
      { billId: "draft-a", type: "INVOICE", name: "invoice.pdf" }
    ]);
  });

  test("waits for the bill of a file added before the invoice was posted", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.file("invoice.pdf", LONG_AGO);
    await f.send();
    expect(api.attachments).toEqual([]);

    await f.bill("draft-a");
    await f.send();
    expect(api.attachments).toHaveLength(1);
  });

  test("gives each bill of the invoice every file, with one invoice document", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    await f.send();
    await f.file("packing-slip.pdf");
    // A second request later: its bill needs the file the first one has.
    await f.bill("draft-b");
    await f.send();
    await f.send();

    expect(
      api.attachments.map((a) => `${a.billId} ${a.type} ${a.name}`).sort()
    ).toEqual([
      "draft-a FILE packing-slip.pdf",
      "draft-a INVOICE invoice.pdf",
      "draft-b FILE packing-slip.pdf",
      "draft-b INVOICE invoice.pdf"
    ]);
  });

  test("sends the invoice as the invoice after a supporting file went first", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("lines.xlsx");
    await f.send();
    await f.file("invoice.pdf");
    await f.send();
    await f.file("packing-slip.pdf");
    await f.send();
    expect(api.attachments.map((a) => `${a.type} ${a.name}`)).toEqual([
      "FILE lines.xlsx",
      "INVOICE invoice.pdf",
      "FILE packing-slip.pdf"
    ]);
  });

  test("sends a replaced file once, as it is stored now", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    // The same name twice: one stored file, two document rows.
    await f.file("invoice.pdf", "2026-12-01T10:00:00Z");
    await f.file("invoice.pdf");
    await f.send();
    await f.send();
    expect(api.attachments).toHaveLength(1);
  });

  test("leaves a file alone when both it and its bill are old", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a", LONG_AGO);
    await f.file("invoice.pdf", LONG_AGO);
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(api.attachments).toEqual([]);
  });

  test("passes over a file deleted from storage", async ({ db, client }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("gone.pdf");
    f.deleteStored("gone.pdf");
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(await f.activity()).toEqual([]);
  });

  test("shows a refused file in Sync Activity, sends the rest, and clears it once sent", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    const refused = await f.file("too-big.pdf", "2026-12-14T10:00:00Z");
    await f.file("invoice.pdf");
    let refusing = true;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const file =
        init?.body instanceof FormData ? (init.body.get("file") as File) : null;
      return refusing && file?.name === "too-big.pdf"
        ? Response.json(
            { error_v2: { message: "File is too large" } },
            { status: 400 }
          )
        : api.fetch(input, init);
    });

    expect(await f.send()).toEqual({ sent: 1, failed: 1 });
    expect(await f.activity()).toEqual([
      {
        entityId: `${refused}:draft-a`,
        status: "Warning",
        errorMessage: expect.stringContaining("File is too large")
      }
    ]);

    refusing = false;
    // Ramp would refuse the same file again, so it waits for a person.
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    await f.press("Retry", refused, "draft-a");
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(await f.activity()).toEqual([]);
  });

  test("tries a file again by itself after Ramp was unavailable", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    let down = true;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) =>
      down && init?.body instanceof FormData
        ? Response.json({}, { status: 503 })
        : api.fetch(input, init)
    );
    expect(await f.send()).toEqual({ sent: 0, failed: 1 });
    down = false;
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(await f.activity()).toEqual([]);
  });

  test("clears a retried file whose draft was discarded in Ramp", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    const documentId = await f.file("invoice.pdf");
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) =>
      init?.body instanceof FormData
        ? Response.json({}, { status: 400 })
        : api.fetch(input, init)
    );
    await f.send();
    api.drafts = [];
    await f.press("Retry", documentId, "draft-a");
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(await f.activity()).toEqual([]);
  });

  test("sends a file someone retried, however old it is", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a", LONG_AGO);
    const documentId = await f.file("invoice.pdf", LONG_AGO);
    await f.db
      .insertInto("accountingSyncOperation")
      .values({
        companyId: f.companyId,
        integration: "ramp",
        entityType: "attachment",
        entityId: `${documentId}:draft-a`,
        direction: "push-to-accounting",
        trigger: "event",
        status: "Pending",
        idempotencyKey: `${f.prefix}-retry`,
        createdBy: USER
      })
      .execute();
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(await f.activity()).toEqual([]);
  });

  test("does not send a refused file again after someone skipped it", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    const documentId = await f.file("invoice.pdf");
    onUpload(() => Response.json({}, { status: 400 }));
    await f.send();
    await f.press("Skip", documentId, "draft-a");
    onUpload(() => null);
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(api.attachments).toEqual([]);
  });

  test("a file one bill refuses still reaches the invoice's other bill", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    onUpload((bill) =>
      bill === "draft-a" ? Response.json({}, { status: 422 }) : null
    );
    await f.send();
    await f.bill("draft-b");
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(api.attachments.map((a) => a.billId)).toEqual(["draft-b"]);
  });

  test("does not blame the file when the Ramp connection was revoked", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    vi.mocked(globalThis.fetch).mockImplementation(async () =>
      Response.json({ error: "invalid_grant" }, { status: 400 })
    );
    expect(await f.send()).toEqual({ sent: 0, failed: 1 });
    onUpload(() => null);
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
  });

  test("a rate limit between two bills keeps the second one's retry", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a", LONG_AGO);
    await f.bill("draft-b", LONG_AGO);
    const documentId = await f.file("invoice.pdf");
    onUpload(() => Response.json({}, { status: 400 }));
    await f.send();
    await f.db
      .updateTable("document")
      .set({ createdAt: LONG_AGO })
      .where("id", "=", documentId)
      .execute();
    await f.press("Retry", documentId, "draft-a");
    await f.press("Retry", documentId, "draft-b");

    onUpload((bill) =>
      bill === "draft-b" ? Response.json({}, { status: 429 }) : null
    );
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    onUpload(() => null);
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(api.attachments.map((a) => a.billId)).toEqual([
      "draft-a",
      "draft-b"
    ]);
  });

  test("a retry pressed while files are being sent waits for the next run", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a", LONG_AGO);
    const refused = await f.file("too-big.pdf");
    onUpload(() => Response.json({}, { status: 413 }));
    await f.send();
    await f.file("invoice.pdf");
    onUpload(async () => {
      await f.press("Retry", refused, "draft-a");
      return null;
    });
    await f.send();
    onUpload(() => null);
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(api.attachments.map((a) => a.name)).toEqual([
      "invoice.pdf",
      "too-big.pdf"
    ]);
  });

  test("repeats an upload whose answer was lost as the same request", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    // Ramp keeps the file, and the connection drops before its answer.
    let taken = false;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const response = await api.fetch(input, init);
      if (init?.body instanceof FormData && !taken) {
        taken = true;
        throw new TypeError("fetch failed");
      }
      return response;
    });
    await f.file("packing-slip.pdf");
    await f.send();
    await f.send();
    // Never a second copy of the invoice, and the slip is not taken for one.
    expect(api.attachments).toEqual([
      { billId: "draft-a", type: "INVOICE", name: "invoice.pdf" },
      { billId: "draft-a", type: "FILE", name: "packing-slip.pdf" }
    ]);
  });

  test("never attaches a file that another record's upload replaced", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.file("invoice.pdf", "2026-12-14T10:00:00Z");
    // The order and its invoices share a folder: this overwrote the file above.
    await f.file("invoice.pdf", undefined, {
      sourceDocument: "Purchase Order",
      sourceDocumentId: "another-record"
    });
    await f.bill("draft-a");
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(api.attachments).toEqual([]);
  });

  test("does not resend a replaced file after its newest row is trashed", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf", "2026-12-14T10:00:00Z");
    const newest = await f.file("invoice.pdf");
    await f.send();
    await f.db
      .updateTable("document")
      .set({ active: false })
      .where("id", "=", newest)
      .execute();
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(api.attachments).toHaveLength(1);
  });

  // The invoice's Files card lists these too: the two share one folder.
  test("leaves a file added on the purchase order off the invoice's bill", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("order.pdf", undefined, {
      sourceDocument: "Purchase Order",
      sourceDocumentId: f.invoiceId
    });
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(api.attachments).toEqual([]);
  });

  test("never sends another company's file", async ({ db, client }) => {
    const mine = await createInvoice(db, client);
    const theirs = await createInvoice(db, client);
    await mine.bill("draft-mine");
    await theirs.bill("draft-theirs");
    await theirs.file("secret.pdf");
    expect(await mine.send()).toEqual({ sent: 0, failed: 0 });
    expect(api.attachments).toEqual([]);
  });
});
