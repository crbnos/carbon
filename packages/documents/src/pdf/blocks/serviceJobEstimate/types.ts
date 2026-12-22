// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  DocumentBlock,
  DocumentValues,
  HeaderOptions,
  ResolvedSection
} from "../../../template";
import type { Company } from "../../../types";

/** One priced line of the estimate, already formatted by the route. */
export interface ServiceJobEstimateLine {
  /** The estimate line's id, so one document can change the row's values. */
  id?: string;
  description: string;
  quantity: string;
  unitPrice: string;
  amount: string;
  /** A Labor line: its quantity is hours and its price is per hour. */
  isLabor?: boolean;
}

export interface ServiceJobEstimate {
  serviceJobId: string;
  /** The day the estimate was printed, formatted. */
  date: string;
  customerName: string | null;
  siteName: string | null;
  siteAddress: string | null;
  itemName: string | null;
  serial: string | null;
  laborWarranty: string | null;
  partsWarranty: string | null;
  lines: ServiceJobEstimateLine[];
  total: string;
}

/** Everything a Service Estimate block renderer needs. */
export interface ServiceJobEstimateData {
  company: Company;
  estimate: ServiceJobEstimate;
  sections: Record<string, ResolvedSection>;
  vars: Record<string, string>;
  values: DocumentValues;
  headerOptions: HeaderOptions;
  /** The printed document title, from the template's document texts. */
  documentTitle: string;
  /** The printed document number; absent when the user hid it. */
  documentNumber?: string;
}

export type BlockRenderer = (args: {
  block: DocumentBlock;
  data: ServiceJobEstimateData;
}) => JSX.Element | null;
