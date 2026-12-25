// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { pdfResolvesTemplate } from "./pdf-resolves-template";

const handBuilt = `export function InvoicePDF() {
  return <Document><Page size="A4"><Text>Invoice</Text></Page></Document>;
}`;

const fromTemplate = `import { DocumentPage } from "./blocks/DocumentPage";
export function QuotePDF() {
  return (
    <DocumentPage
      template={template}
    />
  );
}`;

const scan = (file: string, contents: string) =>
  pdfResolvesTemplate.scan(file, contents).map((v) => v.snippet);

describe("pdfResolvesTemplate", () => {
  it("pdf-resolves-template flags a page document that does not resolve a template", () => {
    expect(
      scan("packages/documents/src/pdf/InvoicePDF.tsx", handBuilt)
    ).toEqual(["InvoicePDF"]);
  });

  it("does not flag a page document that renders DocumentPage", () => {
    expect(
      scan("packages/documents/src/pdf/QuotePDF.tsx", fromTemplate)
    ).toEqual([]);
  });

  it("does not flag a label", () => {
    expect(
      scan("packages/documents/src/pdf/KanbanLabelPDF.tsx", handBuilt)
    ).toEqual([]);
  });

  it("does not flag a file outside the page documents", () => {
    expect(
      scan("packages/documents/src/pdf/blocks/quote/HeaderBlock.tsx", handBuilt)
    ).toEqual([]);
  });
});
