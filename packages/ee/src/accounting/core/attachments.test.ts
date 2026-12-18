// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  type AttachmentLimits,
  cleanAttachmentFileName,
  contentTypeFor,
  getAttachmentBackfillFrom,
  getAttachmentBackfillRefusal,
  getAttachmentFollowUp,
  isAttachmentSyncEnabled,
  type LocalAttachment,
  planAttachmentUploads,
  selectBillFiles,
  selectSalesInvoicePdf
} from "./attachments";
import { ProviderIntegrationMetadataSchema } from "./models";

const LIMITS: AttachmentLimits = { maxFiles: 3, maxBytes: 10_000_000 };

function file(name: string, size = 100): LocalAttachment {
  return {
    name,
    size,
    contentType: "application/pdf",
    source: { kind: "storage", path: `company-1/folder/${name}` }
  };
}

describe("the files setting", () => {
  it("is off for a connection saved before the setting existed", () => {
    expect(isAttachmentSyncEnabled({ syncEnabled: true })).toBe(false);
    expect(isAttachmentSyncEnabled(null)).toBe(false);
    expect(isAttachmentSyncEnabled(undefined)).toBe(false);
  });

  it("is on only for a stored true", () => {
    expect(isAttachmentSyncEnabled({ sendAttachments: true })).toBe(true);
    expect(isAttachmentSyncEnabled({ sendAttachments: "true" })).toBe(false);
    expect(isAttachmentSyncEnabled({ sendAttachments: false })).toBe(false);
  });

  // Every sync reads the parsed config, and a token refresh writes it back to
  // the row: a key the parse drops turns files off within the hour.
  it("survives the parse of the stored connection", () => {
    const parsed = ProviderIntegrationMetadataSchema.parse({
      settings: { syncEnabled: true },
      sendAttachments: true,
      sendAttachmentsFrom: "2026-01-01"
    });
    expect(isAttachmentSyncEnabled(parsed)).toBe(true);
    expect(getAttachmentBackfillFrom(parsed)).toBe("2026-01-01");
  });

  it("reads a stored value of another type as off without failing the parse", () => {
    const parsed = ProviderIntegrationMetadataSchema.safeParse({
      sendAttachments: "yes",
      sendAttachmentsFrom: 20260101
    });
    expect(parsed.success).toBe(true);
    expect(isAttachmentSyncEnabled(parsed.data)).toBe(false);
    expect(getAttachmentBackfillFrom(parsed.data)).toBeNull();
  });
});

describe("Send files for earlier documents", () => {
  // The job casts the date in SQL: a date that does not exist fails the run.
  it.each([
    ["2026-01-01", "2026-01-01"],
    [" 2026-01-01 ", "2026-01-01"],
    ["2026-02-30", null],
    ["2026-13-01", null],
    ["2026-1-1", null],
    ["+002026-01-01", null]
  ])("reads the date %j as %j", (value, expected) => {
    expect(getAttachmentBackfillFrom({ sendAttachmentsFrom: value })).toBe(
      expected
    );
  });

  it.each([
    [
      "sync is off",
      {
        settings: { syncEnabled: false },
        sendAttachments: true,
        sendAttachmentsFrom: "2026-01-01"
      },
      "Turn on sync for this integration first"
    ],
    [
      "files are off",
      { settings: { syncEnabled: true }, sendAttachmentsFrom: "2026-01-01" },
      "Turn on Send files and save first"
    ],
    [
      "no date is set",
      { settings: { syncEnabled: true }, sendAttachments: true },
      "Set the date to send files from, as YYYY-MM-DD, and save"
    ],
    [
      "everything is set",
      {
        settings: { syncEnabled: true },
        sendAttachments: true,
        sendAttachmentsFrom: "2026-01-01"
      },
      null
    ]
  ])("refuses to run when %s", (_case, metadata, expected) => {
    expect(getAttachmentBackfillRefusal(metadata)).toBe(expected);
  });
});

