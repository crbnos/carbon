// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { isStorageNotFound, isStoredDocumentPdf, storage } from "@carbon/files";
import { getLogger } from "@carbon/logger";
import { formatQuantity } from "@carbon/utils/format";
import { parseDate } from "@internationalized/date";
import { createMappingService } from "./external-mapping";
import { isAccountingSyncEnabled } from "./models";
import { JournalEntrySyncError } from "./posting";
import {
  type AccountingEntityType,
  type BatchSyncResult,
  type IEntitySyncer,
  type SyncContext,
  type SyncOperationDirection,
  type SyncProvider,
  type SyncResult,
  stopsBatch,
  toSyncResultError
} from "./types";

const logger = getLogger("ee", "accounting-attachments");

/**
 * The integration setting that sends each document's files to the ledger.
 * Only `true` turns it on, so a connection saved before the setting existed
 * keeps behaving as it did.
 */
const ATTACHMENTS_SETTING = "sendAttachments";

/**
 * The integration setting naming the earliest document date whose files
 * "Send files for earlier documents" sends (YYYY-MM-DD).
 */
const ATTACHMENTS_BACKFILL_FROM_SETTING = "sendAttachmentsFrom";

/** Whether the company sends files to this ledger. */
export function isAttachmentSyncEnabled(metadata: unknown): boolean {
  if (typeof metadata !== "object" || metadata === null) return false;
  return (metadata as Record<string, unknown>)[ATTACHMENTS_SETTING] === true;
}

/**
 * The date from which "Send files for earlier documents" sends files, or null
 * when none is set or it is not a calendar date written YYYY-MM-DD.
 */
export function getAttachmentBackfillFrom(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const value = (metadata as Record<string, unknown>)[
    ATTACHMENTS_BACKFILL_FROM_SETTING
  ];
  if (typeof value !== "string") return null;
  const date = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  try {
    return parseDate(date).toString();
  } catch {
    return null;
  }
}

/**
 * Why "Send files for earlier documents" cannot run for this connection, or
 * null when it can. The route answers with it, and the job checks it again
 * when it runs, since the settings can change in between.
 */
export function getAttachmentBackfillRefusal(metadata: unknown): string | null {
  if (!isAccountingSyncEnabled(metadata)) {
    return "Turn on sync for this integration first";
  }
  if (!isAttachmentSyncEnabled(metadata)) {
    return "Turn on Send files and save first";
  }
  if (!getAttachmentBackfillFrom(metadata)) {
    return "Set the date to send files from, as YYYY-MM-DD, and save";
  }
  return null;
}

/**
 * The files entity type that follows each document entity type: one sync
 * operation per document carries all of its files, so a refused file shows
 * as its own Sync Activity row while the document's row stays Completed.
 */
export const ATTACHMENT_ENTITY_TYPES = {
  invoice: "invoiceAttachments",
  bill: "billAttachments"
} as const satisfies Partial<
  Record<AccountingEntityType, AccountingEntityType>
>;

/** A document entity type whose files can follow it to the ledger. */
export type AttachmentDocumentEntityType = keyof typeof ATTACHMENT_ENTITY_TYPES;

/** The files entity type for a document entity type, or null if it has none. */
function getAttachmentEntityType(
  documentEntityType: string
): AccountingEntityType | null {
  return (
    (ATTACHMENT_ENTITY_TYPES as Record<string, AccountingEntityType>)[
      documentEntityType
    ] ?? null
  );
}

/**
 * The files operation to enqueue after a document operation closes, or null.
 * Only a push that left the document in the ledger qualifies, and only while
 * the company has files turned on and the provider can send them.
 */
export function getAttachmentFollowUp(args: {
  entityType: string;
  direction: SyncOperationDirection;
  outcome: "completed" | "skipped" | "failed";
  externalId?: string;
  integrationMetadata: unknown;
  providerSupports: (entityType: AccountingEntityType) => boolean;
}): AccountingEntityType | null {
  if (args.direction !== "push-to-accounting") return null;
  if (args.outcome !== "completed" || !args.externalId) return null;
  const attachmentEntityType = getAttachmentEntityType(args.entityType);
  if (!attachmentEntityType) return null;
  if (!isAttachmentSyncEnabled(args.integrationMetadata)) return null;
  return args.providerSupports(attachmentEntityType)
    ? attachmentEntityType
    : null;
}

