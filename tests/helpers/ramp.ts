// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A company with Ramp installed, and Ramp's HTTP API: the one thing the Ramp
// sync tests fake. Their documents post through the app's real postings.

import {
  type PostingName,
  type PostingOutcome,
  registerPostings
} from "@carbon/api/postings.server";
import { InternalFailure } from "@carbon/api/refusal";
import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { createMappingService } from "@carbon/ee/accounting";
import { persistIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import {
  type RampBill,
  RampClient,
  type RampIntegrationMetadata,
  type RampReceipt,
  type RampTransaction,
  type RampVendorContact,
  type RampVendorProfile
} from "@carbon/ee/ramp.server";
import type { RampSyncContext } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sql } from "kysely";
import { postings } from "~/modules/postings.server";
import { createCompany, seedBatch, USER } from "./company";
import type { Db } from "./database";

/** The postings whose next outcome is lost after they ran: the caller cannot
 *  tell a commit from a failure. */
const lostOutcomes = new Set<PostingName>();

/** The next `name` posting runs, and its caller hears only an error. */
export function loseNextOutcome(name: "post-purchase-invoice" | "post-charge") {
  lostOutcomes.add(name);
}

const heard = <T>(
  name: PostingName,
  outcome: PostingOutcome<T>
): PostingOutcome<T> =>
  lostOutcomes.delete(name)
    ? {
        data: null,
        error: new InternalFailure({ message: "outcome lost after commit" })
      }
    : outcome;

const ambiguousPostings: typeof postings = {
  ...postings,
  "post-purchase-invoice": async (handles, input) =>
    heard(
      "post-purchase-invoice",
      await postings["post-purchase-invoice"](handles, input)
    ),
  "post-charge": async (handles, input) =>
    heard("post-charge", await postings["post-charge"](handles, input))
};

type RampRequest = { method: string; path: string; body?: unknown };
type SyncConfirmation = {
  sync_type: string;
  successful_syncs?: { id: string; reference_id: string }[];
  failed_syncs?: { id: string; error: { message: string } }[];
};

/** A file Ramp took on a bill or a draft, by the bill's id. */
type UploadedAttachment = { billId: string; type: string; name: string };

/** The request behind a Ramp purchase order, as the request list returns it. */
type OrderRequest = {
  id: string;
  created_at: string;
  purchase_order: { id: string };
  existing_spend_request?: { id: string } | null;
};

