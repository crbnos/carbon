// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { typescript } from "../../sources/inputs";

// Every printed page document prints from a base template, so a company can
// edit its words and layout in Settings → Templates, and one record's edit
// reaches its PDF. A page document that lays itself out by hand cannot be
// edited, and the editor shows nothing for it.
//
// The rule: each `packages/documents/src/pdf/*PDF.tsx` renders `<DocumentPage>`
// (`./blocks/DocumentPage`), which resolves the template's blocks.
//
// The labels are exempt: a label prints on label stock at a size chosen at
// print time, and the tracking label has its own block template
// (`productLabelBlocks`). The partial ID tag is a label of one fixed 4x6
// layout, shared line for line with its ZPL (`partialIdTagLines`). `pending` lists the hand-built documents not moved
// yet; each move deletes its line.
export const pdfResolvesTemplate = defineCheck({
  files: typescript,
  id: "pdf-resolves-template",
  description:
    "A page document PDF renders DocumentPage, so it prints from the company's template",
  provenance: {
    deprecates: "a page document PDF laid out by hand",
    replacedBy:
      "a block registry rendered by DocumentPage, with its texts in the catalog (@carbon/documents)",
    since: "2026-12-22",
    guards: {
      rule: "packages/documents/docs/document-template-customizer.md",
      reason:
        "a hand-built document cannot be edited in Settings → Templates, and a record's edit does not reach its PDF"
    }
  },
  rule() {
    const pageDocument = /^packages\/documents\/src\/pdf\/(\w+PDF)\.tsx$/;
    const labels = new Set([
      "KanbanLabelPDF",
      "StorageUnitLabelPDF",
      "ProductLabelPDF",
      "PartialIdTagPDF",
      "PickLabelPDF"
    ]);
    const pending = new Set([
      "ContractFinancingRequestPDF",
      "BatchListPDF",
      "ProjectReaderPDF"
    ]);

    return (file, contents) => {
      const name = pageDocument.exec(file)?.[1];
      if (!name || labels.has(name) || pending.has(name)) return [];
      if (/<DocumentPage[\s/>]/.test(contents)) return [];
      const violation: Violation = {
        file,
        line: 1,
        snippet: name,
        message: `Render ${name} through DocumentPage with a block registry, so it prints from the company's template`
      };
      return [violation];
    };
  }
});
