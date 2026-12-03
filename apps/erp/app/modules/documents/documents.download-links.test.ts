// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Actor } from "@carbon/api/service-fn.server";
import {
  DownloadTokenExpiredError,
  verifyDownloadToken
} from "@carbon/auth/download-token.server";
import { getCompanyPrivateBucket } from "@carbon/files";
import { apiKey, testContext } from "@tests/helpers/test-context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDocumentDownloadUrl } from "~/modules/documents/documents.server";
import {
  createItemDocumentUploadUrl,
  getItemDocumentDownloadUrl
} from "~/modules/items/items.server";
import {
  createJobDocumentUploadUrl,
  getJobDocumentDownloadUrl
} from "~/modules/production/production.server";
import {
  createSupplierInteractionDocumentUploadUrl,
  createSupplierInteractionLineDocumentUploadUrl,
  getSupplierInteractionDocumentDownloadUrl,
  getSupplierInteractionLineDocumentDownloadUrl
} from "~/modules/purchasing/purchasing.server";
import {
  createOpportunityDocumentUploadUrl,
  createOpportunityLineDocumentUploadUrl,
  getOpportunityDocumentDownloadUrl,
  getOpportunityLineDocumentDownloadUrl
} from "~/modules/sales/sales.server";
import { ERP_URL } from "~/utils/path";

// No database: the caller's rows and the company bucket are in-memory fakes
// that keep their contents and apply the filters a read sends. An item's page
// is read from its row, so its gate is in `tests/integration/item-document-links`.

const COMPANY = "company-1";
const OTHER = "company-2";
const MODULES = ["documents", "production", "sales", "purchasing"];

type Row = Record<string, unknown>;

/** A caller's client that returns the rows its row-level security shows. */
function rowsClient(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      const filters: [string, unknown][] = [];
      const query = {
        select: () => query,
        eq(column: string, value: unknown) {
          filters.push([column, value]);
          return query;
        },
        maybeSingle: async () => ({
          data:
            (tables[table] ?? []).find((row) =>
              filters.every(([column, value]) => row[column] === value)
            ) ?? null,
          error: null
        })
      };
      return query;
    }
  };
}

/** Storage that holds the keys in `objects`, per bucket, and signs only those. */
function storageClient(objects: Map<string, Set<string>>) {
  return {
    storage: {
      from: (bucket: string) => ({
        createSignedUploadUrl: async (path: string) => ({
          data: {
            path,
            token: "upload",
            signedUrl: `https://storage.test/upload/${bucket}/${path}`
          },
          error: null
        }),
        createSignedUrl: async (path: string, expiresIn: number) =>
          objects.get(bucket)?.has(path)
            ? {
                data: {
                  signedUrl: `https://storage.test/sign/${bucket}/${path}?token=t&expires=${expiresIn}`
                },
                error: null
              }
            : {
                data: null,
                error: { statusCode: "404", message: "Object not found" }
              }
      })
    }
  };
}

const key = (views: string[]) =>
  apiKey(
    Object.fromEntries(
      MODULES.map((module) => [
        module,
        views.includes(module) ? ["view" as const, "create" as const] : []
      ])
    )
  );

const SYSTEM: Actor = { type: "system", onBehalfOf: "user-1" };

function contextOf(
  actor: Actor,
  {
    rows = {},
    objects = new Map()
  }: { rows?: Record<string, Row[]>; objects?: Map<string, Set<string>> } = {}
) {
  const files = storageClient(objects);
  return testContext({
    actor,
    caller: { ...rowsClient(rows), ...files },
    system: files
  });
}

const document = (id: string, companyId: string, path: string | null) => ({
  id,
  companyId,
  name: "Drawing.pdf",
  path
});

const rows = {
  document: [
    document("doc-1", COMPANY, `${COMPANY}/drawing.pdf`),
    document("doc-2", OTHER, `${OTHER}/drawing.pdf`),
    document("doc-3", COMPANY, null)
  ]
};

type Call = (
  ctx: unknown,
  input: unknown
) => Promise<{
  data: unknown;
  error: { category: string } | null;
}>;

describe("a caller without access is refused", () => {
  it.each([
    ["documents", getDocumentDownloadUrl, { documentId: "doc-1" }],
    ["production", getJobDocumentDownloadUrl, { jobId: "j", name: "a.pdf" }],
    [
      "sales",
      getOpportunityDocumentDownloadUrl,
      { opportunityId: "o", name: "a.pdf" }
    ],
    [
      "sales",
      getOpportunityLineDocumentDownloadUrl,
      { lineId: "l", name: "a.pdf" }
    ],
    [
      "purchasing",
      getSupplierInteractionDocumentDownloadUrl,
      { interactionId: "s", name: "a.pdf" }
    ],
    [
      "purchasing",
      getSupplierInteractionLineDocumentDownloadUrl,
      { lineId: "l", name: "a.pdf" }
    ]
  ] as const)(
    "refuses a key without the %s view scope",
    async (module, op, input) => {
      const others = MODULES.filter((m) => m !== module);
      const { data, error } = await (op as never as Call)(
        contextOf(key(others), { rows }),
        input
      );
      expect(data).toBeNull();
      expect(error?.category).toBe("forbidden");
    }
  );

  it("refuses a document the caller's row-level security hides", async () => {
    const { data, error } = await getDocumentDownloadUrl(
      contextOf(key(["documents"]), { rows: { document: [] } }),
      { documentId: "doc-1" }
    );
    expect(data).toBeNull();
    expect(error?.category).toBe("notFound");
  });

  it("refuses another company's document although the caller's client returns it", async () => {
    const { data, error } = await getDocumentDownloadUrl(
      contextOf(key(["documents"]), { rows }),
      { documentId: "doc-2" }
    );
    expect(data).toBeNull();
    expect(error?.category).toBe("notFound");
  });
});