/** Ramp's API: lists what it holds and records every request. */
export function rampApi() {
  const requests: RampRequest[] = [];
  const usedKeys = new Set<string>();
  const api = {
    bills: [] as RampBill[],
    /** Draft bills, as Carbon created them (`POST /bills/drafts`) or a test put them. */
    drafts: [] as {
      id: string;
      remote_id?: string;
      invoice_urls?: string[];
    }[],
    /** The files Carbon attached, in order. */
    attachments: [] as UploadedAttachment[],
    transactions: [] as RampTransaction[],
    vendors: [] as RampVendorProfile[],
    /** What Ramp calls its account field; it names it on every account. */
    accountFieldId: "Category",
    /** People at a vendor, by its id. */
    vendorContacts: new Map<string, RampVendorContact[]>(),
    /** Purchase orders by id, as Ramp returns them. */
    purchaseOrders: new Map<string, unknown>(),
    /** Files by the address in a bill's `invoice_urls` or a receipt's `receipt_url`. */
    files: new Map<string, string>(),
    /** File addresses whose signature has run out: Ramp answers 403. */
    expiredFiles: new Set<string>(),
    /** Receipt files on card charges and reimbursements. */
    receipts: [] as RampReceipt[],
    /** Answer a receipt listing in full, whatever it was filtered by. */
    ignoresReceiptFilter: false,
    /** Where Carbon stored files: the tests' stack has no file storage. */
    uploads: [] as string[],
    /** The requests behind the orders, newest first. */
    orderRequests: [] as OrderRequest[],
    /** The files Carbon attached to those requests, in order. */
    orderFiles: [] as { requestId: string; type: string; name: string }[],
    requests,
    /** The outcomes Carbon reported, in order. */
    confirmations: () =>
      requests
        .filter((request) => request.path === "/developer/v1/accounting/syncs")
        .map((request) => request.body as SyncConfirmation),
    fetch: (async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (api.expiredFiles.has(url.href)) {
        return new Response("Request has expired", { status: 403 });
      }
      const file = api.files.get(url.href);
      if (file) return new Response(file);
      const upload = url.pathname.split("/storage/v1/object/")[1];
      if (upload) {
        api.uploads.push(upload);
        return Response.json({ Id: upload, Key: upload });
      }
      if (url.host !== "api.ramp.com") return realFetch(input, init);
      if (url.pathname === "/developer/v1/token") {
        return Response.json({ access_token: "test", expires_in: 3600 });
      }
      const form = init?.body instanceof FormData ? init.body : null;
      requests.push({
        method: init?.method ?? "GET",
        path: url.pathname,
        body: form ?? (init?.body ? JSON.parse(String(init.body)) : undefined)
      });
      const attachedBillId = url.pathname.match(
        /\/bills\/(?:drafts\/)?([^/]+)\/attachments$/
      )?.[1];
      if (form && attachedBillId) {
        const type = String(form.get("attachment_type"));
        const taken = api.attachments.some(
          (file) => file.billId === attachedBillId && file.type === "INVOICE"
        );
        if (type === "INVOICE" && taken) {
          return Response.json(
            { error_v2: { message: "The bill already has an invoice" } },
            { status: 400 }
          );
        }
        const draft = api.drafts.find((row) => row.id === attachedBillId);
        if (draft) {
          // Every file of a draft, supporting ones too, with no type.
          draft.invoice_urls = [
            ...(draft.invoice_urls ?? []),
            `https://ramp.test/${attachedBillId}/${api.attachments.length}`
          ];
        }
        // A submitted bill says each file's type.
        const bill = api.bills.find((row) => row.id === attachedBillId);
        if (bill) {
          Object.assign(bill, {
            attachments: [
              ...((bill as { attachments?: object[] }).attachments ?? []),
              { attachment_type: type }
            ]
          });
        }
        api.attachments.push({
          billId: attachedBillId,
          type,
          name: (form.get("file") as File).name
        });
        return Response.json(
          { id: `${attachedBillId}-file-${api.attachments.length}` },
          { status: 201 }
        );
      }
      const requestId = url.pathname.match(
        /\/unified-requests\/([^/]+)\/attachments$/
      )?.[1];
      if (requestId) {
        if (!form) {
          return Response.json(
            api.orderFiles.flatMap((file, i) =>
              file.requestId === requestId
                ? [{ id: `order-file-${i + 1}`, filename: file.name }]
                : []
            )
          );
        }
        const key = new Headers(init?.headers).get("X-Idempotency-Key");
        if (!key || usedKeys.has(key)) {
          return Response.json(
            { error_v2: { message: "Idempotency key missing or used" } },
            { status: 400 }
          );
        }
        usedKeys.add(key);
        api.orderFiles.push({
          requestId,
          type: String(form.get("attachment_type")),
          name: (form.get("file") as File).name
        });
        return Response.json(
          { id: `order-file-${api.orderFiles.length}` },
          { status: 201 }
        );
      }
      const purchaseOrder = api.purchaseOrders.get(
        url.pathname.split("/").at(-1)!
      );
      const remoteId = url.searchParams.get("remote_id");
      const approval = url.searchParams.get("approval_status");
      const paymentStatus = url.searchParams.get("payment_status");
      const billId = url.pathname.match(
        /^\/developer\/v1\/bills\/([^/]+)$/
      )?.[1];
      if (billId && billId !== "drafts") {
        return billById(billId);
      }
      const contactsOf = url.pathname.match(
        /^\/developer\/v1\/vendors\/([^/]+)\/contacts$/
      )?.[1];
      if (contactsOf) {
        return Response.json({
          data: api.vendorContacts.get(contactsOf) ?? []
        });
      }
      const vendorId = url.pathname.match(
        /^\/developer\/v1\/vendors\/([^/]+)$/
      )?.[1];
      if (vendorId && init?.method === "PATCH") {
        const vendor = api.vendors.find(({ id }) => id === vendorId);
        if (!vendor) return new Response("not found", { status: 404 });
        return Response.json(
          Object.assign(vendor, JSON.parse(String(init.body)))
        );
      }
      // By `external_id` the listing is a lookup, which this fake does not serve.
      if (
        url.pathname === "/developer/v1/purchase-orders" &&
        !url.searchParams.has("external_id")
      ) {
        return Response.json({ data: [...api.purchaseOrders.values()] });
      }
      switch (url.pathname) {
        case "/developer/v1/receipts": {
          const charge = url.searchParams.get("transaction_id");
          return Response.json({
            data: api.receipts.filter(
              (receipt) =>
                api.ignoresReceiptFilter ||
                !charge ||
                receipt.transaction_id === charge
            )
          });
        }
        case "/developer/v1/vendors":
          return Response.json({
            data: api.vendors.filter(
              (vendor) =>
                !url.searchParams.has("is_active") || vendor.is_active !== false
            )
          });
        case "/developer/v1/bills":
          return Response.json({
            data: api.bills.filter(
              (bill) =>
                (!remoteId || bill.remote_id === remoteId) &&
                // As Ramp does, a filtered list leaves out what is archived.
                (!approval ||
                  (bill.approval_status === approval && !bill.archived_at)) &&
                (!paymentStatus || bill.status === paymentStatus)
            )
          });
        case "/developer/v1/bills/drafts": {
          if ((init?.method ?? "GET") === "POST") {
            const draft = {
              ...(JSON.parse(String(init?.body)) as { remote_id?: string }),
              id: `draft-${api.drafts.length + 1}`
            };
            api.drafts.push(draft);
            return Response.json(draft);
          }
          return Response.json({
            data: api.drafts.filter((draft) => draft.remote_id === remoteId)
          });
        }
        case "/developer/v1/unified-requests": {
          const from = url.searchParams.get("from_created_at")!;
          const to = url.searchParams.get("to_created_at")!;
          return Response.json(
            api.orderRequests.filter(
              (row) => row.created_at >= from && row.created_at <= to
            )
          );
        }
        case "/developer/v1/transactions":
          return Response.json({ data: api.transactions });
        case "/developer/v1/accounting/accounts":
          return Response.json({
            data: [{ gl_account_category_info: { id: api.accountFieldId } }]
          });
        case "/developer/v1/accounting/syncs":
          return Response.json({});
        default:
          return purchaseOrder
            ? Response.json(purchaseOrder)
            : new Response("not found", { status: 404 });
      }
    }) as typeof fetch
  };
  const realFetch = globalThis.fetch;
  function billById(id: string): Response {
    const bill = api.bills.find((candidate) => candidate.id === id);
    return bill
      ? Response.json(bill)
      : new Response("not found", { status: 404 });
  }
  return api;
}

