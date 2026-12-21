# Accounting sync

How Carbon mirrors its parties, documents, payments and journals into Xero, QuickBooks Online and Rillet.

## The rules are the test titles

```bash
# The engine, the providers' mappers, tax, costing, the sync switch
cd packages/ee && pnpm exec vitest list src/accounting
# The ledger, the reconciler, the sweeps, the subscription invariant
cd packages/jobs && pnpm exec vitest list src/inngest/functions/integrations/accounting \
  src/inngest/functions/integrations/reconcile src/inngest/functions/events/subscriptions-mapping
# Tenant scoping, bill costing, payment push and pull, the drain while sync is off, retries and crashes
cd tests && pnpm exec vitest list integration/integrations/accounting-sync \
  integration/integrations/accounting-sync-journals.test.ts
```

- The reconciler's decision table is `reconcile-golden.test.ts`; change it with the decision.
- No provider sandbox runs in CI. A payload marked `VERIFY` in a provider file is unconfirmed.

## Rules no test proves yet

- One tenant whose steps fail never stops a cron for the tenants after it (`runIsolatedCompanyStep`).
- An operation claimed `MAX_SYNC_OPERATION_ATTEMPTS` times parks as Failed (`drainSyncOperations`).
- Period close passes "External GL sync complete" only when every journal of the period has a terminal disposition for every active integration, and no invoice, bill, credit or payment posted in the period has a Failed or Warning latest operation (`getPeriodExternalGlSyncReadiness`; the documents: `tests/integration/accounting/period-close-external-sync.test.ts`).
- A void reaches Rillet and Xero (`pushXeroVoids`), and a refused one parks REMOTE_VOID_REFUSED; Xero has no memo void (`MEMO_NATIVE_VOID_PROVIDERS`). QuickBooks voids (`pushQboVoids`, `voidRemotePayment`) are proved in `tests/integration/integrations/accounting-sync/qbo-void.ee.test.ts`.
- A files operation sends nothing once `sendAttachments` is off or the document is voided, and a storage failure other than a missing file fails it instead of refusing the file (`AttachmentSyncerBase`).

## Where to start reading

- What should happen to one entity now: `computeReconcileDecision` (`reconcile.ts`), applied by `reconcileEntities`.
- The ledger: `enqueueSyncOperations`, `drainSyncOperations`, `getSyncOperationCloseDecision` (`accounting-sync-operations.ts`).
- Which journals push: `getJournalPostingPolicyDecision` (`packages/ee/src/accounting/core/posting.ts`).
- What must be mapped before sync can be turned on: `loadRequiredMappingAccountIds`, `getUnmappedTaxCodes`. New code that posts a default account adds its use to `DEFAULT_ACCOUNT_USES`.
- One entity's push or pull: `SyncFactory`, then `BaseEntitySyncer` (`core/types.ts`) and the provider's `entities/` folder.
- Document lines: `loadBillCostingLines`, `buildSalesDocumentComponents`, `planBillTaxLines`.
- The crons: the `accounting-*.ts` files beside the ledger.

## Domain terms

