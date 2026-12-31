// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { JSONContent } from "@carbon/react";
import type { DangerousGoodsClassification } from "@carbon/utils/dangerous-goods";
import type {
  DocumentBlock,
  DocumentTheme,
  DocumentValues,
  HeaderOptions,
  ResolvedSection
} from "../../../template";
import type { Company } from "../../../types";
import type { DocumentFormats } from "../../../utils/formats";
import type { PartNumberDisplay } from "../../../utils/part-number";

/** One rental unit on a Delivery Ticket, or one delivered contract line on a
 *  Receiving Report. */
export type PackingSlipRentalUnit = {
  id: string;
  name: string;
  assetReadableId: string | null;
  serialNumber: string | null;
  /** What a contract line delivered; a rental unit is always 1. */
  quantity?: number;
  unitOfMeasure?: string | null;
};

export type PackingSlipDocumentType =
  | "packingSlip"
  | "deliveryTicket"
  | "receivingReport";

/** Everything a Packing Slip block renderer might need. */
export interface PackingSlipData {
  /** The printed document title: the packing slip or the rental delivery ticket title. */
  documentTitle: string;
  /** The number printed in the header, from the template's document texts. */
  documentNumber?: string;
  company: Company;
  formats: DocumentFormats;
  customer:
    | Database["public"]["Tables"]["customer"]["Row"]
    | Database["public"]["Tables"]["supplier"]["Row"];
  customerReference?: string;
  /** A Receiving Report calls `customerReference` the contract number. */
  documentType: PackingSlipDocumentType;
  sourceDocument?: string;
  sourceDocumentId?: string;
  shipment: Database["public"]["Tables"]["shipment"]["Row"];
  shipmentLines: Database["public"]["Views"]["shipmentLines"]["Row"][];
  shippingAddress: Database["public"]["Tables"]["address"]["Row"] | null;
  paymentTerm: { id: string; name: string };
  shippingMethod: { id: string; name: string };
  terms: JSONContent;
  /** Each shipment line's serials or batches, in the order they were assigned. */
  trackedEntitiesByLine: Record<string, PackingSlipTrackedEntity[]>;
  /** What a line prints about its item, keyed by item id. */
  itemFacts?: Record<string, PackingSlipItemFacts>;
  /** A rental shipment's units; when present they replace the shipment lines. */
  rentalUnits?: PackingSlipRentalUnit[];
  /** The classification of each dangerous goods line, by shipment line id. */
  dangerousGoods?: Record<string, DangerousGoodsClassification>;
  /** The company's emergency telephone; printed only beside a dangerous good. */
  emergencyPhone?: string | null;
  thumbnails?: Record<string, string | null>;
  theme: DocumentTheme;
  sections: Record<string, ResolvedSection>;
  vars: Record<string, string>;
  values: DocumentValues;
  headerOptions: HeaderOptions;
  /**
   * The Edit document modal's unsaved display choice for every line, on a
   * preview or download. Absent: each line prints its own choice.
   */
  partNumberDisplayDraft?: PartNumberDisplay;
}

export type BlockRenderer = (args: {
  block: DocumentBlock;
  data: PackingSlipData;
}) => JSX.Element | null;

/** A serial or batch on a shipment line. */
export interface PackingSlipTrackedEntity {
  /** The tracked entity id, encoded in its QR code. */
  id: string;
  /** The serial or batch number printed for it. */
  serialBatch: string;
  /** Its expiry date, ISO `YYYY-MM-DD`. */
  expirationDate?: string | null;
}

/** What a line prints about its item, formatted. */
export interface PackingSlipItemFacts {
  /** Empty when the item's shelf life is not managed. */
  shelfLifeType: string;
  /** The item's custom field values, keyed by field id. */
  customFields: Record<string, string>;
}
