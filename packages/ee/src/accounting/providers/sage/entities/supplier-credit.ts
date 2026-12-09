// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { SageMemoSyncerBase } from "./credit-memo";

/**
 * SageSupplierCreditSyncer — Carbon supplier debit memos -> Sage
 * `/purchase_credit_notes`. Shares memo loading, tax resolution, and native
 * void logic with `SageCreditMemoSyncer`.
 */
export class SageSupplierCreditSyncer extends SageMemoSyncerBase {
  protected readonly entityLabel = "Supplier credit";
  protected readonly party = "supplier" as const;
  protected readonly taxDirection = "purchase" as const;
}