- Carbon owns everything — every provider forces masters and documents to push only; the provider is a mirror. Provider payments are the one inbound flow; a pull never overwrites a linked record.
- Events are hints — `events/sync.ts` and the outbound sweep pass refs to the same `reconcileEntities`, which decides from current state, never from the event's change. Webhooks are latency; the pull sweep is inbound correctness; the outbound sweep (`SWEEP_LOOKBACK_DAYS`) is outbound correctness; the journal backfill covers older journals.
- Operation ledger — `accountingSyncOperation`: every sync is enqueued, then drained. Pending, In Flight, then Completed, Failed, Warning, Skipped or Excluded. A no-op is never Completed; a push success with no external id fails. A row that ends as the record's previous one did replaces it (`dropRepeatedOutcomes`).
- Throttle — a rate limit stops the batch (`stopsBatch`); the drain releases its unfinished rows (`releaseOperations`) and retries after the provider's wait.
- Create key — every document create takes a `RemoteCreateKey` (`core/create-key.ts`), so a retry finds the first document instead of making a second. `SyncContext.attempted` names the entities an earlier attempt may have created.
- History send — `accounting-history-sync`, on `HISTORY_SEND_PROVIDERS` only (QuickBooks): from the go-live date (`postingSync.syncFromDate`, stamped there at first sync-on), what `collectHistoryCandidates` lists goes through the reconciler. Only there do unlinked documents, payments and journals dated before go-live wait for it.
- Family start — `postingSync.familyStartDates`: the day a family last changed mode. On every provider, automatic sync and the history send hold back an unlinked document or payment of that family dated before it (`syncHoldDate`, `reconcileHoldDates`); a payment belongs to the family of the side it settles.
- Daily summary — journals of one day consolidated into one, on `DAILY_SUMMARY_PROVIDERS` only (Xero); a summary is never dated past the company's today.
- Pulled payment changed — a provider payment whose total no longer matches what Carbon recorded from it parks PROVIDER_CHANGED (`providerPaymentChange`).
- Dependency — a record a document needs, pushed first (`ensureDependencySynced`); one that fails parks the document DEPENDENCY_FAILED (`dependencyFailure`).
- Fenced write — an operation's outcome is written only while its `attemptCount` still matches the claim (`completeOperation`, `failOperation`). Pass the row the claim returned.
- Versioned link — a push links its mapping with the `updatedAt` it sent (`getPushedVersion`), so an edit made during the push goes out next.
- Import match — a pulled QuickBooks customer or vendor with no link takes the one unlinked Carbon record of its name, case and spacing aside, else, where the company chose it, of its email (`findUnlinkedParty`). Several matches park PARTY_MATCH_AMBIGUOUS and create nothing.
- Sync switch — `syncEnabled` in the integration's metadata, read only through `isAccountingSyncEnabled`. Not `companyIntegration.active`. While off, only Import customers & vendors runs.
- Linked organization — the ledger organization the integration's links were made in (`settings.linkedOrganizationId`, `linkedOrganizationId`). A connect to another one keeps it (`metadataOnConnect`), so `pendingOrganizationChange` locks the sync switch, Import and Push until `resetIntegrationLinks` clears the links, the open operations and the tie-out (`clearOrganizationLinks`). Ledgers reuse record ids across organizations, so an old link writes over an unrelated record.
- Ledger profile — the provider's home currency, multicurrency switch, sales-tax mode and inventory tracking (`getLedgerProfile`, stored as `settings.ledgerProfile` at connect and when sync is turned on). A home currency other than the company's base currency blocks the switch (`syncSwitchBlockers`).
- Disposition — a journal whose document syncs as a provider document is Excluded as `DOC_BACKED`. `Manual` and `Opening Balance` journals never sync (`syncable: false`). Source types with `defaultEnabled: false` in `POSTING_POLICY` push only when the company turns them on.
- The accounting cutover — a Provisional or Superseded journal never syncs. Documents sync by their own status: a bill, a charge or an invoice's revenue read needs a Posted journal and parks `UNMAPPED_ACCOUNTS` without one; payments, memos and reimbursements read no journal. Journals the enable rebuilds are recorded Excluded (`keepOutOfProviderSync`).
- Account-costed replay — a bill, a charge and an invoice's revenue account are replayed from the posted journal, never from today's defaults or the item. Provider items are non-tracked.
- Bill adjustment — `packages/ee/src/ramp/docs/push-only.md`.
- Service Revenue — a service job's invoice line takes its posted Service Revenue account (`serviceRevenueAccountId`), not the Sales account.
- externalIntegrationMapping — the one store of external ids: one row per entity type, entity, integration and company; an external id is unique unless `allowDuplicateExternalId`. Besides the entity types it holds `employeeVendor`, `merchant`, `dimension`, `dimensionValue`, `taxCode`, `salesItem` and `shippingItem` rows.
- Card charges as provider objects — a Charge with a supplier, or a Credit, syncs as the provider's native card charge (`isDocBackedCharge`) and its journal is `DOC_BACKED`. Payment, Cashback, Repayment and a Charge with no supplier push as journals. A charge's posting and VOID journals are found through journal lines with `documentType` Charge, never `charge.journalId`, so the void is never pushed twice.
- Files — with `sendAttachments` on (missing is off), a document push that closes Completed queues its files as `invoiceAttachments` or `billAttachments`, one row per document (`getAttachmentFollowUp`, `core/attachments.ts`). A refused file is a Warning `ATTACHMENT_REFUSED`, a grant without the file scope `ATTACHMENT_SCOPE_MISSING`; the document's own row stays Completed. A bill's files are those uploaded to it (its `document` rows) and those in its own folder, never the rest of the supplier interaction's shared folder (`selectBillFiles`). "Send files for earlier documents" queues the rest from `sendAttachmentsFrom`, voided documents left out (`accounting-attachment-backfill.ts`).
- Payment sync-back — when a family is in `documents` mode (`isPaymentSyncbackEnabled`), provider payments pull back as a Draft that is then posted, and Carbon-born Posted payments push. A payment with a mapping is provider-known and never pushed back.

### Provider wire facts

What Xero, Rillet and QuickBooks Online accept and answer, by provider: `packages/ee/src/accounting/docs/accounting-provider-wire-facts.md`.

## Never

- Write from a syncer outside `withTriggersDisabled`: the write fires the sync again.
- Branch on a provider id. Declare a capability set (`PAYMENT_PUSH_PROVIDERS`, `MEMO_NATIVE_VOID_PROVIDERS`); the `no-integration-id-branching` check refuses the literal.
- Write subscription rows in a migration, or subscribe `item` or `address`. `ensureProviderSubscriptions` converges them at runtime; an item subscription floods the provider with the parts catalog.
- Hash the payload into the Rillet idempotency key (`buildRilletIdempotencyKey`): a retried create would duplicate the remote document.
- Add a document entity type without its arm in `computeReconcileDecision`, `DOCUMENT_POSTED_STATUSES` and the executor's `MAPPED_TYPES`. It then never syncs, and nothing fails.

## How it connects

- accounting — the cutover, the period close check, the tie-out (`accountingSyncTieOut`).
- invoicing — a pulled payment posts through `postPayment`; an invoice with a fixed asset disposal is refused (`assertNoAssetDisposalComponents`).
- settings — the integration drawer: sync switch, account mapping, Tax Rates (`saveTaxCodeMappings`).
- event system — the SYNC handler maps tables to entities (`TABLE_TO_ENTITY_MAP`).
- ramp — shares the ledger; its charges and reimbursements sync here (`packages/ee/src/ramp/AGENTS.md`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
pnpm exec turbo run typecheck --filter=@carbon/jobs
```

## Design records

- Reconciler: `.ai/specs/implemented/2026-08-12-accounting-sync-reconciler-unification.md`
- Documents: `.ai/specs/implemented/2026-08-05-accounting-document-representation.md`
- Rules: `.claude/rules/event-system.md`
- Guides: `packages/ee/AGENTS.md`, `packages/jobs/AGENTS.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/accounting-sync-handlers.md`, which loads for those files and points here.
