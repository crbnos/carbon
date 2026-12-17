// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type {
  SalesInvoiceState,
  SalesInvoiceStateFields
} from "~/modules/invoicing/invoicing.utils";
import type {
  getRentableFleetAssets,
  getRentalAgreementCharges,
  getRentalAgreementContacts,
  getRentalAgreementDeposits,
  getRentalAgreementLines,
  getRentalAgreementRelatedDocuments,
  getRentalBillingPeriods
} from "../../sales.service";
import type { LeasePolicy } from "../../sales.utils";

type Enums = Database["public"]["Enums"];

export type RentalAgreementStatusType = Enums["rentalAgreementStatus"];
export type RentalAgreementLineStatusType = Enums["rentalAgreementLineStatus"];
export type RentalBillingPeriodStatusType = Enums["rentalBillingPeriodStatus"];

export type RentalAgreement =
  Database["public"]["Views"]["rentalAgreements"]["Row"];

export type RentalAgreementListItem = RentalAgreement;

export type RentalAgreementLine = NonNullable<
  Awaited<ReturnType<typeof getRentalAgreementLines>>["data"]
>[number];

export type RentalAgreementCharge = NonNullable<
  Awaited<ReturnType<typeof getRentalAgreementCharges>>["data"]
>[number];

export type RentalBillingPeriod = NonNullable<
  Awaited<ReturnType<typeof getRentalBillingPeriods>>["data"]
>[number];

export type RentalAgreementContact = NonNullable<
  Awaited<ReturnType<typeof getRentalAgreementContacts>>["data"]
>[number];

export type RentalAgreementDeposit = NonNullable<
  Awaited<ReturnType<typeof getRentalAgreementDeposits>>["data"]
>[number];

export type RentableFleetAsset = NonNullable<
  Awaited<ReturnType<typeof getRentableFleetAssets>>["data"]
>[number];

/** A billed period's or charge's invoice, keyed by `salesInvoiceLineId`.
 *  `automationHoldReason` is set when the daily run left it as a draft. */
export type RentalInvoiceLinks = Record<
  string,
  {
    id: string;
    invoiceId: string | null;
    dateIssued: string | null;
    totalAmount: number | null;
    /** Decided by the loader at the server's time. */
    state: SalesInvoiceState;
  } & SalesInvoiceStateFields
>;

/** What a Draft line is derecognized at, for the Activate preview: the
 *  fleet unit's book value. (It is priced at its own rate, on the line.) */
export type RentalLeaseLineInputs = {
  carryingAmount: number | null;
  acquisitionCost: number | null;
  accumulatedDepreciation: number | null;
};

type RelatedDocuments = NonNullable<
  Awaited<ReturnType<typeof getRentalAgreementRelatedDocuments>>["data"]
>;
export type RentalAgreementShipment = RelatedDocuments["shipments"][number];
export type RentalAgreementReceipt = RelatedDocuments["receipts"][number];

/** The shell route's loader data, read by every section through
 *  `useRouteData(path.to.rentalAgreement(id))`. */
export type RentalAgreementRouteData = {
  rentalAgreement: RentalAgreement;
  lines: RentalAgreementLine[];
  charges: RentalAgreementCharge[];
  periods: RentalBillingPeriod[];
  deposits: RentalAgreementDeposit[];
  /** The deposits could not be read, so `deposits` is empty but may not be. */
  depositsFailed: boolean;
  /** Contacts other than the primary contact, in order. Null when they could
   *  not be read (a Closed or Cancelled agreement only). */
  contacts: RentalAgreementContact[] | null;
  shipments: RentalAgreementShipment[];
  receipts: RentalAgreementReceipt[];
  rentableAssets: RentableFleetAsset[];
  invoiceLinks: RentalInvoiceLinks;
  /** The customer contact's email; null when there is none to send to. */
  contactEmail: string | null;
  leasePolicy: LeasePolicy;
  /** Keyed by line id; Draft agreements only. */
  leaseInputs: Record<string, RentalLeaseLineInputs>;
};