describe("the document link", () => {
  afterEach(() => vi.useRealTimers());

  it("names the caller's company, the document and the user the call is recorded under", async () => {
    const { data, error } = await getDocumentDownloadUrl(
      contextOf(key(["documents"]), { rows }),
      { documentId: "doc-1" }
    );
    expect(error).toBeNull();
    const prefix = `${ERP_URL}/download/`;
    expect(data?.url.startsWith(prefix)).toBe(true);
    expect(data).toEqual({
      documentId: "doc-1",
      name: "Drawing.pdf",
      url: data?.url,
      expiresIn: 3600
    });
    expect(await verifyDownloadToken(data!.url.slice(prefix.length))).toEqual({
      userId: "key-creator",
      companyId: COMPANY,
      documentId: "doc-1"
    });
  });

  it("stops working an hour after it is made", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-18T09:00:00Z") });
    const { data } = await getDocumentDownloadUrl(
      contextOf(key(["documents"]), { rows }),
      { documentId: "doc-1" }
    );
    const token = data!.url.slice(`${ERP_URL}/download/`.length);

    vi.setSystemTime(Date.parse("2026-11-18T10:01:00Z"));
    await expect(verifyDownloadToken(token)).rejects.toBeInstanceOf(
      DownloadTokenExpiredError
    );
  });

  it("is not made for a document with no file", async () => {
    const { data, error } = await getDocumentDownloadUrl(
      contextOf(key(["documents"]), { rows }),
      { documentId: "doc-3" }
    );
    expect(data).toBeNull();
    expect(error?.category).toBe("notFound");
  });
});

describe("record file links", () => {
  const bucket = getCompanyPrivateBucket(COMPANY);

  it("signs, for an hour, the key the upload URL gave the same name", async () => {
    const objects = new Map([[bucket, new Set<string>()]]);
    const ctx = contextOf(SYSTEM, { objects });
    const input = { itemId: "item-1", name: "Bracket rev B.pdf" };

    const upload = await createItemDocumentUploadUrl(ctx, input);
    const uploaded = (upload.data as { path: string }).path;
    objects.get(bucket)!.add(uploaded);

    const { data, error } = await getItemDocumentDownloadUrl(ctx, input);
    expect(error).toBeNull();
    expect(data).toEqual({
      path: uploaded,
      signedUrl:
        "https://storage.test/sign/company-1/company-1/parts/item-1/Bracket%20rev%20B.pdf?token=t&expires=3600&download=Bracket+rev+B.pdf",
      expiresIn: 3600
    });
    expect(uploaded).toBe("company-1/parts/item-1/Bracket rev B.pdf");
  });

  // A download that signs another folder than its upload wrote passes every
  // other case here, since the fake bucket only answers for keys it holds.
  it.each([
    [
      "items",
      createItemDocumentUploadUrl,
      getItemDocumentDownloadUrl,
      { itemId: "r-1" }
    ],
    [
      "production",
      createJobDocumentUploadUrl,
      getJobDocumentDownloadUrl,
      { jobId: "r-1" }
    ],
    [
      "sales opportunity",
      createOpportunityDocumentUploadUrl,
      getOpportunityDocumentDownloadUrl,
      { opportunityId: "r-1" }
    ],
    [
      "sales opportunity line",
      createOpportunityLineDocumentUploadUrl,
      getOpportunityLineDocumentDownloadUrl,
      { lineId: "r-1" }
    ],
    [
      "purchasing interaction",
      createSupplierInteractionDocumentUploadUrl,
      getSupplierInteractionDocumentDownloadUrl,
      { interactionId: "r-1" }
    ],
    [
      "purchasing interaction line",
      createSupplierInteractionLineDocumentUploadUrl,
      getSupplierInteractionLineDocumentDownloadUrl,
      { lineId: "r-1" }
    ]
  ] as const)(
    "%s: signs the key its upload URL wrote",
    async (_name, upload, download, record) => {
      const objects = new Map([[bucket, new Set<string>()]]);
      const ctx = contextOf(SYSTEM, { objects });
      const input = { ...record, name: "Spec sheet.pdf" };

      const uploaded = (
        (await (upload as any)(ctx, input)).data as { path: string }
      ).path;
      objects.get(bucket)!.add(uploaded);

      const { data, error } = await (download as any)(ctx, input);
      expect(error).toBeNull();
      expect(data?.path).toBe(uploaded);
    }
  );

  it("refuses a name that climbs out of the record's folder", async () => {
    const { data, error } = await getItemDocumentDownloadUrl(
      contextOf(SYSTEM),
      { itemId: "item-1", name: "../../item-2/secret.pdf" }
    );
    expect(data).toBeNull();
    expect(error?.category).toBe("validation");
  });

  it("refuses a file that is not there", async () => {
    const { data, error } = await getJobDocumentDownloadUrl(
      contextOf(key(["production"]), {
        objects: new Map([[bucket, new Set()]])
      }),
      { jobId: "job-1", name: "missing.pdf" }
    );
    expect(data).toBeNull();
    expect(error?.category).toBe("notFound");
  });
});