const CREDENTIALS = {
  type: "client_credentials" as const,
  clientId: "ramp-test",
  clientSecret: "ramp-test-secret"
};

/** A `createCompany` company with the number sequences and second
 *  currency a Ramp document needs. */
export async function createRampCompany(db: Db) {
  const f = await createCompany(db);
  const { companyId, groupId } = f;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("sequence")
      .values(
        [
          ["purchaseInvoice", "PI-"],
          ["charge", "CHG-"],
          ["payment", "PAY-"],
          ["reimbursement", "REIMB-"]
        ].map(([table, prefix]) => ({
          table: table!,
          name: table!,
          prefix: prefix!,
          companyId
        }))
      )
      .execute();
    await trx
      .insertInto("currency")
      .values({
        code: "EUR",
        decimalPlaces: 2,
        companyGroupId: groupId,
        createdBy: USER
      })
      .execute();
  });
  return {
    ...f,
    mapping: createMappingService(f.db, companyId)
  };
}

/** A `createRampCompany` that installed Ramp, and the context a run syncs it with. */
export async function createRamp(db: Db, client: SupabaseClient<Database>) {
  // Every time: another file of this worker may have registered its own.
  registerPostings(ambiguousPostings);
  const f = await createRampCompany(db);
  const { companyId, groupId } = f;
  await seedBatch(f, (trx) =>
    trx
      .insertInto("companyIntegration")
      .values({
        id: "ramp",
        companyId,
        active: true,
        metadata: JSON.stringify({
          credentials: {
            type: CREDENTIALS.type,
            clientId: CREDENTIALS.clientId
          }
        })
      })
      .execute()
  );
  await persistIntegrationSecrets(client, companyId, "ramp", {
    credentials: CREDENTIALS
  });

  const metadata = {
    credentials: CREDENTIALS,
    sync: {
      pullTransactions: true,
      pullBills: true,
      pullReimbursements: true,
      pushPurchaseOrders: true,
      pushInvoices: true,
      pullOrderBills: false,
      pushBillAdjustments: false,
      pullPaidBills: false,
      pullVendors: false,
      pullOrderCardReceipts: false,
      pushInvoiceFiles: true,
      pushPurchaseOrderFiles: true
    },
    grantedScopes: ["unified_requests:read", "unified_requests:write"]
  } as RampIntegrationMetadata;

  return {
    ...f,
    ramp: new RampClient(CREDENTIALS),
    expenseAccountId: f.account("supplies"),
    correctedAccountId: f.account("scrap"),
    cardAccountId: f.account("grni"),
    contextOn: (
      db: Kysely<KyselyDatabase>,
      overrides: Partial<RampSyncContext> = {}
    ): RampSyncContext => ({
      client,
      db,
      companyId,
      companyGroupId: groupId,
      baseCurrency: "USD",
      mapping: createMappingService(db, companyId),
      decimalsCache: new Map(),
      exchangeRateCache: new Map(),
      createdBy: USER,
      trigger: "event",
      metadata,
      ...overrides
    }),
    /** The install when another system holds Ramp's accounting connection. */
    pushOnly: (
      sync: Partial<RampIntegrationMetadata["sync"]> = {},
      settings: Partial<RampIntegrationMetadata> = {}
    ): RampIntegrationMetadata => ({
      ...metadata,
      ...settings,
      syncMode: "push-only",
      sync: { ...metadata.sync, ...sync }
    }),
    /** The journals a document posted. */
    async journalsOf(documentId: string) {
      const rows = await f.db
        .selectFrom("journalLine")
        .select("journalId")
        .distinct()
        .where("companyId", "=", companyId)
        .where("documentId", "=", documentId)
        .execute();
      return rows.map((row) => row.journalId);
    }
  };
}

export type Ramp = Awaited<ReturnType<typeof createRamp>>;

/** Adds settings to the stored install, as the integration's form saves them. */
export async function storeRampSettings(
  { db, companyId }: { db: Db; companyId: string },
  settings: Record<string, string>
) {
  await db
    .updateTable("companyIntegration")
    .set({
      metadata: sql`"metadata"::jsonb || ${JSON.stringify(settings)}::jsonb`
    })
    .where("companyId", "=", companyId)
    .where("id", "=", "ramp")
    .execute();
}
