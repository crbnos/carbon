// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type {
  DocumentBlock,
  DocumentTheme,
  DocumentValues,
  HeaderOptions,
  ResolvedSection
} from "../../../template";
import type { Company } from "../../../types";
import { type DocumentFormats } from "../../../utils/formats";

/** Everything a Stock Transfer block renderer might need. */
export interface StockTransferData {
  /** The printed document title. */
  documentTitle: string;
  /** The printed document number; absent when the user hid it. */
  documentNumber?: string;
  company: Company;
  formats: DocumentFormats;
  stockTransfer: Database["public"]["Tables"]["stockTransfer"]["Row"];
  stockTransferLines: Database["public"]["Views"]["stockTransferLines"]["Row"][];
  location: Database["public"]["Tables"]["location"]["Row"];
  thumbnails?: Record<string, string | null>;
  theme: DocumentTheme;
  sections: Record<string, ResolvedSection>;
  vars: Record<string, string>;
  values: DocumentValues;
  headerOptions: HeaderOptions;
}

export type BlockRenderer = (args: {
  block: DocumentBlock;
  data: StockTransferData;
}) => JSX.Element | null;
