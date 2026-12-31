// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { JSONContent } from "@carbon/react";
import type { DocumentTemplate, ResolvedSection } from "../template";
import {
  documentValues,
  packingSlipTexts,
  resolveTemplate,
  type ValueCollector
} from "../template";
import type { PDF } from "../types";
import type { PartNumberDisplay } from "../utils/part-number";
import { resolveRegistrationLine } from "../utils/shared";
import { documentChrome } from "./blocks/documentChrome";
import { DocumentPage } from "./blocks/DocumentPage";
import type {
  PackingSlipData,
  PackingSlipDocumentType,
  PackingSlipItemFacts,
  PackingSlipRentalUnit,
  PackingSlipTrackedEntity
} from "./blocks/packingSlip";
import {
  buildPackingSlipVars,
  packingSlipBlockRegistry
} from "./blocks/packingSlip";

interface PackingSlipProps extends PDF {
  valueCollector?: ValueCollector;
  customer:
    | Database["public"]["Tables"]["customer"]["Row"]
    | Database["public"]["Tables"]["supplier"]["Row"];
  customerReference?: string;
  sourceDocument?: string;
  sourceDocumentId?: string;
  shipment: Database["public"]["Tables"]["shipment"]["Row"];
  shipmentLines: Database["public"]["Views"]["shipmentLines"]["Row"][];
  shippingAddress: Database["public"]["Tables"]["address"]["Row"] | null;
  paymentTerm: { id: string; name: string };
  shippingMethod: { id: string; name: string };
  terms: JSONContent;
  trackedEntitiesByLine: Record<string, PackingSlipTrackedEntity[]>;
  /** What a line prints about its item, keyed by item id. */
  itemFacts?: Record<string, PackingSlipItemFacts>;
  rentalUnits?: PackingSlipRentalUnit[];
  /** The classification of each dangerous goods line, by shipment line id. */
  dangerousGoods?: PackingSlipData["dangerousGoods"];
  /** The company's emergency telephone, for a slip that lists a dangerous good. */
  emergencyPhone?: PackingSlipData["emergencyPhone"];
  thumbnails?: Record<string, string | null>;
  template?: DocumentTemplate | null;
  sections?: Record<string, ResolvedSection>;
  /** Which title prints, and what the customer reference is called. */
  documentType?: PackingSlipDocumentType;
  /** The Edit document modal's unsaved display choice for every line. */
  partNumberDisplayDraft?: PartNumberDisplay;
}

const PackingSlipPDF = ({
  valueCollector,
  company,
  customer,
  meta,
  customerReference,
  sourceDocument,
  sourceDocumentId,
  shipment,
  shipmentLines,
  shippingAddress,
  terms,
  paymentTerm,
  shippingMethod,
  documentType = "packingSlip",
  formats,
  trackedEntitiesByLine,
  itemFacts,
  rentalUnits,
  dangerousGoods: classifications,
  emergencyPhone,
  thumbnails,
  template,
  sections = {},
  partNumberDisplayDraft
}: PackingSlipProps) => {
  const resolved = resolveTemplate("packingSlip", template);
  const { theme, settings, footerSectionId } = resolved;
  // A Delivery Ticket and a Receiving Report print no dangerous goods
  // description, and so no emergency telephone, whatever the caller passes.
  const dangerousGoods =
    documentType === "packingSlip" ? classifications : undefined;

  const values = documentValues(settings.valueEdits, valueCollector);
  const vars = values.document(
    buildPackingSlipVars({
      shipment,
      shipmentLines,
      dangerousGoods,
      emergencyPhone,
      customer,
      customerReference,
      sourceDocument,
      sourceDocumentId,
      shippingAddress,
      shippingMethod,
      paymentTerm,
      company,
      formats
    })
  );
  const chrome = documentChrome({
    texts: packingSlipTexts.document,
    template: resolved,
    vars,
    sections
  });
  const { dt, documentNumber, headerOptions } = chrome;
  const documentTitle = dt(
    documentType === "deliveryTicket"
      ? "rentalTitle"
      : documentType === "receivingReport"
        ? "receivingReportTitle"
        : "title"
  );

  const registration = resolveRegistrationLine({
    company,
    footerSectionId,
    sections,
    settings,
    vars
  });

  const data: PackingSlipData = {
    documentTitle,
    documentNumber,
    company,
    formats,
    customer,
    customerReference,
    documentType,
    sourceDocument,
    sourceDocumentId,
    shipment,
    shipmentLines,
    shippingAddress,
    paymentTerm,
    shippingMethod,
    terms,
    trackedEntitiesByLine,
    itemFacts,
    rentalUnits,
    dangerousGoods,
    emergencyPhone,
    thumbnails,
    theme,
    sections,
    values,
    vars,
    headerOptions,
    partNumberDisplayDraft
  };

  return (
    <DocumentPage
      chrome={{ ...chrome, documentTitle }}
      template={resolved}
      meta={meta}
      keywords="packing slip"
      footerDocumentId={shipment?.shipmentId}
      footerLabel={registration.label}
      showRegistrationLine={registration.show}
      registry={packingSlipBlockRegistry}
      data={data}
    />
  );
};

export default PackingSlipPDF;
