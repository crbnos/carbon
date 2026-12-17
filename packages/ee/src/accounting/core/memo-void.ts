// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * Which providers can VOID a synced credit memo / supplier credit.
 *
 * The sibling declarations for the other two document families live in
 * `core/posting.ts` (`CHARGE_NATIVE_VOID_PROVIDERS`,
 * `REIMBURSEMENT_NATIVE_VOID_PROVIDERS`).
 *
 * Rillet's memo syncers extend `RilletPushOnlyEntitySyncer`, whose
 * `pushToAccounting` calls `deleteRemote` when the local memo is Voided and a
 * mapping exists. QuickBooks' memo syncers delete the CreditMemo or
 * VendorCredit (`pushQboVoids`, `quickbooks-online/entities/void.ts`); one
 * QuickBooks has applied is refused there and parks REMOTE_VOID_REFUSED.
 *
 * Xero is the open hole: its memo syncers have no void, so voiding a
 * Xero-synced credit note leaves it LIVE with nothing failing. Closing it
 * means `Status: "VOIDED"` on the credit note (refused once allocated). It is
 * declared here as a capability set rather than left implied by a bare
 * provider-id comparison in the reconciler, which `no-integration-id-branching`
 * exists to prevent (that check scans raw text, so do not spell such a
 * comparison out in prose here either).
 *
 * Keep this set in step with the memo syncers' void. A provider named here
 * without one has its void silently suppressed as "no active native push
 * mapping to void"; a provider MISSING here that gained one never gets asked.
 */
export const MEMO_NATIVE_VOID_PROVIDERS: ReadonlySet<string> = new Set([
  "rillet",
  "quickbooks"
]);

/** Can this provider void a synced memo at all? */
export function providerSupportsNativeMemoVoid(providerId: string): boolean {
  return MEMO_NATIVE_VOID_PROVIDERS.has(providerId);
}
