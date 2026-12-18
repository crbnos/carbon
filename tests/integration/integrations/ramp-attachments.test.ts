// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Files of a purchase invoice on their way to its Ramp bills, and of a purchase
// order to its Ramp order. Ramp's API and
// the file store are the fakes; the rows are real.

import type { Database } from "@carbon/database";
import {
  createPaymentRequest,
  transitionPaymentRequest
} from "@carbon/database/payment-requests";
import {
  patchRampSettings,
  RAMP_CARD_RECEIPT_ENTITY,
  type RampBill,
  RampProvider,
  type RampSyncFlags
} from "@carbon/ee/ramp.server";
import { sendRampAttachments } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-attachment";
import { resolveSyncProvider } from "@packages/jobs/src/inngest/functions/integrations/sync-provider";
import type { SupabaseClient } from "@supabase/supabase-js";
import { callersOf } from "@tests/helpers/callers";
import { USER, seedBatch, unwrap } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { draftSuppliesInvoice } from "@tests/helpers/documents";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { createRamp, rampApi } from "@tests/helpers/ramp";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, vi } from "vitest";
import { insertUploadedDocument } from "~/modules/documents/documents.server";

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
  const run = ({
    onRead,
    budgetMs,
    provider = new RampProvider(f.ramp, companyId, ctx.metadata)
  }: {
    onRead?: (name: string) => Promise<unknown>;
    budgetMs?: number;
    provider?: RampProvider;
  } = {}) =>
    sendRampAttachments(ctx, {
      db: f.db,
      provider,
      budgetMs,
      readFile: async (path) => {
        const name = path.split("/").pop()!;
        await onRead?.(name);
        return missing.has(name) ? null : new Blob(["%PDF"]);
      }
    });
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
    /** A released order that Ramp holds, with the request behind it. */
    async order(rampId: string, pushedAt?: string) {
      const orderId = `${f.prefix}-${rampId}`;
      await seedBatch(f, async (trx) => {
        const interaction = await trx
          .insertInto("supplierInteraction")
          .values({ supplierId: f.supplierId, companyId })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("purchaseOrder")
          .values({
            id: orderId,
            purchaseOrderId: orderId,
            supplierId: f.supplierId,
            supplierInteractionId: interaction.id,
            currencyCode: "USD",
            exchangeRate: 1,
            status: "To Receive and Invoice",
            companyId,
            createdBy: USER
          })
          .execute();
      });
      await f.mapping.link("purchaseOrder", orderId, "ramp", rampId);
      if (pushedAt) {
        await f.db
          .updateTable("externalIntegrationMapping")
          .set({ createdAt: pushedAt, updatedAt: pushedAt })
          .where("companyId", "=", companyId)
          .where("entityId", "=", orderId)
          .execute();
      }
      api.purchaseOrders.set(rampId, { id: rampId, created_at: PUSHED_AT });
      api.orderRequests.push({
        id: `request-${rampId}`,
        created_at: "2026-12-14T10:00:01.000Z",
        purchase_order: { id: rampId }
      });
      return {
        orderId,
        /** A file a person added to the order. Returns its document id. */
        file: (name: string, addedAt?: string, folder?: string) =>
          this.file(
            name,
            addedAt,
            { sourceDocument: "Purchase Order", sourceDocumentId: orderId },
            folder
          )
      };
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
      },
      folder = "supplier-interaction"
    ) {
      const document = await f.db
        .insertInto("document")
        .values({
          path: `${companyId}/${folder}/${f.prefix}/${name}`,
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
    press: (button: "Retry" | "Skip", documentId: string, draftId: string) =>
      f.db
        .updateTable("accountingSyncOperation")
        .set({
          status: button === "Retry" ? "Pending" : "Skipped",
          updatedAt: new Date().toISOString()
        })
        .where("companyId", "=", companyId)
        .where("entityId", "=", `${documentId}:${draftId}`)
        .execute(),
    /** A permanent delete in Documents: the row goes, the stored file stays. */
    deleteRow: (documentId: string) =>
      f.db.deleteFrom("document").where("id", "=", documentId).execute(),
    trash: (documentId: string) =>
      f.db
        .updateTable("document")
        .set({ active: false })
        .where("id", "=", documentId)
        .execute(),
    /** Lets the time pass after which a run judges an unanswered upload. */
    wait: () =>
      f.db
        .updateTable("externalIntegrationMapping")
        .set({ updatedAt: sql<string>`now() - interval '1 hour'` })
        .where("companyId", "=", companyId)
        .where("entityType", "=", "attachment")
        .where("externalId", "is", null)
        .execute(),
    run,
    send: async (onRead?: (name: string) => Promise<unknown>) => {
      const { sent, failed } = await run({ onRead });
      return { sent, failed };
    },
    /** Sends with some of the company's switches set differently. */
    sendWith: async (sync: Partial<RampSyncFlags>) => {
      const { metadata } = ctx;
      const { sent, failed } = await run({
        provider: new RampProvider(f.ramp, companyId, {
          ...metadata,
          sync: { ...metadata.sync, ...sync }
        })
      });
      return { sent, failed };
    },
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
  answer: (
    billId: string,
    name: string
  ) => Response | null | Promise<Response | null>
) {
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const billId = String(input).match(/\/([^/]+)\/attachments$/)?.[1];
    const file =
      init?.body instanceof FormData ? (init.body.get("file") as File) : null;
    return (
      (billId && file && (await answer(billId, file.name))) ||
      api.fetch(input, init)
    );
  });
}