describe("the files operation after a document push", () => {
  const base = {
    entityType: "invoice",
    direction: "push-to-accounting" as const,
    outcome: "completed" as const,
    externalId: "remote-1",
    integrationMetadata: { sendAttachments: true },
    providerSupports: () => true
  };

  it("follows an invoice or bill that reached the ledger", () => {
    expect(getAttachmentFollowUp(base)).toBe("invoiceAttachments");
    expect(getAttachmentFollowUp({ ...base, entityType: "bill" })).toBe(
      "billAttachments"
    );
  });

  it("is never queued while the company has files off", () => {
    expect(
      getAttachmentFollowUp({
        ...base,
        integrationMetadata: { syncEnabled: true }
      })
    ).toBeNull();
  });

  it("is never queued for a provider without a files syncer", () => {
    expect(
      getAttachmentFollowUp({ ...base, providerSupports: () => false })
    ).toBeNull();
  });

  it("is never queued for a document that did not reach the ledger", () => {
    expect(getAttachmentFollowUp({ ...base, outcome: "failed" })).toBeNull();
    expect(getAttachmentFollowUp({ ...base, outcome: "skipped" })).toBeNull();
    expect(
      getAttachmentFollowUp({ ...base, externalId: undefined })
    ).toBeNull();
  });

  it("is never queued for a pull or another entity type", () => {
    expect(
      getAttachmentFollowUp({ ...base, direction: "pull-from-accounting" })
    ).toBeNull();
    expect(
      getAttachmentFollowUp({ ...base, entityType: "payment" })
    ).toBeNull();
    expect(
      getAttachmentFollowUp({ ...base, entityType: "invoiceAttachments" })
    ).toBeNull();
  });
});

describe("file names sent to the ledger", () => {
  it("strips the characters ledgers refuse", () => {
    expect(cleanAttachmentFileName("a:b.pdf")).toBe("a-b.pdf");
    expect(cleanAttachmentFileName("Invoice #12 + VAT?.pdf")).toBe(
      "Invoice -12 - VAT-.pdf"
    );
    expect(cleanAttachmentFileName("dir/sub\\file.pdf")).toBe(
      "dir-sub-file.pdf"
    );
  });

  it("keeps the extension when it shortens a long name", () => {
    const cleaned = cleanAttachmentFileName(`${"x".repeat(300)}.pdf`);
    expect(cleaned).toHaveLength(100);
    expect(cleaned.endsWith(".pdf")).toBe(true);
  });

  it("never sends an empty name", () => {
    expect(cleanAttachmentFileName("???")).toBe("file");
    expect(cleanAttachmentFileName(".pdf")).toBe("pdf");
  });
});

describe("what is sent for one document", () => {
  it("skips a file the ledger already holds, whatever its case", () => {
    const plan = planAttachmentUploads({
      files: [file("Invoice.pdf"), file("drawing.pdf")],
      remoteNames: ["invoice.PDF"],
      limits: LIMITS,
      ledger: "Xero"
    });
    expect(plan.alreadySent).toEqual(["Invoice.pdf"]);
    expect(plan.upload.map((f) => f.name)).toEqual(["drawing.pdf"]);
    expect(plan.refused).toEqual([]);
  });

  it("refuses a file over the size limit before sending it", () => {
    const plan = planAttachmentUploads({
      files: [file("big.pdf", 12_500_000), file("fits.pdf", 10_000_000)],
      remoteNames: [],
      limits: LIMITS,
      ledger: "Xero"
    });
    expect(plan.upload.map((f) => f.name)).toEqual(["fits.pdf"]);
    expect(plan.refused).toEqual([
      { name: "big.pdf", reason: "12.5 MB is over the Xero limit of 10 MB" }
    ]);
  });

  it("refuses an empty file", () => {
    const plan = planAttachmentUploads({
      files: [file("empty.pdf", 0)],
      remoteNames: [],
      limits: LIMITS,
      ledger: "Xero"
    });
    expect(plan.refused).toEqual([
      { name: "empty.pdf", reason: "the file is empty" }
    ]);
  });

  it("counts files already in the ledger against the limit", () => {
    const plan = planAttachmentUploads({
      files: [file("a.pdf"), file("b.pdf"), file("c.pdf")],
      remoteNames: ["by-hand.pdf"],
      limits: LIMITS,
      ledger: "Xero"
    });
    expect(plan.upload.map((f) => f.name)).toEqual(["a.pdf", "b.pdf"]);
    expect(plan.refused).toEqual([
      { name: "c.pdf", reason: "Xero takes at most 3 files on one document" }
    ]);
  });

  it("sends nothing once the ledger holds the limit", () => {
    const plan = planAttachmentUploads({
      files: [file("a.pdf")],
      remoteNames: ["1.pdf", "2.pdf", "3.pdf"],
      limits: LIMITS,
      ledger: "Xero"
    });
    expect(plan.upload).toEqual([]);
    expect(plan.refused).toHaveLength(1);
  });

  it("keeps two files whose cleaned names collide", () => {
    const plan = planAttachmentUploads({
      files: [file("a:b.pdf"), file("a/b.pdf")],
      remoteNames: [],
      limits: LIMITS,
      ledger: "Xero"
    });
    expect(plan.upload.map((f) => f.name)).toEqual(["a-b.pdf", "a-b (2).pdf"]);
  });
});

