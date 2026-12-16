// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { JSONContent } from "@carbon/react";
import type {
  DocumentBlock,
  DocumentTheme,
  DocumentValues,
  HeaderOptions,
  ResolvedSection
} from "../../../template";
import type {
  AccountsPayableBillingAddress,
  Company,
  CompanySettings
} from "../../../types";
import { type DocumentFormats } from "../../../utils/formats";
import type { PartNumberDisplay } from "../../../utils/part-number";

/** Who approved the order, for the `order.approved*` merge fields. */
export interface PurchaseOrderApproval {
  approvedBy: string | null;
  /** The business day of the decision, `YYYY-MM-DD`. */
  approvedDate: string;
  /** The approver's signature as a data URL, when one was on file. */
  signature?: string | null;
}

/** Everything a Purchase Order block renderer might need. */
export interface PurchaseOrderData {
  company: Company;
  companySettings?: CompanySettings | null;
  formats: DocumentFormats;
  purchaseOrder: Database["public"]["Views"]["purchaseOrders"]["Row"];
  purchaseOrderLines: Database["public"]["Views"]["purchaseOrderLines"]["Row"][];
  purchaseOrderLocations: Database["public"]["Views"]["purchaseOrderLocations"]["Row"];
  accountsPayableBillingAddress?: AccountsPayableBillingAddress | null;
  paymentTerms: { id: string; name: string }[];
  terms: JSONContent;
  thumbnails?: Record<string, string | null>;
  theme: DocumentTheme;
  sections: Record<string, ResolvedSection>;
  currencyCode: string | null;
  approval?: PurchaseOrderApproval | null;
  numberFormatter: Intl.NumberFormat;
  /** Unit-price COLUMN only — a rate, not a settlement amount. */
  rateFormatter: Intl.NumberFormat;
  vars: Record<string, string>;
  values: DocumentValues;
  headerOptions: HeaderOptions;
  /** The printed document title, from the template's document texts. */
  documentTitle: string;
  /** The printed document number; absent when the user hid it. */
  documentNumber?: string;
  /**
   * The Edit document modal's unsaved display choice for every line, on a
   * preview or download. Absent: each line prints its own choice.
   */
  partNumberDisplayDraft?: PartNumberDisplay;
}

export type BlockRenderer = (args: {
  block: DocumentBlock;
  data: PurchaseOrderData;
}) => JSX.Element | null;
