// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { DocumentFormats } from "./utils/formats";

export interface Email {
  company: Company;
  recipient: {
    firstName?: string;
    lastName?: string;
    email: string;
  };
  sender: {
    firstName: string;
    lastName: string;
    email: string;
  };
  formats: DocumentFormats;
}

export interface PDF {
  meta?: Meta;
  company: Company;
  formats: DocumentFormats;
}

export type Meta = {
  author?: string;
  keywords?: string;
  subject?: string;
};

export type Company = Database["public"]["Views"]["companies"]["Row"];
export type CompanySettings =
  Database["public"]["Tables"]["companySettings"]["Row"];
export type QuoteCustomerDetails =
  Database["public"]["Views"]["quoteCustomerDetails"]["Row"];
export type AccountsPayableBillingAddress =
  Database["public"]["Tables"]["companyAccountsPayableBillingAddress"]["Row"];
export type AccountsReceivableBillingAddress =
  Database["public"]["Tables"]["companyAccountsReceivableBillingAddress"]["Row"];
