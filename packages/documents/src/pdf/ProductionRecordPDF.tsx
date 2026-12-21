// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  DocumentTemplate,
  ResolvedSection,
  ValueCollector
} from "../template";
import {
  documentValues,
  productionRecordTexts,
  resolveTemplate
} from "../template";
import type { PDF } from "../types";
import { documentChrome } from "./blocks/documentChrome";
import { DocumentPage } from "./blocks/DocumentPage";
import {
  buildProductionRecordVars,
  PRODUCTION_RECORD_TABLE_BLOCKS,
  type ProductionRecordPdfData,
  type ProductionRecordPrint,
  productionRecordBlockRegistry
} from "./blocks/productionRecord";

export interface ProductionRecordPDFProps extends PDF, ProductionRecordPrint {
  template?: DocumentTemplate | null;
  sections?: Record<string, ResolvedSection>;
  valueCollector?: ValueCollector;
}

// The renderer formats every value; the template holds only the words around them.
const ProductionRecordPDF = ({
  company,
  formats,
  meta,
  template,
  sections = {},
  valueCollector,
  footerDocumentId,
  ...print
}: ProductionRecordPDFProps) => {
  const resolved = resolveTemplate("productionRecord", template ?? null);
  const values = documentValues(resolved.settings.valueEdits, valueCollector);
  const vars = values.document(buildProductionRecordVars(print));
  const chrome = documentChrome({
    texts: productionRecordTexts.document,
    template: resolved,
    vars,
    sections
  });
  // A hidden section leaves no gap in the numbers.
  const sectionNumbers = Object.fromEntries(
    chrome.visibleBlocks
      .filter((block) =>
        Object.hasOwn(PRODUCTION_RECORD_TABLE_BLOCKS, block.type)
      )
      .map((block, index) => [block.id, index + 1])
  );
  const data: ProductionRecordPdfData = {
    ...print,
    documentTitle: chrome.documentTitle,
    company,
    formats,
    sectionNumbers,
    theme: resolved.theme,
    sections,
    vars,
    values,
    headerOptions: chrome.headerOptions
  };
  return (
    <DocumentPage
      chrome={chrome}
      template={resolved}
      meta={meta}
      keywords="production record"
      footerDocumentId={footerDocumentId}
      registry={productionRecordBlockRegistry}
      data={data}
    />
  );
};

export default ProductionRecordPDF;
