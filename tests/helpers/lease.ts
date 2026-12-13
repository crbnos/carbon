// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A live-database company with the lessee lease accounts mapped, an accounting
// cutover of 2026-01-01, and one Draft lease with its assets and their payment
// rows. Each asset defaults to the spec's worked example (36 months from
// 2027-01-01, 10,000 a month in arrears, 6 %, no escalation).

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { OPTIONAL_DEFAULT_ROLES } from "@carbon/database/journal-posting-status";
import { generateLeasePayments } from "@carbon/utils/lease-math";
import {
  insertCompany,
  locationOf,
  newCompany,
  USER,
  seedBatch
} from "./company";
import type { Db } from "./database";

export type LeaseFixtureAsset = {
  paymentAmount?: number; // default 10,000
  fairValue?: number | null;
  economicLifeMonths?: number | null;
  purchaseOptionAmount?: number | null;
  purchaseOptionReasonablyCertain?: boolean;
  ownershipTransfers?: boolean;
  serialNumber?: string | null;
};

export type LeaseFixtureOptions = LeaseFixtureAsset & {
  /** Default 2027-01-01; it is also the invoice-from date. */
  commencementDate?: string;
  /** Default 2029-12-31; null is open-ended (rows cut through 2027-03-01). */
  endDate?: string | null;
  timing?: "Advance" | "Arrears"; // default Arrears
  annualEscalationPercent?: number; // default 0
  /** The leased assets; default one, from the asset options above. */
  assets?: LeaseFixtureAsset[];
};

const ACCOUNTS = {
  other: "Asset",
  rou: "Asset",
  accumulated: "Asset",
  liability: "Liability",
  opex: "Expense",
  amortization: "Expense",
  interest: "Expense",
  gain: "Revenue",
  loss: "Expense",
  ppe: "Asset"
} as const;

export type LeaseAccount = keyof typeof ACCOUNTS;

export async function createLease(db: Db, options: LeaseFixtureOptions = {}) {
  const commencementDate = options.commencementDate ?? "2027-01-01";
  const endDate =
    options.endDate === undefined ? "2029-12-31" : options.endDate;
  const timing = options.timing ?? "Arrears";
  const annualEscalationPercent = options.annualEscalationPercent ?? 0;
  const company = newCompany<LeaseAccount>();
  const { prefix, companyId } = company;
  const supplierId = `${prefix}-supplier`;
  const locationId = `${prefix}-location`;
  const assetClassId = `${prefix}-class`;
  const leaseId = `${prefix}-lease`;
  const assets = options.assets ?? [options];
  const lineIds = assets.map((_, index) => `${prefix}-line-${index}`);

  const accounts = Object.fromEntries(
    Object.keys(ACCOUNTS).map((name) => [
      name,
      company.account(name as LeaseAccount)
    ])
  ) as Record<LeaseAccount, string>;

  await seedBatch({ db }, async (trx) => {
    await insertCompany(trx, company, {
      accounts: ACCOUNTS,
      defaults: {
        ...Object.fromEntries(
          OPTIONAL_DEFAULT_ROLES.map((column) => [column, "other" as const])
        ),
        otherwise: "other",
        rightOfUseAssetAccount: "rou",
        accumulatedRightOfUseAmortizationAccount: "accumulated",
        leaseLiabilityAccount: "liability",
        operatingLeaseExpenseAccount: "opex",
        variableLeaseExpenseAccount: "opex",
        rightOfUseAmortizationExpenseAccount: "amortization",
        leaseInterestExpenseAccount: "interest",
        assetGainOnDisposalAccount: "gain",
        assetLossOnDisposalAccount: "loss"
      },
      cutover: "2026-01-01",
      sequences: {
        lease: "LSE",
        leaseRun: "LR",
        fixedAsset: "FA",
        purchaseInvoice: "PI",
        journalEntry: "JE-"
      }
    });
    await trx
      .insertInto("supplier")
      .values({ id: supplierId, name: prefix, companyId })
      .execute();
    await trx
      .insertInto("location")
      .values(locationOf(company, locationId))
      .execute();
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: assetClassId,
        name: "Machinery",
        assetAccountId: accounts.ppe,
        accumulatedDepreciationAccountId: accounts.ppe,
        depreciationExpenseAccountId: accounts.other,
        writeOffAccountId: accounts.other,
        writeDownAccountId: accounts.other,
        lossOnDisposalAccountId: accounts.loss,
        gainOnDisposalAccountId: accounts.gain,
        companyId,
        createdBy: USER
      })
      .execute();

    await trx
      .insertInto("lease")
      .values({
        id: leaseId,
        leaseId: "LSE-TEST",
        name: "Forklift FL-12",
        supplierId,
        locationId,
        commencementDate,
        endDate,
        invoiceFromDate: commencementDate,
        paymentFrequency: "Monthly",
        paymentTiming: timing,
        annualEscalationPercent,
        discountRate: 6,
        currencyCode: "USD",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("leaseLine")
      .values(
        assets.map((asset, index) => ({
          id: lineIds[index],
          leaseId,
          description: `Forklift FL-${12 + index}`,
          paymentAmount: asset.paymentAmount ?? 10000,
          fairValue: asset.fairValue ?? null,
          economicLifeMonths: asset.economicLifeMonths ?? null,
          purchaseOptionAmount: asset.purchaseOptionAmount ?? null,
          purchaseOptionReasonablyCertain:
            asset.purchaseOptionReasonablyCertain ?? false,
          ownershipTransfers: asset.ownershipTransfers ?? false,
          serialNumber: asset.serialNumber ?? null,
          sortOrder: index + 1,
          companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("leasePayment")
      .values(
        assets.flatMap((asset, index) =>
          generateLeasePayments({
            commencementDate,
            endDate,
            through: endDate ? undefined : "2027-03-01",
            paymentAmount: asset.paymentAmount ?? 10000,
            frequency: "Monthly",
            timing,
            annualEscalationPercent,
            purchaseOptionAmount: asset.purchaseOptionReasonablyCertain
              ? (asset.purchaseOptionAmount ?? 0)
              : 0,
            decimals: 2
          }).map((row) => ({
            ...row,
            leaseId,
            leaseLineId: lineIds[index]!,
            status: "Pending" as const,
            companyId,
            createdBy: USER
          }))
        )
      )
      .execute();
  });

  const ctx = { db, companyId, userId: USER, companyGroupId: company.groupId };

  return {
    db,
    ctx,
    companyId,
    leaseId,
    lineIds,
    supplierId,
    assetClassId,
    accounts
  };
}

/** Marks the lease run rows dated on or before `through` Posted, as a posted
 *  lease run would. */
export async function postScheduleThrough(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; leaseId: string; through: string }
): Promise<void> {
  await db
    .updateTable("revenueRecognitionSchedule")
    .set({ status: "Posted" })
    .where("companyId", "=", args.companyId)
    .where("leaseId", "=", args.leaseId)
    .where("scheduledDate", "<=", args.through)
    .execute();
}

export type Lease = Awaited<ReturnType<typeof createLease>>;
