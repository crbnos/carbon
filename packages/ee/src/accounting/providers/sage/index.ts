// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { ProviderID } from "../../core/models";
import { type SyncerRegistry, SyncFactory } from "../../core/sync";
import { SageBillSyncer } from "./entities/bill";
import { SageChargeSyncer } from "./entities/charge";
import { SageCreditMemoSyncer } from "./entities/credit-memo";
import { SageCustomerSyncer } from "./entities/customer";
import { SageSalesInvoiceSyncer } from "./entities/invoice";
import { SageItemSyncer } from "./entities/item";
import { SageJournalEntrySyncer } from "./entities/journal-entry";
import { SagePaymentSyncer } from "./entities/payment";
import { SageReimbursementSyncer } from "./entities/reimbursement";
import { SageSupplierCreditSyncer } from "./entities/supplier-credit";
import { SageVendorSyncer } from "./entities/vendor";

export * from "./entities/bill";
export * from "./entities/charge";
export * from "./entities/credit-memo";
export * from "./entities/customer";
export * from "./entities/invoice";
export * from "./entities/item";
export * from "./entities/journal-entry";
export * from "./entities/payment";
export * from "./entities/reimbursement";
export * from "./entities/shared";
export * from "./entities/supplier-credit";
export * from "./entities/vendor";
export * from "./models";
export * from "./provider";

/**
 * Every syncer Sage Accounting implements, keyed by entity type. Registered
 * with `SyncFactory` at module load so any consumer importing
 * `@carbon/ee/accounting` can resolve all 11 syncers.
 */
export const sageSyncerRegistry: SyncerRegistry = {
  // Master Data
  customer: SageCustomerSyncer,
  vendor: SageVendorSyncer,
  item: SageItemSyncer,

  // Transaction Data
  invoice: SageSalesInvoiceSyncer,
  bill: SageBillSyncer,
  charge: SageChargeSyncer,
  creditMemo: SageCreditMemoSyncer,
  supplierCredit: SageSupplierCreditSyncer,
  reimbursement: SageReimbursementSyncer,
  journalEntry: SageJournalEntrySyncer,
  payment: SagePaymentSyncer
};

SyncFactory.register(ProviderID.SAGE, sageSyncerRegistry);