describe("the sales invoice's own PDF", () => {
  it("is the newest copy a Post or the invoice job stored", () => {
    const documents = [
      { name: "drawing.pdf", createdAt: "2026-12-03T00:00:00Z" },
      {
        name: "INV000123 - 2026-12-01T10:00:00.pdf",
        createdAt: "2026-12-01T10:00:00Z"
      },
      {
        name: "INV000123 - 2026-12-02T10:00:00.pdf",
        createdAt: "2026-12-02T10:00:00Z"
      },
      { name: "Acme Ltd - INV000123.pdf", createdAt: "2026-11-30T10:00:00Z" },
      // Newer, but another invoice's PDF in a shared folder.
      {
        name: "INV000124 - 2026-12-04T10:00:00.pdf",
        createdAt: "2026-12-04T10:00:00Z"
      }
    ];
    expect(selectSalesInvoicePdf(documents, "INV000123")?.name).toBe(
      "INV000123 - 2026-12-02T10:00:00.pdf"
    );
  });
});

describe("a bill's files", () => {
  const folder = (path: string, names: (string | [string, number])[]) => ({
    path,
    entries: names.map((entry) =>
      typeof entry === "string"
        ? { name: entry, metadata: { size: 10, mimetype: "application/pdf" } }
        : { name: entry[0], metadata: { size: entry[1] } }
    )
  });
  const shared = "c/supplier-interaction/si-1";

  // Two partial bills of one order share the interaction's folder with the
  // order and its quote: each bill sends only what was uploaded to it.
  it("takes from the shared folder only the files uploaded to this bill", () => {
    const files = selectBillFiles({
      sharedFolder: folder(shared, [
        "PO000001 - 2026-12-16T09:52:11.pdf",
        "SQ000004 - 2026-12-10T09:00:00.pdf",
        "other-bill-invoice.pdf",
        "supplier-invoice.pdf",
        "delivery-note.pdf"
      ]),
      billFolder: folder("c/purchase-invoice/pi-1", []),
      billDocumentPaths: new Set([
        `${shared}/supplier-invoice.pdf`,
        `${shared}/delivery-note.pdf`
      ])
    });
    expect(files).toEqual([
      {
        name: "delivery-note.pdf",
        size: 10,
        contentType: "application/pdf",
        source: { kind: "storage", path: `${shared}/delivery-note.pdf` }
      },
      {
        name: "supplier-invoice.pdf",
        size: 10,
        contentType: "application/pdf",
        source: { kind: "storage", path: `${shared}/supplier-invoice.pdf` }
      }
    ]);
  });

  it("takes the bill's own folder whole, and skips folders", () => {
    const files = selectBillFiles({
      sharedFolder: null,
      billFolder: {
        path: "c/purchase-invoice/pi-1",
        entries: [
          { name: "spend-tool-bill.pdf", metadata: { size: 5 } },
          { name: "subfolder", metadata: null }
        ]
      },
      billDocumentPaths: new Set()
    });
    expect(files.map((f) => [f.name, f.contentType])).toEqual([
      ["spend-tool-bill.pdf", "application/pdf"]
    ]);
  });

  it("is in name order", () => {
    const files = selectBillFiles({
      sharedFolder: folder(shared, ["b.pdf"]),
      billFolder: folder("c/purchase-invoice/pi-1", ["a.pdf"]),
      billDocumentPaths: new Set([`${shared}/b.pdf`])
    });
    expect(files.map((f) => f.name)).toEqual(["a.pdf", "b.pdf"]);
  });
});

it("sends an unknown extension as a plain octet stream", () => {
  expect(contentTypeFor("scan.JPG")).toBe("image/jpeg");
  expect(contentTypeFor("notes")).toBe("application/octet-stream");
});