/** Ramp keeps the first upload of `name`, and the connection drops before its answer. */
function loseAnswerOf(name: string) {
  let lost = false;
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const response = await api.fetch(input, init);
    const file =
      init?.body instanceof FormData ? (init.body.get("file") as File) : null;
    if (file?.name === name && !lost) {
      lost = true;
      throw new TypeError("fetch failed");
    }
    return response;
  });
}

/** What Ramp holds, as "<type> <name>", in the order it came. */
const held = () => api.attachments.map((a) => `${a.type} ${a.name}`);

const LONG_AGO = "2026-01-05T12:00:00Z";
const PUSHED_AT = "2026-12-14T10:00:00+00:00";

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
    await f.wait();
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

  test("records an invoice Ramp kept although its answer was lost", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    await f.file("packing-slip.pdf");
    loseAnswerOf("invoice.pdf");
    expect(await f.send()).toEqual({ sent: 0, failed: 1 });
    await f.wait();
    expect(await f.send()).toEqual({ sent: 2, failed: 0 });
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(held()).toEqual(["INVOICE invoice.pdf", "FILE packing-slip.pdf"]);
    expect(await f.activity()).toEqual([]);
  });

  test("sends a supporting file once when its answer was lost, and does not take it for the invoice", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("lines.xlsx");
    await f.file("invoice.pdf");
    loseAnswerOf("lines.xlsx");
    await f.send();
    await f.wait();
    await f.send();
    await f.send();
    expect(held()).toEqual(["FILE lines.xlsx", "INVOICE invoice.pdf"]);
    expect(await f.activity()).toEqual([]);
  });

  // Ramp reads bills from a replica and may still be storing the file.
  test("sends nothing more to a bill right after an upload with no answer", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    await f.file("packing-slip.pdf");
    onUpload((_, name) =>
      name === "invoice.pdf" ? Response.json({}, { status: 504 }) : null
    );
    await f.send();
    onUpload(() => null);
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(held()).toEqual([]);
  });

  // Inngest repeats a step the load balancer ended, beside the one still running.
  test("keeps a file that an earlier upload recorded while this one failed", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    const documentId = await f.file("invoice.pdf");
    onUpload(async () => {
      await f.mapping.link(
        "attachment",
        `${documentId}:draft-a`,
        "ramp",
        "draft-a-file-1"
      );
      return Response.json({}, { status: 409 });
    });
    await f.send();
    onUpload(() => null);
    await f.wait();
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(held()).toEqual([]);
  });

  test("starts no upload once a slow read has used up the run's time", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const slowRead = async () => {
      now = 60 * 60_000;
    };
    expect(await f.run({ onRead: slowRead })).toMatchObject({
      sent: 0,
      failed: 0,
      more: true
    });
    expect(held()).toEqual([]);
    clock.mockRestore();
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
  });

  test("keeps the invoice's place while Ramp cannot take it", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    await f.file("packing-slip.pdf");
    onUpload((_, name) =>
      name === "invoice.pdf" ? Response.json({}, { status: 503 }) : null
    );
    await f.send();
    await f.wait();
    // The file that keeps failing goes last, so it holds up no other.
    await f.send();
    onUpload(() => null);
    await f.wait();
    await f.send();
    expect(held()).toEqual(["FILE packing-slip.pdf", "INVOICE invoice.pdf"]);
    expect(await f.activity()).toEqual([]);
  });

  // The file sent in between adds one to the bill too.
  test("still sends a file that failed when the next run stops before its turn", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    onUpload(() => Response.json({}, { status: 503 }));
    await f.send();
    onUpload(() => null);
    await f.wait();
    await f.file("packing-slip.pdf");
    expect(await f.run({ budgetMs: 0 })).toMatchObject({ sent: 1, more: true });
    await f.wait();
    await f.send();
    expect(held()).toEqual(["FILE packing-slip.pdf", "INVOICE invoice.pdf"]);
  });

  // Ramp's replica: the first file shows only after the second one failed.
  test("does not take a file Ramp listed late for the one that failed after it", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    await f.send();
    const listed = api.drafts[0]!.invoice_urls;
    api.drafts[0]!.invoice_urls = [];
    await f.file("packing-slip.pdf");
    onUpload(() => Response.json({}, { status: 503 }));
    await f.send();
    api.drafts[0]!.invoice_urls = listed;
    onUpload(() => null);
    await f.wait();
    await f.send();
    expect(held()).toEqual(["INVOICE invoice.pdf", "FILE packing-slip.pdf"]);
  });

  test("sends files to a bill submitted in Ramp, once each", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    const remoteId = await f.bill("draft-a");
    api.drafts = [];
    api.bills = [{ id: "bill-a", remote_id: remoteId } as RampBill];
    await f.file("invoice.pdf");
    await f.file("packing-slip.pdf");
    loseAnswerOf("invoice.pdf");
    await f.send();
    await f.wait();
    await f.send();
    await f.send();
    expect(api.attachments).toEqual([
      { billId: "bill-a", type: "INVOICE", name: "invoice.pdf" },
      { billId: "bill-a", type: "FILE", name: "packing-slip.pdf" }
    ]);
  });

  test("after Ramp refused the invoice, only a PDF added later takes its place", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    await f.file("packing-slip.pdf");
    await f.file("certificate.pdf");
    onUpload((_, name) => {
      if (name === "invoice.pdf") return Response.json({}, { status: 413 });
      // Not sent in the same run as the refusal.
      return name === "certificate.pdf"
        ? Response.json({}, { status: 429 })
        : null;
    });
    await f.send();
    onUpload(() => null);
    await f.send();
    await f.file("invoice-smaller.pdf");
    await f.send();
    expect(held()).toEqual([
      "FILE packing-slip.pdf",
      "FILE certificate.pdf",
      "INVOICE invoice-smaller.pdf"
    ]);
  });

  test("does not send the files of an invoice's lines", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file(
      "drawing.pdf",
      undefined,
      { sourceDocument: "Purchase Invoice", sourceDocumentId: f.invoiceId },
      "supplier-interaction-line"
    );
    await f.file("invoice.pdf");
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(held()).toEqual(["INVOICE invoice.pdf"]);
  });

  test("does not resend a file after its newest row is deleted for good", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf", "2026-12-14T10:00:00Z");
    const newest = await f.file("invoice.pdf");
    await f.send();
    await f.deleteRow(newest);
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(held()).toEqual(["INVOICE invoice.pdf"]);
  });

  test("sends a file whose newer copy was trashed before the bill existed", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.file("invoice.pdf", "2026-12-14T10:00:00Z");
    await f.trash(await f.file("invoice.pdf"));
    await f.bill("draft-a");
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
  });

  test("never attaches another record's file, also after that one is trashed", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.file("invoice.pdf", "2026-12-14T10:00:00Z");
    const order = await f.file("invoice.pdf", undefined, {
      sourceDocument: "Purchase Order",
      sourceDocumentId: "another-record"
    });
    await f.trash(order);
    await f.bill("draft-a");
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(held()).toEqual([]);
  });

  test("does not attach a file that was replaced while it was being read", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    const replace = () =>
      f.file("invoice.pdf", undefined, {
        sourceDocument: "Purchase Order",
        sourceDocumentId: "another-record"
      });
    expect(await f.send(replace)).toEqual({ sent: 0, failed: 0 });
    expect(held()).toEqual([]);
  });

  test("drops the warning of a refused file once another replaced it", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    onUpload(() => Response.json({}, { status: 413 }));
    await f.send();
    expect(await f.activity()).toHaveLength(1);
    onUpload(() => null);
    await f.file("invoice.pdf");
    await f.send();
    expect(held()).toEqual(["INVOICE invoice.pdf"]);
    expect(await f.activity()).toEqual([]);
  });

  test("a run past its time limit leaves the rest, and their retries, to the next", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    const refused = await f.file("too-big.xlsx", "2026-12-14T10:00:00Z");
    onUpload(() => Response.json({}, { status: 413 }));
    await f.send();
    onUpload(() => null);
    await f.file("invoice.pdf", "2026-12-14T09:00:00Z");
    await f.press("Retry", refused, "draft-a");
    expect(await f.run({ budgetMs: 0 })).toMatchObject({ sent: 1, more: true });
    expect(await f.run({ budgetMs: 0 })).toMatchObject({
      sent: 1,
      more: false
    });
    expect(held()).toEqual(["INVOICE invoice.pdf", "FILE too-big.xlsx"]);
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

  // `settings` is what the settings form saved; an install from before the
  // Invoice files switch has nothing.
  test.for([
    ["does nothing for a company that never chose", {}, 0, 0],
    ["does nothing with files off", { pushInvoiceFiles: "false" }, 0, 0],
    ["sends it with files on", { pushInvoiceFiles: "true" }, 1, 1],
    [
      "does nothing with files on and invoices off",
      { pushInvoiceFiles: "true", pushInvoices: "false" },
      0,
      0
    ]
  ] as const)(
    "after an upload %s",
    async ([, settings, runs, files], { db, client }) => {
      const f = await createInvoice(db, client);
      const { companyId } = f;
      await patchRampSettings(client, companyId, { metadata: settings });
      await f.bill("draft-a");
      unwrap(
        await insertUploadedDocument(callersOf(f, client).system(), {
          path: `${companyId}/supplier-interaction/${f.prefix}/invoice.pdf`,
          name: "invoice.pdf",
          size: 1,
          sourceDocument: "Purchase Invoice",
          sourceDocumentId: f.invoiceId
        })
      );
      const started = receivedEvents({ companyId }).filter(
        ({ name }) => name === "carbon/ramp-attachments"
      );
      expect(started).toHaveLength(runs);

      // A run that another event started, such as one from before a change.
      const resolved = await resolveSyncProvider(client, companyId, "ramp");
      await f.run({ provider: resolved!.provider as RampProvider });
      expect(api.attachments).toHaveLength(files);
    }
  );
});