/** What one ledger accepts on one document. */
export type AttachmentLimits = {
  maxFiles: number;
  /** Per file. Checked before sending: an oversized upload can drop the connection. */
  maxBytes: number;
};

/** One Carbon file to send, under the name the ledger will show. */
export type LocalAttachment = {
  name: string;
  size: number;
  contentType: string;
  source:
    | { kind: "storage"; path: string }
    | { kind: "bytes"; bytes: Uint8Array };
};

/** Which files go, which are already in the ledger, and which cannot go. */
export type AttachmentPlan = {
  upload: LocalAttachment[];
  alreadySent: string[];
  refused: { name: string; reason: string }[];
};

const UNSAFE_FILE_NAME_CHARACTERS =
  // oxlint-disable-next-line no-control-regex -- control characters are what this strips
  /[\\/:*?"<>|#%&+{}^~`[\]\u0000-\u001f\u007f]/g;
const MAX_FILE_NAME_LENGTH = 100;
const MAX_EXTENSION_LENGTH = 10;

/**
 * The name a file is sent under. The same input always gives the same name,
 * so a file already in the ledger is recognised on the next attempt. Strips
 * the characters ledgers refuse in a name or URL path.
 */
export function cleanAttachmentFileName(name: string): string {
  const cleaned = name
    .normalize("NFC")
    .replace(UNSAFE_FILE_NAME_CHARACTERS, "-")
    .replace(/\s+/g, " ")
    .replace(/-{2,}/g, "-")
    .trim()
    .replace(/^[.\s-]+/, "")
    .replace(/[.\s]+$/, "");
  const dot = cleaned.lastIndexOf(".");
  const extension =
    dot > 0 && cleaned.length - dot <= MAX_EXTENSION_LENGTH
      ? cleaned.slice(dot)
      : "";
  const base = extension ? cleaned.slice(0, dot) : cleaned;
  const trimmedBase = base
    .slice(0, MAX_FILE_NAME_LENGTH - extension.length)
    .trim();
  return `${trimmedBase || "file"}${extension}`;
}

function withSuffix(name: string, counter: number): string {
  const dot = name.lastIndexOf(".");
  return dot > 0
    ? `${name.slice(0, dot)} (${counter})${name.slice(dot)}`
    : `${name} (${counter})`;
}

function formatMegabytes(bytes: number): string {
  return `${formatQuantity(bytes / 1_000_000, "en-US")} MB`;
}

/**
 * Decide what to send for one document. Names compare without case, as
 * ledgers store them. A file already in the ledger is skipped; the rest go in
 * order until the ledger's file count is reached.
 */
export function planAttachmentUploads(args: {
  files: LocalAttachment[];
  remoteNames: string[];
  limits: AttachmentLimits;
  ledger: string;
}): AttachmentPlan {
  const remote = new Set(args.remoteNames.map((name) => name.toLowerCase()));
  const used = new Set<string>();
  const plan: AttachmentPlan = { upload: [], alreadySent: [], refused: [] };
  const candidates: LocalAttachment[] = [];

  for (const file of args.files) {
    const cleaned = cleanAttachmentFileName(file.name);
    let name = cleaned;
    for (let counter = 2; used.has(name.toLowerCase()); counter++) {
      name = withSuffix(cleaned, counter);
    }
    used.add(name.toLowerCase());

    if (remote.has(name.toLowerCase())) {
      plan.alreadySent.push(name);
    } else if (file.size <= 0) {
      plan.refused.push({ name, reason: "the file is empty" });
    } else if (file.size > args.limits.maxBytes) {
      plan.refused.push({
        name,
        reason: `${formatMegabytes(file.size)} is over the ${args.ledger} limit of ${formatMegabytes(args.limits.maxBytes)}`
      });
    } else {
      candidates.push({ ...file, name });
    }
  }

  const capacity = Math.max(0, args.limits.maxFiles - args.remoteNames.length);
  plan.upload = candidates.slice(0, capacity);
  for (const file of candidates.slice(capacity)) {
    plan.refused.push({
      name: file.name,
      reason: `${args.ledger} takes at most ${args.limits.maxFiles} files on one document`
    });
  }
  return plan;
}

/**
 * The sales invoice's own PDF among its `document` rows: the newest copy a
 * Post stored (`storedDocumentPdfName`) or the invoice job filed
 * (`<company> - <number>.pdf`). Files a person attached are not the invoice.
 */
export function selectSalesInvoicePdf<
  T extends { name: string; createdAt: string | Date }
>(documents: T[], invoiceNumber: string): T | null {
  const jobPdfSuffix = ` - ${invoiceNumber}.pdf`;
  const pdfs = documents.filter(
    (document) =>
      isStoredDocumentPdf(document.name, [invoiceNumber]) ||
      document.name.endsWith(jobPdfSuffix)
  );
  pdfs.sort((a, b) => toEpoch(b.createdAt) - toEpoch(a.createdAt));
  return pdfs[0] ?? null;
}

function toEpoch(value: string | Date): number {
  // An instant comparison only, never a calendar date.
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/** A storage listing entry: a file has a size, a folder does not. */
export type StorageEntry = {
  name: string;
  metadata?: { size?: number; mimetype?: string } | null;
};

/** One storage folder and what it lists. */
export type StorageFolder = { path: string; entries: StorageEntry[] };

/**
 * A bill's own files, sorted by name so the order is the same every time.
 * The supplier interaction's folder is shared by every order, quote and bill
 * of the interaction (two partial bills of one order share it), so from there
 * only the files uploaded to this bill count: the paths of its `document`
 * rows. The bill's own folder, where a spend tool files its documents, is the
 * bill's alone.
 */
export function selectBillFiles(args: {
  sharedFolder: StorageFolder | null;
  billFolder: StorageFolder;
  billDocumentPaths: ReadonlySet<string>;
}): LocalAttachment[] {
  const files: LocalAttachment[] = [];
  const add = (folder: StorageFolder, keep: (path: string) => boolean) => {
    for (const entry of folder.entries) {
      const size = entry.metadata?.size;
      if (typeof size !== "number") continue;
      const path = `${folder.path}/${entry.name}`;
      if (!keep(path)) continue;
      files.push({
        name: entry.name,
        size,
        contentType: entry.metadata?.mimetype || contentTypeFor(entry.name),
        source: { kind: "storage", path }
      });
    }
  };
  if (args.sharedFolder) {
    add(args.sharedFolder, (path) => args.billDocumentPaths.has(path));
  }
  add(args.billFolder, () => true);
  return files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  tif: "image/tiff",
  tiff: "image/tiff",
  txt: "text/plain",
  csv: "text/csv",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip"
};

/** The content type to send a file with, from its extension. */
export function contentTypeFor(name: string): string {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return CONTENT_TYPES[extension] ?? "application/octet-stream";
}

const DOCUMENT_NOUNS: Record<AttachmentDocumentEntityType, string> = {
  invoice: "invoice",
  bill: "bill"
};

/**
 * Sends a document's files to the ledger after the document itself is there.
 * One operation per document: it reads what the ledger already holds, sends
 * the rest within the ledger's limits, and records the files the ledger
 * refused as `ATTACHMENT_REFUSED`. It never changes the document or Carbon.
 * A provider supplies the ledger calls; this class decides what to send.
 */
export abstract class AttachmentSyncerBase implements IEntitySyncer {
  protected readonly database: Kysely<KyselyDatabase>;
  protected readonly companyId: string;
  protected readonly provider: SyncProvider;
  private enabledPromise: Promise<boolean> | undefined;

  protected abstract readonly documentEntityType: AttachmentDocumentEntityType;
  protected abstract readonly ledgerName: string;
  protected abstract readonly limits: AttachmentLimits;

  constructor(protected context: SyncContext) {
    this.database = context.database;
    this.companyId = context.companyId;
    this.provider = context.provider;
  }

  /**
   * Whether the connection's grant covers files: false sends nothing and asks
   * for a reconnect, null (cannot tell) tries the ledger.
   */
  protected abstract hasAttachmentPermission(): boolean | null;

  /** The names of the files the ledger already holds on the document. */
  protected abstract listRemoteAttachmentNames(
    remoteId: string
  ): Promise<string[]>;

  /**
   * Send one file. Returns null when the ledger took it, or the ledger's
   * reason when it refused this file.
   *
   * @throws when the failure is not about the file (an outage, a missing
   * document, a rate limit): the operation then fails or retries whole.
   */
  protected abstract uploadAttachment(
    remoteId: string,
    file: { name: string; contentType: string; bytes: Uint8Array }
  ): Promise<string | null>;

  async pushToAccounting(entityId: string): Promise<SyncResult> {
    const batch = await this.pushBatchToAccounting([entityId]);
    if (batch.stoppedBy !== undefined) throw batch.stoppedBy;
    return (
      batch.results[0] ?? {
        status: "error",
        action: "none",
        localId: entityId,
        error: "No result for the document's files"
      }
    );
  }

  async pullFromAccounting(remoteId: string): Promise<SyncResult> {
    return {
      status: "skipped",
      action: "none",
      remoteId,
      error: "Files are only sent to the ledger"
    };
  }

  async pullBatchFromAccounting(remoteIds: string[]): Promise<BatchSyncResult> {
    const results = await Promise.all(
      remoteIds.map((remoteId) => this.pullFromAccounting(remoteId))
    );
    return {
      results,
      successCount: 0,
      errorCount: 0,
      skippedCount: results.length
    };
  }

  async pushBatchToAccounting(entityIds: string[]): Promise<BatchSyncResult> {
    const results: SyncResult[] = [];
    let stoppedBy: unknown;
    for (const entityId of entityIds) {
      try {
        // One document at a time: a rate limit or a dead grant must stop the
        // batch before the next document calls the ledger.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        results.push(await this.sendFiles(entityId));
      } catch (error) {
        if (stopsBatch(error)) {
          stoppedBy = error;
          break;
        }
        results.push({
          status: "error",
          action: "none",
          localId: entityId,
          error: toSyncResultError(error)
        });
      }
    }
    return {
      results,
      successCount: results.filter((result) => result.status === "success")
        .length,
      errorCount: results.filter((result) => result.status === "error").length,
      skippedCount: results.filter((result) => result.status === "skipped")
        .length,
      ...(stoppedBy !== undefined ? { stoppedBy } : {})
    };
  }

  private isEnabled(): Promise<boolean> {
    this.enabledPromise ??= this.database
      .selectFrom("companyIntegration")
      .select("metadata")
      .where("id", "=", this.provider.id)
      .where("companyId", "=", this.companyId)
      .executeTakeFirst()
      .then((integration) => isAttachmentSyncEnabled(integration?.metadata));
    return this.enabledPromise;
  }

  private async sendFiles(localId: string): Promise<SyncResult> {
    const noun = DOCUMENT_NOUNS[this.documentEntityType];
    const skipped = (reason: string, remoteId?: string): SyncResult => ({
      status: "skipped",
      action: "none",
      localId,
      ...(remoteId ? { remoteId } : {}),
      error: reason
    });

    // Turned off after the operation was queued: nothing goes.
    if (!(await this.isEnabled())) {
      return skipped(`Sending files to ${this.ledgerName} is turned off`);
    }
    // A void is pushed like any other change, so it queues this operation too.
    if (await this.isVoided(localId)) {
      return skipped(`The ${noun} is voided`);
    }

    const remoteId = await createMappingService(
      this.database,
      this.companyId
    ).getExternalId(this.documentEntityType, localId, this.provider.id);
    if (!remoteId) {
      return skipped(`The ${noun} is not in ${this.ledgerName} yet`);
    }

    if (this.hasAttachmentPermission() === false) {
      throw new JournalEntrySyncError({
        errorCode: "ATTACHMENT_SCOPE_MISSING",
        warning: true,
        message: `Reconnect ${this.ledgerName} in Settings > Integrations to send files: this connection was made before Carbon asked ${this.ledgerName} for access to files.`
      });
    }

    const files = await this.loadLocalFiles(localId);
    if (files.length === 0) {
      return skipped(`The ${noun} has no files to send`);
    }

    const plan = planAttachmentUploads({
      files,
      remoteNames: await this.listRemoteAttachmentNames(remoteId),
      limits: this.limits,
      ledger: this.ledgerName
    });

    const refused = [...plan.refused];
    let sent = 0;
    for (const file of plan.upload) {
      // One file at a time: only one file's bytes are held in memory, and the
      // ledger caps concurrent calls per connection.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      const bytes = await this.readBytes(localId, file);
      if (!bytes) {
        refused.push({ name: file.name, reason: "Carbon could not read it" });
        continue;
      }
      const reason = await this.uploadAttachment(remoteId, {
        name: file.name,
        contentType: file.contentType,
        bytes
      });
      if (reason) {
        refused.push({ name: file.name, reason });
      } else {
        sent++;
      }
    }

    if (refused.length > 0) {
      throw new JournalEntrySyncError({
        errorCode: "ATTACHMENT_REFUSED",
        warning: true,
        message: `${refused.length} of ${files.length} files did not reach ${this.ledgerName}: ${refused
          .map((file) => `${file.name} (${file.reason})`)
          .join(
            "; "
          )}. Attach them in ${this.ledgerName} by hand and skip this row, or replace them in Carbon and retry.`,
        metadata: {
          remoteId,
          sent,
          alreadySent: plan.alreadySent.length,
          refused
        }
      });
    }

    // Everything was already there: the files are in the ledger, so the
    // operation closes Completed against the document's remote id.
    if (sent === 0) {
      return skipped(`All files are already in ${this.ledgerName}`, remoteId);
    }

    return { status: "success", action: "created", localId, remoteId };
  }

  private async isVoided(localId: string): Promise<boolean> {
    const document =
      this.documentEntityType === "invoice"
        ? await this.database
            .selectFrom("salesInvoice")
            .select("status")
            .where("id", "=", localId)
            .where("companyId", "=", this.companyId)
            .executeTakeFirst()
        : await this.database
            .selectFrom("purchaseInvoice")
            .select("status")
            .where("id", "=", localId)
            .where("companyId", "=", this.companyId)
            .executeTakeFirst();
    return document?.status === "Voided";
  }

  private loadLocalFiles(localId: string): Promise<LocalAttachment[]> {
    return this.documentEntityType === "invoice"
      ? this.loadSalesInvoiceFiles(localId)
      : this.loadBillFiles(localId);
  }

  private async loadSalesInvoiceFiles(
    invoiceId: string
  ): Promise<LocalAttachment[]> {
    const invoice = await this.database
      .selectFrom("salesInvoice")
      .select(["invoiceId"])
      .where("id", "=", invoiceId)
      .where("companyId", "=", this.companyId)
      .executeTakeFirst();
    if (!invoice?.invoiceId) {
      throw new Error(`Sales invoice ${invoiceId} was not found`);
    }

    const documents = await this.database
      .selectFrom("document")
      .select(["name", "path", "createdAt"])
      .where("companyId", "=", this.companyId)
      .where("sourceDocument", "=", "Sales Invoice")
      .where("sourceDocumentId", "=", invoiceId)
      .where("active", "=", true)
      .execute();

    // The invoice goes under its number, whichever copy is sent, so a copy
    // already in the ledger is recognised and not sent again.
    const name = `${invoice.invoiceId}.pdf`;
    const stored = selectSalesInvoicePdf(documents, invoice.invoiceId);
    const bytes = stored
      ? await this.downloadFile(stored.path)
      : await this.renderSalesInvoicePdf(invoiceId);
    if (!bytes) {
      throw new Error(
        `Could not read the PDF of sales invoice ${invoice.invoiceId}`
      );
    }
    return [
      {
        name,
        size: bytes.byteLength,
        contentType: "application/pdf",
        source: { kind: "bytes", bytes }
      }
    ];
  }

  private async loadBillFiles(billId: string): Promise<LocalAttachment[]> {
    const bill = await this.database
      .selectFrom("purchaseInvoice")
      .select(["supplierInteractionId"])
      .where("id", "=", billId)
      .where("companyId", "=", this.companyId)
      .executeTakeFirst();
    if (!bill) throw new Error(`Purchase invoice ${billId} was not found`);

    const documents = await this.database
      .selectFrom("document")
      .select("path")
      .where("companyId", "=", this.companyId)
      .where("sourceDocument", "=", "Purchase Invoice")
      .where("sourceDocumentId", "=", billId)
      .where("active", "=", true)
      .execute();

    const [sharedFolder, billFolder] = await Promise.all([
      bill.supplierInteractionId
        ? this.listFolder(
            `${this.companyId}/supplier-interaction/${bill.supplierInteractionId}`
          )
        : null,
      this.listFolder(`${this.companyId}/purchase-invoice/${billId}`)
    ]);
    return selectBillFiles({
      sharedFolder,
      billFolder,
      billDocumentPaths: new Set(
        documents.flatMap((document) => (document.path ? [document.path] : []))
      )
    });
  }

  private async listFolder(path: string): Promise<StorageFolder> {
    const bucket = await this.bucket();
    const listed = await bucket.list(path);
    if (listed.error) {
      throw new Error(
        `Could not list the files in ${path}: ${listed.error.message}`
      );
    }
    return { path, entries: (listed.data ?? []) as StorageEntry[] };
  }

  private async readBytes(
    localId: string,
    file: LocalAttachment
  ): Promise<Uint8Array | null> {
    if (file.source.kind === "bytes") return file.source.bytes;
    const bytes = await this.downloadFile(file.source.path);
    if (!bytes) {
      logger.warning("Could not read a file to send to the ledger", {
        companyId: this.companyId,
        entityId: localId,
        path: file.source.path
      });
    }
    return bytes;
  }

  /**
   * The file's bytes, or null when storage no longer has it.
   *
   * @throws when storage fails for another reason, so the operation fails and
   * is retried instead of reporting the file as refused.
   */
  private async downloadFile(path: string): Promise<Uint8Array | null> {
    const bucket = await this.bucket();
    const downloaded = await bucket.download(path);
    if (downloaded.error) {
      if (await isStorageNotFound(downloaded.error)) return null;
      throw new Error(
        `Could not read ${path} from storage: ${downloaded.error.message}`
      );
    }
    return new Uint8Array(await downloaded.data.arrayBuffer());
  }

  private async renderSalesInvoicePdf(invoiceId: string): Promise<Uint8Array> {
    const company = await this.database
      .selectFrom("company")
      .select("companyGroupId")
      .where("id", "=", this.companyId)
      .executeTakeFirst();
    if (!company?.companyGroupId) {
      throw new Error("The company's group was not found");
    }
    const [
      { getCarbonServiceRole },
      { loadSalesInvoiceDocument, renderSalesInvoicePdf }
    ] = await Promise.all([
      import("@carbon/auth/client.server"),
      import("@carbon/lib/sales-invoice-document.server")
    ]);
    const client = getCarbonServiceRole();
    const document = await loadSalesInvoiceDocument({
      client,
      taxClient: client,
      companyId: this.companyId,
      companyGroupId: company.companyGroupId,
      invoiceId
    });
    return new Uint8Array(await renderSalesInvoicePdf(document.pdfProps));
  }

  private async bucket() {
    const { getCarbonServiceRole } = await import("@carbon/auth/client.server");
    return storage(getCarbonServiceRole()).company(this.companyId);
  }
}
