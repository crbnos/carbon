// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DocumentTemplate, ResolvedSection } from "../template";
import {
  documentValues,
  resolveTemplate,
  serviceJobEstimateTexts,
  type ValueCollector
} from "../template";
import type { PDF } from "../types";
import { documentChrome } from "./blocks/documentChrome";
import { DocumentPage } from "./blocks/DocumentPage";
import type {
  ServiceJobEstimate,
  ServiceJobEstimateData
} from "./blocks/serviceJobEstimate";
import {
  buildServiceJobEstimateVars,
  serviceJobEstimateBlockRegistry
} from "./blocks/serviceJobEstimate";

export type {
  ServiceJobEstimate,
  ServiceJobEstimateLine
} from "./blocks/serviceJobEstimate";

interface ServiceJobEstimatePDFProps extends Omit<PDF, "formats"> {
  valueCollector?: ValueCollector;
  /** The estimate's values, formatted by the caller in the document's formats. */
  estimate: ServiceJobEstimate;
  template?: DocumentTemplate | null;
  sections?: Record<string, ResolvedSection>;
}

/**
 * A service job's estimate: the customer, the site, the unit and its
 * warranty, then the estimate lines at their prices, and the total.
 */
export const ServiceJobEstimatePDF = ({
  valueCollector,
  company,
  meta,
  estimate,
  template,
  sections = {}
}: ServiceJobEstimatePDFProps) => {
  const resolved = resolveTemplate("serviceJobEstimate", template);
  const { settings } = resolved;

  const values = documentValues(settings.valueEdits, valueCollector);
  const vars = values.document(
    buildServiceJobEstimateVars({ estimate, company })
  );
  const chrome = documentChrome({
    texts: serviceJobEstimateTexts.document,
    template: resolved,
    vars,
    sections
  });
  const { documentTitle, documentNumber, headerOptions } = chrome;

  const data: ServiceJobEstimateData = {
    company,
    estimate,
    sections,
    vars,
    values,
    headerOptions,
    documentTitle,
    documentNumber
  };

  return (
    <DocumentPage
      chrome={chrome}
      template={resolved}
      meta={meta}
      keywords="service estimate"
      title={`${documentTitle} ${estimate.serviceJobId}`}
      footerDocumentId={estimate.serviceJobId}
      registry={serviceJobEstimateBlockRegistry}
      data={data}
    />
  );
};

export default ServiceJobEstimatePDF;
