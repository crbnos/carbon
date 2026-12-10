// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * Stable public facade for the server-only Ramp integration service.
 *
 * Keep public exports here so @carbon/ee/ramp.server consumers retain the same
 * contract while implementation domains remain independently maintainable.
 */

export type { RampAccountMapping, RampGlAccount } from "./chart-of-accounts";
export {
  chunk,
  diffChartOfAccounts,
  pushChartOfAccounts,
  RAMP_ACCOUNTS_BATCH_SIZE,
  rampClassificationForClass,
  toRampGlAccountPayload
} from "./chart-of-accounts";
export type { RampOAuthApp } from "./connection";
export {
  advanceRampCursor,
  buildRampClient,
  clearRampConnectionMetadata,
  ensureRampConnection,
  exchangeRampOAuthCode,
  getRampIntegration,
  planRampCallbackApp,
  readStoredRampEnvironment,
  readStoredRampMetadata,
  resolveRampOAuthApp
} from "./connection";
export type {
  RampCostCenterMapping,
  RampCostCenterOption,
  RampRemoteFieldOption
} from "./cost-centers";
export {
  buildCostCenterFieldBody,
  buildCostCenterOptionsBody,
  costCenterFingerprint,
  diffCostCenterOptions,
  ensureCostCenterDimension,
  pushCostCenters
} from "./cost-centers";
export type { RampProjectMapping, RampProjectOption } from "./projects";
export {
  buildProjectFieldBody,
  buildProjectOptionsBody,
  diffProjectOptions,
  ensureProjectDimension,
  projectFingerprint,
  pushProjects
} from "./projects";
export type {
  RampPurchaseOrderBatch,
  RampVendorResolution,
  RampVendorSupplier
} from "./spend";
export {
  prepareRampPurchaseOrderBatch,
  prepareRampVendorResolution,
  resolveOrCreateRampSpendVendor
} from "./spend";
export {
  CARD_MERCHANT_SUPPLIER_TYPE,
  resolveEmployeeSupplier,
  resolveMerchantSupplier,
  resolveRampSupplier
} from "./suppliers";
export {
  buildSyncConfirmBody,
  confirmSyncs,
  missingSyncObjectIds
} from "./sync-confirmation";
export {
  completeWebhookVerification,
  ensureRampWebhook,
  RAMP_WEBHOOK_EVENT_TYPES
} from "./webhooks";