describe("sending purchase order files to Ramp", () => {
  test("sends a file added after the order, once, where the vendor does not see it", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    const order = await f.order("order-a", LONG_AGO);
    await f.send();
    expect(api.orderFiles).toEqual([]);

    await order.file("quote.pdf");
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(api.orderFiles).toEqual([
      { requestId: "request-order-a", type: "SPEND_REQUEST", name: "quote.pdf" }
    ]);
    expect(api.attachments).toEqual([]);
  });

  // Ramp cannot remove a copy sent back to it.
  test("never sends Ramp a card receipt Carbon stored from it", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    const order = await f.order("order-a");
    const receipt = await order.file("Ramp card receipt r-1 - lunch.pdf");
    await f.mapping.link(RAMP_CARD_RECEIPT_ENTITY, receipt, "ramp", "r-1");
    await order.file("quote.pdf");

    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(api.orderFiles.map((file) => file.name)).toEqual(["quote.pdf"]);
  });

  test("each kind of file waits while its own switch is off", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    await f.file("invoice.pdf");
    const order = await f.order("order-a");
    await order.file("quote.pdf");

    expect(await f.sendWith({ pushPurchaseOrderFiles: false })).toEqual({
      sent: 1,
      failed: 0
    });
    expect(api.orderFiles).toEqual([]);
    expect(await f.sendWith({ pushInvoiceFiles: false })).toEqual({
      sent: 1,
      failed: 0
    });
    expect(api.attachments.map((a) => a.name)).toEqual(["invoice.pdf"]);
    expect(api.orderFiles.map((a) => a.name)).toEqual(["quote.pdf"]);
  });

  test("puts the file on the order's own request, not on a later change to it", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    const order = await f.order("order-a");
    api.orderRequests.unshift({
      id: "change-request",
      created_at: "2026-12-14T15:00:00.000Z",
      purchase_order: { id: "order-a" },
      existing_spend_request: { id: "original" }
    });
    await order.file("quote.pdf");
    await f.send();
    expect(api.orderFiles.map((a) => a.requestId)).toEqual(["request-order-a"]);
  });

  test("leaves out an order that is closed or that Ramp no longer has", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    const closed = await f.order("order-closed");
    await closed.file("closed.pdf");
    await seedBatch(f, (trx) =>
      trx
        .updateTable("purchaseOrder")
        .set({ status: "Closed" })
        .where("id", "=", closed.orderId)
        .execute()
    );
    const archived = await f.order("order-archived");
    await archived.file("archived.pdf");
    api.purchaseOrders.delete("order-archived");

    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(await f.activity()).toEqual([]);
  });

  test("shows an order whose request Ramp does not list, and sends once it does", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    const order = await f.order("order-a");
    const documentId = await order.file("quote.pdf");
    const requests = api.orderRequests;
    api.orderRequests = [];
    expect(await f.send()).toEqual({ sent: 0, failed: 1 });
    expect(await f.activity()).toEqual([
      {
        entityId: `${documentId}:order-a`,
        status: "Warning",
        errorMessage:
          "quote.pdf did not reach its Ramp purchase order: Ramp lists no request for this purchase order"
      }
    ]);
    api.orderRequests = requests;
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(await f.activity()).toEqual([]);
  });

  test("records a file Ramp kept although its answer was lost, and sends the next one after it", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    const order = await f.order("order-a");
    await order.file("quote.pdf");
    loseAnswerOf("quote.pdf");
    expect(await f.send()).toEqual({ sent: 0, failed: 1 });
    await order.file("terms.pdf");
    expect(await f.send()).toEqual({ sent: 2, failed: 0 });
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(api.orderFiles.map((a) => a.name)).toEqual([
      "quote.pdf",
      "terms.pdf"
    ]);
  });

  test("the files of an order Ramp archived follow the order Carbon creates again, at any age", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    const order = await f.order("order-a", LONG_AGO);
    const sent = await order.file("quote.pdf");
    await f.send();
    await order.file("waited.pdf", "2026-01-06T12:00:00Z");
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    await f.db
      .updateTable("document")
      .set({ createdAt: LONG_AGO })
      .where("id", "=", sent)
      .execute();
    await f.mapping.link("purchaseOrder", order.orderId, "ramp", "order-b");
    api.purchaseOrders.set("order-b", { id: "order-b", created_at: PUSHED_AT });
    api.orderRequests.push({
      id: "request-order-b",
      created_at: "2026-12-14T10:00:01.000Z",
      purchase_order: { id: "order-b" }
    });
    expect(await f.send()).toEqual({ sent: 2, failed: 0 });
    expect(api.orderFiles.map((a) => `${a.requestId} ${a.name}`)).toEqual([
      "request-order-a quote.pdf",
      "request-order-b quote.pdf",
      "request-order-b waited.pdf"
    ]);
  });

  test("holds a file added to a reopened order until it is released again", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    const order = await f.order("order-a");
    const setStatus = (status: "Draft" | "To Receive") =>
      seedBatch(f, (trx) =>
        trx
          .updateTable("purchaseOrder")
          .set({ status })
          .where("id", "=", order.orderId)
          .execute()
      );
    await setStatus("Draft");
    await order.file("revised.pdf");
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(api.orderFiles).toEqual([]);
    await setStatus("To Receive");
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
  });

  test("does not take a file a person added in Ramp for an upload that got no answer", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    const order = await f.order("order-a");
    await order.file("quote.pdf");
    onUpload(() => Response.json({}, { status: 503 }));
    expect(await f.send()).toEqual({ sent: 0, failed: 1 });
    onUpload(() => null);
    api.orderFiles.push({
      requestId: "request-order-a",
      type: "SPEND_REQUEST",
      name: "approval.pdf"
    });
    await f.wait();
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
    expect(api.orderFiles.map((a) => a.name)).toEqual([
      "approval.pdf",
      "quote.pdf"
    ]);
  });

  test("a run past its time limit looks up no further order, also when it sent nothing", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    for (const id of ["order-a", "order-b"]) {
      const order = await f.order(id);
      await order.file(`${id}.pdf`);
      api.purchaseOrders.delete(id);
    }
    expect(await f.run({ budgetMs: 0 })).toMatchObject({ sent: 0, more: true });
    expect(
      api.requests.filter((r) => r.path.includes("/purchase-orders/"))
    ).toHaveLength(1);
  });

  test("keeps a file on a single line, such as a drawing, in Carbon", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    const order = await f.order("order-a");
    await order.file("drawing.pdf", undefined, "supplier-interaction-line");
    expect(await f.send()).toEqual({ sent: 0, failed: 0 });
    expect(api.orderFiles).toEqual([]);
  });

  test("keeps a retry whose files are off until they are on again", async ({
    db,
    client
  }) => {
    const f = await createInvoice(db, client);
    await f.bill("draft-a");
    const documentId = await f.file("invoice.pdf");
    onUpload(() => Response.json({}, { status: 400 }));
    await f.send();
    onUpload(() => null);
    await f.press("Retry", documentId, "draft-a");
    expect(await f.sendWith({ pushInvoiceFiles: false })).toEqual({
      sent: 0,
      failed: 0
    });
    expect(await f.activity()).toHaveLength(1);
    expect(await f.send()).toEqual({ sent: 1, failed: 0 });
  });

  // `settings` and `scopes` are what the company's Ramp install stores.
  const REQUESTS = ["unified_requests:read", "unified_requests:write"];
  test.for([
    ["does nothing for a company that never chose", {}, REQUESTS, 0, 0],
    [
      "sends it with files on",
      { pushPurchaseOrderFiles: "true" },
      REQUESTS,
      1,
      1
    ],
    [
      "does nothing on a connection from before the file scopes",
      { pushPurchaseOrderFiles: "true" },
      ["purchase_orders:write"],
      0,
      0
    ],
    [
      "does nothing with files on and orders off",
      { pushPurchaseOrderFiles: "true", pushPurchaseOrders: "false" },
      REQUESTS,
      0,
      0
    ],
    [
      "does nothing with only invoice files on",
      { pushInvoiceFiles: "true" },
      REQUESTS,
      0,
      0
    ]
  ] as const)(
    "after an upload to an order %s",
    async ([, settings, scopes, runs, files], { db, client }) => {
      const f = await createInvoice(db, client);
      const { companyId } = f;
      await patchRampSettings(client, companyId, { metadata: settings });
      await f.db
        .updateTable("companyIntegration")
        .set({
          metadata: sql`("metadata"::jsonb || ${JSON.stringify({ grantedScopes: scopes })}::jsonb)::json`
        })
        .where("companyId", "=", companyId)
        .where("id", "=", "ramp")
        .execute();
      const { orderId } = await f.order("order-a");
      unwrap(
        await insertUploadedDocument(callersOf(f, client).system(), {
          path: `${companyId}/supplier-interaction/${f.prefix}/quote.pdf`,
          name: "quote.pdf",
          size: 1,
          sourceDocument: "Purchase Order",
          sourceDocumentId: orderId
        })
      );
      const started = receivedEvents({ companyId }).filter(
        ({ name }) => name === "carbon/ramp-attachments"
      );
      expect(started).toHaveLength(runs);

      const resolved = await resolveSyncProvider(client, companyId, "ramp");
      // What starts the run that follows a new order.
      expect(resolved!.afterCreate !== undefined).toBe(files > 0);
      await f.run({ provider: resolved!.provider as RampProvider });
      expect(api.orderFiles).toHaveLength(files);
    }
  );
});
