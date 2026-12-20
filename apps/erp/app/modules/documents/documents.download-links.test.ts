// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  DownloadTokenExpiredError,
  verifyDownloadToken
} from "@carbon/auth/download-token.server";
import { NotFoundRefusal } from "@carbon/database/refusal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { documentLink } from "~/modules/documents/documents.service";
import { ERP_URL } from "~/utils/path";

// Who reads the document, and in which company, is in
// `tests/integration/documents/document-download-links.test.ts`.

const caller = { userId: "key-creator", companyId: "company-1" };
const drawing = {
  id: "doc-1",
  name: "Drawing.pdf",
  path: "company-1/drawing.pdf"
};
const prefix = `${ERP_URL}/download/`;

describe("the document link", () => {
  afterEach(() => vi.useRealTimers());

  it("names the caller's company, the document and the user the call is recorded under", async () => {
    const link = await documentLink(caller, drawing);
    if (link instanceof NotFoundRefusal) throw link;

    expect(link).toEqual({
      documentId: "doc-1",
      name: "Drawing.pdf",
      url: expect.stringMatching(`^${prefix}`),
      expiresIn: 3600
    });
    expect(await verifyDownloadToken(link.url.slice(prefix.length))).toEqual({
      userId: "key-creator",
      companyId: "company-1",
      documentId: "doc-1"
    });
  });

  it("stops working an hour after it is made", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-18T09:00:00Z") });
    const link = await documentLink(caller, drawing);
    if (link instanceof NotFoundRefusal) throw link;

    vi.setSystemTime(Date.parse("2026-11-18T10:01:00Z"));
    await expect(
      verifyDownloadToken(link.url.slice(prefix.length))
    ).rejects.toBeInstanceOf(DownloadTokenExpiredError);
  });

  it("is not made for a document with no file", async () => {
    expect(await documentLink(caller, { ...drawing, path: "" })).toBeInstanceOf(
      NotFoundRefusal
    );
  });
});
