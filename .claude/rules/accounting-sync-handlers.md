---
paths:
  - "packages/jobs/src/inngest/functions/integrations/**"
  - "packages/jobs/src/inngest/functions/events/sync.ts"
  - "packages/jobs/src/inngest/functions/events/sync-tables.ts"
  - "packages/ee/src/accounting/**"
---

# Accounting Sync Handlers

Syncs Carbon entities <-> external accounting providers. **Three live providers**: Xero (`ProviderID.XERO`), QuickBooks Online (`ProviderID.QBO`), and Rillet (`ProviderID.RILLET`). (QuickBooks *Desktop* shipped then was removed 2026-08-01; Sage was never built.) `SyncFactory` is a **provider-keyed registry** (`registries[providerId][entityType]`) — each provider's `index.ts` barrel calls `SyncFactory.register(...)`. Runs on **Inngest** (the old trigger.dev `from-/to-accounting-sync` task design is gone — do not look for `UPSERT_MAP`/`DELETE_MAP` or a `trigger/` dir; neither exists).

Design specs: `.ai/specs/2026-08-12-accounting-sync-reconciler-unification.md` (v5 — ONE state-shaped decision core; events are hints; the authoritative design of record) and `.ai/specs/implemented/2026-08-05-accounting-document-representation.md` (AR/AP documents replay their posting journal; provider items non-tracked). The superseded v2/v3/v4 specs (engine + ledger + pull sweep + Phase F/G payment sync-back; journal policy/dimensions/tie-out; delivery robustness — converged subscriptions, truthful ledger, outbound sweep, tie-out enforcement) were removed 2026-08-13 — their shipped behavior is documented in THIS rule; their history is in git. **Always-on (implemented 2026-08-13, plan `.ai/plans/2026-08-13-accounting-sync-automated-postings-only.md` Tasks 1–6+8):** posting sync mirrors Carbon's automated GL postings whenever an accounting integration is connected — no master `postingSync.enabled` toggle, no per-source-type on/off, no `journalEntry` entity gate (defaulted on in `DEFAULT_SYNC_CONFIG` and forced on in every `build*SyncConfig`). `Manual` and `Opening Balance` journals NEVER sync (`POSTING_POLICY[...].syncable: false` → the `MANUAL_DISABLED` exclude at `posting.ts`; the external ledger owns manual journals and its own opening balances). Note the exclude `reason`/`message` are still worded "Manual" for both — the gate is `syncable === false`, not a name check. Legacy `enabled` fields stay in the stored schema for parse-compat but are never read; per-type granularity (individual vs daily-summary) remains the only per-type setting. Plan Tasks 7 (reversal/void propagation audit) and 9 (lock AR/AP families to documents) remain open.

## The accounting cutover — what syncs before and after

Every company posts journals; before its accounting cutover they are `Provisional`, and the
enable turns them into `Posted` (dated on or after the cutover date) or `Superseded` (dated
before it) — see `apps/erp/app/modules/accounting/AGENTS.md` → The accounting cutover.
Nothing in the sync engine reads `accountingCutoverDate` (or the unused `accountingEnabled`);
what syncs follows from the statuses each path already filters on.

- **Journals: a Provisional or Superseded journal never syncs.** Every journal path admits
  Posted (and Reversed for the `:reversal` push) only: `getJournalPostingDecision`
  (`accounting-sync-operations.ts` — an INSERT enqueues only when born Posted; an UPDATE only
  when status moves to Posted or Reversed); `reconcileJournal` (`integrations/reconcile.ts` —
  any other status decides `nothing`); the outbound sweep's journal candidates and the journal
  backfill (`status IN ('Posted','Reversed')`); the reconciliation tie-out; the consolidation
  (skips a non-Posted journal); and each provider's journal syncer, which refuses a non-Posted
  journal (`xero/entities/journal-entry.ts`, `quickbooks-online/…`, `rillet/…`: "Journal must be
  Posted before syncing").
- **Promotion syncs through the ordinary journal event.** `activate-accounting` promotes with a
  plain `UPDATE` inside its transaction and does not set `app.sync_in_progress`, so the
  `journal` event trigger queues an UPDATE event per promoted row for the `${provider}-sync`
  subscription. `events/sync.ts` reconciles each from its current state (Posted) and the shared
  policy core decides push or exclusion as for any Posted journal. The outbound sweep only
  re-walks journals whose `postingDate` is inside its 7-day window, so a promoted journal dated
  earlier that the event path missed reaches the provider only through the journal backfill.
  The enable's "Cutover recost" journals are inserted Provisional with the source document's
  `sourceType` and are promoted with the rest.
- **Every rebuilt legacy journal is recorded `Excluded` (`CUTOVER_REBUILT`).** The legacy
  backfill (enable step 1a, `journalLegacyDocuments` in `accounting.service.ts`) and its repair
  (`journal-legacy-documents`) write again the journals of legacy documents dated on or after
  the cutover: invoices, memos, charges, reimbursements, payments, movements, and the
  depreciation, scrap disposal and revenue recognition runs. The reset deleted those journals
  and their sync records, not the provider's copy, and the rows cannot tell which documents
  had one. So `insertProvisionalJournals` (`accounting.service.ts`) calls `keepOutOfProviderSync`
  for EVERY journal it writes: for each journal and each accounting integration of the company
  (active or not), it inserts an `Excluded` `journalEntry` `push-to-accounting` operation with
  `errorCode` `CUTOVER_REBUILT` (`CUTOVER_REBUILT_SYNC_CODE`) and idempotency key
  `journalEntry:<id>:push-to-accounting:cutover-rebuilt`. The reconciler then decides
  "journal disposition already recorded", the journal backfill counts it as covered, and the
  period close's external-GL-sync check counts Excluded as terminal, so nothing pushes it. A
  user sends the ones the provider lacks from Sync Activity, which pushes on purpose.
  Journals the ordinary posting paths write, and the "Cutover recost" journals, get no such
  row: they are promoted and sync by the posting policy.
- **The opening journal never syncs.** It is a Posted `sourceType 'Opening Balance'` journal,
  and `POSTING_POLICY['Opening Balance'].syncable` is `false` (same exclusion as `Manual`).
- **Documents sync by the DOCUMENT's status, not the journal's.** The cutover does not gate
  them, so before the cutover:
  - A bill, a charge and an invoice's revenue accounts are replayed from the document's
    journal, and those reads take `journal.status = 'Posted'` only (`loadBillCostingLines` /
    `loadChargeCostingLines` in `core/document-costing.ts`, the revenue-account read in
    `core/sales-invoice-source.ts`). With a Provisional journal they find nothing and park the
    structured `UNMAPPED_ACCOUNTS` Warning. A bill and a charge word it with
    `noPostedJournalMessage` (`core/posting.ts`): "Cannot sync <subject>: it has no posted
    <Purchase Invoice|Charge> journal. Either the <document> is not posted yet (post it, then
    retry) or it is dated before your accounting cutover, so it never gets one." After the enable a document dated on or after the cutover
    has a Posted journal again (the bill re-drive picks a parked bill up once its journal is
    Posted); one dated before it has a Superseded journal and never finds one.
  - Payments, memos (`creditMemo` / `supplierCredit`) and reimbursements read no journal: each
    syncer gates on the document's own `Posted` / `Voided` status (plus the documents-mode family
    gate for payments, and a payment whose settled document has no mapping is skipped). So a
    Posted payment, memo or reimbursement pushes to a connected provider before the cutover
    while its Carbon journal is still Provisional.

## Architecture: class-per-entity syncers, not a handler map

The sync engine lives in `packages/ee/src/accounting/` (package `@carbon/ee/accounting`):
- `core/sync.ts` — `SyncFactory.getSyncer(context)` returns the right syncer by `providerId` + `entityType` from the registry.
- `core/types.ts` — `BaseEntitySyncer<TLocal, TRemote, TOmit>` abstract base (~800 lines). Implements `pushToAccounting` / `pullFromAccounting` (+ `*Batch*`) with: mapping lookup, `shouldSync` gate, fast-bailout on unchanged timestamps, `mapToRemote`/`mapToLocal`, then `withTriggersDisabled` DB write + `linkEntities`. Also `SupportsIncrementalPull` (`listChanges({since}) → ProviderChange[]`) — the pull-sweep contract (QBO CDC, Rillet `updated.gt`, Xero `/Payments` `If-Modified-Since`).
- `providers/{xero,quickbooks-online,rillet}/entities/*.ts` — concrete syncers. Xero `ContactSyncer` backs both `customer` AND `vendor`; QBO/Rillet have separate Customer + Vendor syncers. Each provider has item/bill/invoice(+PO/journalEntry) syncers, a **`PaymentSyncer`** (see Payment sync-back below), a `ChargeSyncer`, a `ReimbursementSyncer`, and the two memo syncers (`creditMemo` + `supplierCredit`). `employee` is not implemented.
- `core/external-mapping.ts` — `ExternalIntegrationMappingService` / `createMappingService(db, companyId)`: all ID linking goes through the `externalIntegrationMapping` table.
- `core/models.ts` — Zod schemas, `ProviderID`, `AccountingSyncSchema`, `ENTITY_DEFINITIONS`, `DEFAULT_SYNC_CONFIG`, `PostingSyncSettings` — four families (`ar`, `ap`, `creditMemo`, `supplierCredit`), each `documents|journals|none`. `creditMemo`/`supplierCredit` are party-scoped: a memo's family is resolved from its PARTY (customer → `creditMemo`, supplier → `supplierCredit`), never from the sign of its amount, via the `"per-party"` `PostingSourceFamily` that mirrors `Payment`'s existing `"per-line"`.
- `core/service.ts` — `getAccountingIntegration()` (reads `companyIntegration` row) + `getProviderIntegration()` (instantiates the right provider; applies the merged per-company `syncConfig`).

## Entity types & directions

`AccountingEntityType` = `customer | vendor | item | employee | purchaseOrder | bill | salesOrder | invoice | payment | inventoryAdjustment | journalEntry | charge | reimbursement | creditMemo | supplierCredit`. `charge` is a Carbon charge (the `charge` table) pushed as the provider's native card-charge object (see "Card charges as provider objects"); `reimbursement` is a Carbon reimbursement pushed as the provider's native employee-reimbursement document (see "Reimbursements as provider documents"). Note `employee` remains DECLARED BUT UNIMPLEMENTED — it is reserved for a payroll master sync, and a reimbursement's employee-as-vendor link uses the separate `employeeVendor` mapping entityType instead. `payment` is `dependsOn: ['invoice','bill']` and **two-way** (Phase G): provider-recorded payments pull back (Phase F) and Carbon-born Posted payments push out as provider payment documents. Routing is per-record by origin (the `payment` mapping), not a static direction — see Payment sync-back.

`SyncDirection` = `"two-way" | "push-to-accounting" | "pull-from-accounting"` (NOT the old `from-/to-/bi-directional`). Each entity has an `EntityConfig { enabled, direction, owner: "carbon" | "accounting", syncFromDate? }`. Per-entity defaults live in `DEFAULT_SYNC_CONFIG`, deep-merged with the company's stored `syncConfig`; providers then force an entity's config in their `build{Xero,Qbo,Rillet}SyncConfig`. **Carbon owns everything** is the standardized stance: every provider forces the master + document entities `customer`/`vendor`/`item`/`invoice`/`bill` to `push-to-accounting` / `owner: "carbon"` (`XERO_CARBON_OWNED_ENTITIES`, `QBO_CARBON_OWNED_ENTITIES`, Rillet's `RILLET_PUSH_ONLY_ENTITIES`) — the provider is a downstream mirror. `payment` is the one accounting-owned exception (forced `pull-from-accounting` / `owner: "accounting"`; Rillet two-way for Phase G push-back). There is **no** per-entity "Source of Truth" setting — it was removed; `owner` is provider-forced, not user-configurable. Rillet's `customer`/`vendor` are the one place a Carbon-owned entity has a working PULL path: the explicit contact import below enqueues `pull-from-accounting` operations by hand (see the Rillet contact import section) — the automatic direction is unchanged, and `owner: "carbon"` is exactly what keeps a re-import from overwriting a linked record. `owner` decides the winner on conflict: for a Carbon-owned entity, an inbound provider change to an already-linked record is skipped (`BaseEntitySyncer.pullBatchFromAccounting`, `core/types.ts`). Note the webhook path sends an explicit `pull-from-accounting` that overrides `direction`, so a net-new record created directly in the provider can still be ingested — `owner: "carbon"` only guards *linked* records; QBO's CDC pull-sweep (`listChanges`) does honor `direction` and skips push-only entities entirely.

## Inngest functions (entry points)

These live in `packages/jobs/src/inngest/functions/integrations/` (+ `events/sync.ts`), exported via that dir's `index.ts`, and registered in `packages/jobs/src/inngest/index.ts`. Event-name <-> trigger-key map: `packages/lib/src/trigger.ts` & `packages/lib/src/events.ts`. Fire with `trigger("<key>", payload)`.

| Inngest id | event | file | trigger key / fired from |
|---|---|---|---|
| `sync-external-accounting` | `carbon/sync-external-accounting` | `sync-external-accounting.ts` | `sync-external-accounting`; fired by the inbound webhooks — `webhook.xero.ts`, `webhook.rillet.$companyId.ts`, `webhook.quickbooks.$companyId.ts` |
| `accounting-pull-sweep` | — | `accounting-pull-sweep.ts` | cron `*/30 * * * *`; iterates every active integration that implements `SupportsIncrementalPull` (`listChanges`) — the **INBOUND correctness guarantee** behind the webhooks (webhooks are latency, not correctness) |
| `accounting-outbound-sweep` | — | `accounting-outbound-sweep.ts` | cron `15,45 * * * *` (offset from the pull sweep) — the **OUTBOUND correctness guarantee** (v4 Pillar B); see the sweep section below |
| `accounting-master-sync` | `carbon/accounting-master-sync` | `accounting-master-sync.ts` | `accounting-master-sync`; the **Import customers & vendors** / **Push customers, vendors & items** actions on every accounting integration — see the master data sync section below |
| `accounting-journal-backfill` | `carbon/accounting-journal-backfill` | `accounting-journal-backfill.ts` | `accounting-journal-backfill`, via `POST /api/integrations/journal-backfill?provider=…`. **No UI button on purpose** — it enqueues a push for every journal posted since `postingSync.syncFromDate`, so running it before the account mapping is complete parks a wall of `UNMAPPED_ACCOUNTS` warnings. Repairs the history behind the outbound sweep's 7-day window; the sweep covers the rest |
| `accounting-consolidation` | — | `accounting-consolidation.ts` | cron `0 2 * * *`; pushes one aggregated provider journal per posting date for daily-consolidation configs (drains hold those journal ops for it) |
| `accounting-reconciliation` | — | `accounting-reconciliation.ts` | cron `0 3 * * 1` (Mondays 03:00 UTC) — presence drift check + `accountingSyncTieOut` writer; see the tie-out section below |
| `event-handler-sync` | `carbon/event-sync` | `events/sync.ts` | the SYNC event-system handler (see event-system.md) — DB writes -> push to the provider |

### The sync switch — off until accounts are mapped

`metadata.settings.syncEnabled`, read ONLY through `isAccountingSyncEnabled` (`core/models.ts`).
Absent reads as ON (rows that predate the switch were already syncing); every connect path writes
an explicit value. A reconnect to the same tenant/realm keeps every stored setting and swaps
only the credentials (`metadataOnConnect`); the OAuth callbacks read the stored row BEFORE the code
exchange and pass it to the provider, because the exchange persists tokens through `onTokenRefresh`. A new connection starts OFF so the customer can map accounts first: the
OAuth callbacks (`integrations.{xero,quickbooks}.oauth.ts`) use `syncEnabledOnConnect`, which
keeps the existing value only for a reconnect to the SAME tenant/realm (a dead-grant reconnect
must not pause a live integration), and the form install (Rillet) writes `false` when
`!wasInstalled`. It is NOT `companyIntegration.active` — the role trigger, topology, Installed
badge and account-mapping tabs all key on `active`, and they must keep working while sync is off.

The drawer header's `AccountingSyncControl` posts intent `update-sync-enabled`; the action
refuses ON while `getUnmappedRequiredAccounts` (`core/account-mapping.ts`) is non-empty. The
"required" set — `selectRequiredMappingAccountIds`: every `accountDefault` account plus every
Expense account, among active leaf accounts — is the same one the Account Mapping tab badges.
For Xero and QBO (`TAX_RATE_MAPPING_PROVIDERS`) the action also refuses ON while
`getUnmappedTaxCodes` is non-empty ("Map the remaining N tax codes before turning on sync"),
and the header shows **Open Tax Rates**. See "Tax-code mapping" below. Rillet has no tax gate.

While off, nothing moves: `events/sync.ts` skips before reconciling, the four crons filter their
targets, `sync-external-accounting` enqueues nothing, a master-data PUSH and the journal backfill
refuse (route) and no-op (job), the three webhooks acknowledge before any provider call, and
`drainSyncOperations` returns before claiming — the backstop for a Retry clicked in Sync
Activity, which then drains once sync is on. The one thing that runs is **Import customers &
vendors**: it only writes into Carbon, and the mapping rows it creates are what stop the first
push after sync is on from duplicating contacts in the ledger. Its drain passes
`only: { entityTypes: [<customer|vendor>], direction: "pull-from-accounting" }`
(`claimPendingOperations` filters on both), and that scoped pull is the drain's single exception —
so the import never flushes a Retry or anything else that is waiting. Period close's external-GL check treats a sync-off
integration like a disconnected one (it inlines the flag read — `accounting.service.ts` cannot
import the barrel). Turning sync on starts the pull cursor from `integration.updatedAt` (the
toggle bumps it); the outbound sweep covers the last 7 days and the journal backfill the rest.

### Per-tenant isolation and dead OAuth grants

The four crons (`pull-sweep`, `outbound-sweep`, `reconciliation`, `consolidation`) walk every active integration with one `step.run` per company, through `runIsolatedCompanyStep` (`accounting-auth-failure.ts`). Two invariants: a tenant that exhausts its step retries returns `{ error }` and the loop continues — it never fails the run for every tenant after it (it used to: one company with a dead token skipped every later company on every sweep); and an `AccountingAuthError` (the provider's token endpoint answered 400/401 — `invalid_grant` "Refresh token not found", revoked, rotated-and-lost) is NOT retried, because nothing retries a dead grant back to life. It returns `{ authFailed }`, `recordIntegrationAuthFailure` increments a redis counter (`integrations:<companyId>:<providerId>:auth-failures`, cleared by any successful pass), notifies the configurer (`integration.updatedBy`, `NotificationEvent.IntegrationSync`, deduped to one per day), and at `AUTH_FAILURE_DISABLE_THRESHOLD` (12 consecutive ≈ 3 h across both sweeps — `drainSyncOperations` rethrows `AccountingAuthError` like `RatelimitError` instead of parking it as Failed rows, so drain-path auth failures count too) sets `companyIntegration.active = false`, clears the integration cache keys, and notifies "disabled — reconnect". The OAuth callback routes upsert `active: true`, so reconnecting is the whole recovery. Note a deactivated accounting integration makes the period-close "External GL sync complete" blocker auto-pass (it only checks ACTIVE integrations) — that is the trade-off the user chose over an integration that sits active and silently syncs nothing.

Why tokens die: Xero and QBO rotate refresh tokens, and Carbon refreshes reactively on a 401 (`providers/*/provider.ts`). Several runners (both sweeps, webhooks, event sync, reconciliation) build their own provider from the vault and can refresh with the same token. `createOAuthClient.refresh()` therefore calls `beforeRefresh` first (`core/service.ts` re-reads the vault): a stored refresh token that differs from the in-memory one means another runner already rotated — adopt it, skip the token endpoint. And `onTokenRefresh` now THROWS when `persistIntegrationSecrets` fails: the provider has already rotated, so a lost write is a dead credential; failing the run right there beats "Refresh token not found" thirty minutes later with no trail. Pinned by `core/oauth-refresh.test.ts`.

### The operation ledger — enqueue, cooldown, truthful close

Every entry point routes through the durable **`accountingSyncOperation`** ledger (`accounting-sync-operations.ts` in jobs + `core/operations.ts` in ee) between enqueue and `SyncFactory.getSyncer(...).pushBatch/pullBatch`. The table is **no longer accounting-exclusive**: the Ramp (spend-management) sync writes terminal `Warning` rows here for its own failed/skipped items and deletes them on the next successful sync via `clearResolvedSyncOperations` (ee `core/operations.ts`) — see `ramp-integration.md` → "Sync Activity". Ramp does NOT use the enqueue/drain machinery below; it records dispositions directly.

- **Enqueue.** `enqueueSyncOperations` absorbs re-triggers into the live (Pending/In Flight) row. The v5 reconcile path enqueues with trigger `"reconcile"`, which is **never cooldown-gated** — a state-derived decision is idempotent, so an unchanged entity decides `nothing` instead of needing a window, and a changed one enqueues immediately. The 60s completed-row cooldown (`SYNC_OPERATION_COOLDOWN_MS`, `isCooldownTrigger`: `event`/`webhook`) survives ONLY on the inbound/webhook entry points (`sync-external-accounting`, the pull sweep), which don't route through the reconciler. `isStatusTransitionEvent` and `getPaymentPushDecision` were deleted with v5 (nothing to bypass; payment state lives in the decision core).
- **Drain.** `drainSyncOperations` claims Pending (+ stale In Flight) rows in groups of (entityType, direction); an op claimed more than `MAX_SYNC_OPERATION_ATTEMPTS` (10) times parks as `Failed` `ATTEMPTS_EXHAUSTED` instead of running again (a human Retry resets the loop deliberately).
- **Fenced writes.** `completeOperation` / `failOperation` / `skipOperation` / `updateOperationMetadata` take the claimed row's `attemptCount` (`SyncOperationAttempt`) and write only while it still matches: a stale reclaim moves it on, so a slow first attempt that finishes after the reclaim writes nothing (`data: null`, no error) instead of reopening the newer attempt's outcome. Pass the row the CLAIM returned, never one read before it. The consolidation writes only a day marker its own claim took: a marker another run holds (or the claim cap held back) leaves that day to it, and a Failed/Warning marker is reopened (`transitionOperation` → Pending) before the claim so a retried member's run can take it. A Skipped or Excluded marker is a person's or a policy's decision and is never reopened: like a Completed one it settles the day, and the day's later members push on their own.
- **Create keys.** Every provider create takes a `RemoteCreateKey` (`core/create-key.ts`: `remoteCreateKey` = sha256 of `companyId:operation:localId`; syncers call `this.createKey(localId)`), so a create cannot be written without one. QBO sends it as `?requestid=` (its first 40 hex, `toQboRequestId`), Rillet and Xero as `Idempotency-Key`. Xero keeps that key only six minutes, shorter than the 10-minute stale reclaim or a Retry, so a Xero document create first looks the document up by the reference Carbon writes on it: `recoverInvoice` (Type + InvoiceNumber, same contact), `recoverManualJournal` (Narration, with and without the redate suffix), `recoverPayment` (the `Carbon payment <id>` Reference the push writes). The lookup runs only when an earlier attempt may have created the document (`BaseEntitySyncer.mayExistRemotely`): the drain passes `SyncContext.attempted` (the group's entity type and ids) from `getAttemptedEntityIds` (`core/operations.ts`, paged past the row cap) — the claimed row's `attemptCount > 1`, or an earlier claimed push row for the same entity, which is how the reconciler's new row after a failure still recovers. A first attempt is one POST; a caller that passes no set, and a syncer of another entity type (a dependency built from a spread of the context), reads every time. A recovered invoice or bill is updated with the current payload, not returned as is (`XeroProvider.upsertInvoiceDocument`), unless Xero has applied a payment or credit note to it: Xero refuses that edit, so it is linked as it is. A batch of invoices or bills is one `POST /Invoices?unitdp=4&summarizeErrors=false` for every document that needs no lookup, keyed by the batch's ids and the request body (Xero refuses a key reused on a different request, so a fixed re-send inside the six minutes takes its own), each document's validation reported on its own, and one request each for an unmapped document an earlier attempt may have created (`XeroProvider.upsertInvoiceDocuments`). A syncer with no batch endpoint builds `upsertRemoteBatch` on `upsertRemoteEach` (`core/types.ts`; the journal syncers): a document that fails reports its own error. In every batch, a document counts as pushed only once its mapping is saved, and a rate limit or dead grant stops the batch and is rethrown to the drain after the documents already created are linked. QBO answers a repeated `requestid` with the first create's stored response, so every QBO create keeps the stable key, and a retried attempt (the drain's `SyncContext.attempted`, which carries each entity's `<operationId>:<attemptCount>`) passes a `QboCreateRetry` (`qboCreateRetry(this.attemptCreateKey(localId), { refresh })`, `quickbooks-online/provider.ts` `createEntity`): a replay is the record as the earlier attempt sent it, so a record a person can edit (customer, vendor, item, purchase order, invoice, bill, charge) sends this attempt's payload over it as a sparse update (`refresh`; a posted journal, credit memo, vendor credit, reimbursement bill or payment does not change, so they skip it); and a 400 validation fault means nothing was created under the stable key (Intuit may be replaying an earlier fault), so the create runs once more under the attempt's own key. Live-verified on a US sandbox 2026-11-30: a repeated `requestid` replays the stored success, even for a record since deleted; a refused create is not stored, so the same `requestid` with a fixed payload simply creates. A retried create also reads its answer back: Intuit replays the stored response even after that record was deleted in QuickBooks, and a read answered "Object Not Found" (fault 610) creates the record again under `replacementCreateKey(key, deletedId)` (`core/create-key.ts`), the same key on every later attempt. Any other failed read is thrown. A timeout, 5xx or auth failure is never retried under another key: that create may have landed. A first attempt is one create, as before. A Class or Department auto-created by label is read back after its create (`createListEntity`): a key whose stored answer is a class since deleted (inactive) in QuickBooks creates it again under a key naming the deleted id. Customer, vendor and PO reads order every multi-row join (PO lines by `sortOrder`, then id; contacts and locations by id after the email-first rule), so a payload is the same on every attempt. The daily consolidation records its push (Narration + member journal ids) on the marker before the create, and a later run looks the summary up by that record before it fetches, skips or ejects any member: every journal that push named is completed against the summary found. A stray marker (claimed with none of its members) closes as that summary too; if the summary is not in Xero yet it is Failed rather than closed as empty (the recording run may still send it), so a later run reopens it and looks again; and a stray marker whose day the pre-scan saw members for is left for a later run (the claim cap held them back). A member of a Completed marker's `journalIds` that a later run claims (one a recovering run did not claim, or one a person re-sent) is completed against that summary while it is still live in Xero (`XeroProvider.isManualJournalLive`, read once per run), never pushed on its own; so is a member of a Skipped day whose recorded summary is in Xero. A summary deleted or voided in Xero books nothing, so a re-sent member then goes out on its own; a failed read fails the member for a retry. A failed write of that record fails the day's members (retryable); a fence miss leaves the day to the newer run. Proof: `e2e/database/integrations/accounting-sync-retries.test.ts` (a fake Xero at `fetch`) and the `accounting-sync` model.
- **Versioned link.** A push links its mapping with `lastSyncedAt` = the `updatedAt` it read and sent (`getPushedVersion`, a UTC ISO string parsed with `@internationalized/date`; Postgres's `2026-11-25 10:00:00.123456+00` text form included), not the link time, so an edit saved while the push was in flight stays newer than the mapping and the next reconcile pushes it. Every `linkEntities` override passes it on (`payment-syncer.ts` through `touchLastSyncedAt`), and so does the charge push (`charge-syncer.ts`). No link writes the document's own `updatedAt` (the Xero and QBO invoice links used to stamp it with the link time, which made every pushed invoice look edited and overwrote an edit made during the push). A pull links with the link time.
- **Truthful close (v4 Pillar C).** `getSyncOperationCloseDecision` decides how a claimed op closes: syncer `skipped` WITH a `remoteId` (fast-bailout, already linked) → `Completed` stamping that externalId; `skipped` WITHOUT one (shouldSync gate, disabled entity, parked payment) → `Skipped` via `skipOperation` (reason in `errorMessage`, `errorCode` null so the UI renders it neutrally); push `success` WITHOUT a `remoteId` → `Failed` `POSTCONDITION` (a push success must produce an external id/mapping — recording it green is the phantom-success bug). A no-op is never recorded `Completed`. `Skipped → Pending` is an allowed transition (`SYNC_OPERATION_ALLOWED_TRANSITIONS`, `core/models.ts` — Retry covers the drain's machine no-op closes too). Batch AND single pushes preserve structured `JournalEntrySyncError` failures via `toSyncResultError` (`core/types.ts`), so e.g. `UNMAPPED_ACCOUNTS` lands as a Warning with metadata instead of a flattened Failed string.

`sync-external-accounting.ts` flow: parse `AccountingSyncSchema` → `getAccountingIntegration` → `getProviderIntegration` → enqueue one ledger op per entity + direction (trigger: `webhook` syncs keep `"webhook"`, scheduled/trigger syncs enqueue as `"event"`; both respect the completed-row cooldown) → drain. Returns `{ success, enqueue, drain }` summaries.

`events/sync.ts` (v5) treats events as **hints, not decisions**: it maps DB table → entity type via `TABLE_TO_ENTITY_MAP` in **`events/sync-tables.ts`** (import-light on purpose — no Inngest/env boot — so the subscriptions invariant test can import it): `customer→customer`, `supplier→vendor`, `item→item`, `purchaseOrder→purchaseOrder`, `purchaseInvoice→bill`, `salesInvoice→invoice`, `salesOrder→salesOrder`, `journal→journalEntry`, `payment→payment`; dedupes the batch into `(entityType, entityId)` refs (DELETEs logged/skipped — a deleted row also reconciles to nothing), and calls the same `reconcileEntities` executor the outbound sweep uses, then drains. There are no per-table decision branches here anymore — what happens is decided by `computeReconcileDecision` from CURRENT state, never from the event's old/new delta. Wrapped in `step.run` per company+provider for checkpointing.

## Event subscriptions — code-derived, converged (v4 Pillar A)

`packages/ee/src/accounting/core/subscriptions.ts` (exported from the `./accounting` barrel) is the single source of truth for the SYNC event-system subscriptions each provider's outbound sync needs: `REQUIRED_SYNC_SUBSCRIPTIONS[providerId]` + the idempotent `ensureProviderSubscriptions(client, companyId, providerId)` (the create RPC upserts on `(companyId, name, table)`; rows for tables no longer required are deleted). Subscription name: `${providerId}-sync` (`getSyncSubscriptionName`).

- **Converged from three call sites** — the install hook, the `onUpdate` hook (every settings save of an installed integration), and the outbound sweep — so existing installs self-heal at runtime. **No migration ever backfills subscription rows**; migrations only attach table triggers (`20260807152238_payment-event-trigger.sql` is the precedent).
- **The set**: every provider gets `customer`/`supplier`/`salesInvoice`/`purchaseInvoice` (INSERT/UPDATE/DELETE) + `journal` (INSERT/UPDATE only — journals are immutable once posted and DELETE sync doesn't exist). all three providers add `payment` (INSERT/UPDATE — Phase G outbound push, now Rillet/Xero/QBO); Xero adds `purchaseOrder` + `salesOrder`; QBO adds `purchaseOrder` only. **`address` is deliberately absent everywhere** — address edits reach sync via the parent-row `updatedAt` bump interceptor; a direct address subscription is a dead letter. **`item` is deliberately absent too** (removed 2026-09-28): Carbon's item master is a manufacturing parts catalog — tens of thousands of parts, materials, tools and consumables — and no item syncer overrides `shouldSync`, so subscribing the table pushed every row on every edit into Xero/QBO Products & Services and Rillet Products. **Sales invoices no longer reference items at all** (see "AR invoices" below), so the only remaining item pushes are JIT from purchase/sales ORDERS and inventory adjustments, which genuinely reference them. `item` is gone from `invoice.dependsOn` and `bill.dependsOn`, so a company can now disable the `item` entity outright and still sync both documents — `validateSyncConfig` refuses to enable an entity whose declared dependency is disabled, which is what previously made "invoices on, items off" invalid. The item syncers stay REGISTERED for the remaining JIT callers — the subscriptions↔syncer invariant only requires a syncer per subscription, not the reverse. Existing installs self-heal: `ensureProviderSubscriptions` deletes any subscription whose table is no longer required. The on-demand **Push customers, vendors & items** action still enumerates items.
- Provider hooks (`packages/ee/src/{rillet,xero,quickbooks}/hooks.server.ts`) are thin wrappers over the convergence. The QBO install hook is **no longer a no-op** (its syncers shipped), and `quickbooksOnUninstall` exists. `onUpdate` is a new `IntegrationServerHooks` member (`packages/ee/src/types.ts`; registry `packages/ee/src/hooks.server.ts`; wired in `apps/erp/app/routes/x+/settings+/integrations.$id.tsx`).
- **Invariant test**: `packages/jobs/src/inngest/functions/events/subscriptions-mapping.test.ts` pins every subscribed table ↔ a `TABLE_TO_ENTITY_MAP` entry (`events/sync-tables.ts`) ↔ a registered syncer for that provider — a subscription that routes nowhere fails CI. (`salesOrder` got its map entry as part of this; it was a dead Xero subscription before.)

## Outbound reconciliation sweep (v4 Pillar B)

Doctrine, mirroring the inbound pull sweep: **events are latency; the sweep is outbound correctness.** Any lost event (missing subscription, queue loss, cooldown swallow, phantom Completed) becomes ≤30-min staleness, never permanent loss. `accounting-outbound-sweep.ts` (cron `15,45 * * * *`), per company with an active accounting integration:

1. **Subscription convergence** — `ensureProviderSubscriptions` (the self-healing invariant check; runs first so a repaired install's next events flow normally).
2. **Candidate refs (scope, not decisions)** — pages posted journals (Posted/Reversed, `reversalOfId` null), posted documents (`SWEPT_BILL_STATUSES`/`SWEPT_INVOICE_STATUSES` — the posted set minus the transient mid-posting `Pending`), posted payments (Rillet only), and parked `Warning UNMAPPED_ACCOUNTS` bills regardless of window. Window floor: `getSweepFloorDate` = today − `SWEEP_LOOKBACK_DAYS` (7), raised to the entity's `syncFromDate` — deliberately short; history beyond it is the explicit backfill's job.
3. **Master data** — `MASTER_DATA_SWEEP_TARGETS` (`master-data-targets.ts`) is
   `customer` + `vendor` ONLY. `item` was removed 2026-09-28: it mirrored up to 500
   unmapped items an hour into the provider's product catalog, which is the same
   catalog dump that removing the `item` SUBSCRIPTION was meant to stop — one route
   closed while the other stayed open. Items reach a provider only JIT, via
   `ensureDependencySynced("item", …)` from sales/purchase orders and inventory
   adjustments, plus the deliberate one-shot **Push customers, vendors & items**
   action. Which cron slot a reduced-cadence target runs in comes from the RUN's
   scheduled time (`isHourlyMasterDataPass`), never `new Date()` inside a per-company
   `step.run` — read in-step it flipped mid-run once enough tenants pushed the loop
   past the half-hour, silently skipping every tenant after the boundary.
4. **Reconcile** — every ref goes to `reconcileEntities` (the SAME executor the event path calls); the decisions (missing-remotely enqueue incl. the phantom Completed-without-mapping repair, policy exclusions, the capped `MAX_REDRIVE_ATTEMPTS` re-drive when a bill's posted "Purchase Invoice" journal now exists) all live in `computeReconcileDecision`.
5. **Drain** — including what this run enqueued/re-drove. This is **Xero's only periodic drain** (it has no incremental pull), so UI retries stop rotting as Pending.
6. **Alert (Pillar F)** — failed ops left after the drain fire one in-app `NotificationEvent.IntegrationSync` to the integration's configurer (`integration.updatedBy`), linking to the integration's settings page. A notification failure never fails the sweep.

## The v5 reconciler (one brain)

- **`integrations/reconcile.ts`** — `computeReconcileDecision(input)`: the pure, state-shaped decision for every outbound entity (journals via the shared `planJournalPostingFromState` policy core; documents incl. the re-drive and the changed-since-failure retry; payments; master data via `updatedAt` vs `mapping.lastSyncedAt`). Import-light; exhaustively pinned by **`reconcile-golden.test.ts`** (spec Step A), whose FIX-1..4 entries document every deliberate difference from the legacy paths.
- **`integrations/reconcile-executor.ts`** — `reconcileEntities({refs, …})`: batch-first state loading (one query per concern per entity type — snapshots, ledger rows incl. `:reversal` twins, mappings, the parked-bill backing-journal join), then the pure decision per entity, then application through the existing ledger primitives with trigger `"reconcile"` (migration `20260812093418` widened the CHECK).
- Callers: `events/sync.ts` (hints) and the outbound sweep (window walk). The journal policy core is shared with `planJournalPostingOperation` (still used by the manual backfill), so policy routing cannot diverge between callers.

## Reconciliation + tie-out (v3 §5 / v4 Pillar E)

`accounting-reconciliation.ts` (cron `0 3 * * 1`) is **provider-agnostic** — all three providers, no longer Xero-only:

- **Presence** — pages the last 90 days of Completed journalEntry ops and verifies each distinct externalId still exists remotely via `fetchRemoteJournalTotals` (`core/remote-journal.ts` — dispatches on the concrete provider class: Xero manual journals, Rillet journal entries, QBO journal entries; returns net debit-signed totals per remote account ref, `found: false` for missing/voided/deleted, never throws except `RatelimitError`). Drift entries land at `companyIntegration.metadata.settings.postingSync.lastReconciliation` (the SyncActivity banner's feed).
- **Tie-out** — writes one `accountingSyncTieOut` row per (integration × accountingPeriod × account) (migration `20260811223145`; single-column FK to `accountingPeriod` — its PK is `(id)` alone; RLS is SELECT-only under `accounting_view`, rows written by the cron via service role). Per cell: `carbonPostedAmount` split into `synced/docBacked/excluded/pending/blocked` by each journal's ledger disposition (least-delivered bucket wins across an op + its `:reversal` twin; `DOC_BACKED` counts as delivered only while the backing document really synced), `providerAmount` from the presence fetches (strictly reused, never fetched twice; NULL when uncovered), `internalDelta` (I1: carbonPosted − sum of buckets) and `externalDelta` (I5: synced − provider).
- **ERP surface** — `x+/accounting+/sync-tieout.tsx` (+ `$cellId` drawer drill-down), nav item under Accounting → Reports (`path.to.accountingSyncTieOut`); the SyncActivity tab gets a tie-out summary card + a Failed/Warning count badge. **Period close**: the "External GL sync complete" Blocker auto-check (`autoCheckKey: "external-gl-sync"`, seeded for new companies and reconciled for existing ones in the same migration) is computed by `getPeriodExternalGlSyncReadiness` (apps/erp `accounting.service.ts`) — every journal posted into the period must carry a terminal disposition (Completed/Excluded/Skipped) for every active accounting integration; auto-passes only when NO active accounting integration exists (posting sync is always-on when one is connected).

## externalIntegrationMapping table

Source of external-ID truth (the old per-entity `externalId` JSONB columns were dropped). Migrations: `20260128140000_external-integration-mapping.sql` (CREATE), `20260130005853_external-id-migration.sql` (made `externalId` nullable + added back-compat views), `20260204001831_external-integration-mapping-rls.sql` (RLS).

Columns: `id` (PK, `id()`), `entityType`, `entityId` (Carbon internal ID), `integration` (e.g. `'xero'`, `'linear'`), `externalId` (nullable), `allowDuplicateExternalId BOOLEAN DEFAULT false`, `metadata JSONB`, `lastSyncedAt`, `remoteUpdatedAt`, `createdAt/updatedAt/createdBy`, `companyId`.

Constraints:
- `UNIQUE (entityType, entityId, integration, companyId)` — one mapping per integration per entity (the `link`/`linkBatch` upsert conflict target).
- Partial `UNIQUE (integration, externalId, entityType, companyId) WHERE allowDuplicateExternalId = false` — enforces external-ID uniqueness unless many-to-one is opted in.

Back-compat views reconstruct the legacy `externalId` JSONB via `jsonb_object_agg`: `suppliers`, `customers`, `parts`, `materials`, `tools`, `consumables`, `services`, `salesOrders` — so view-reading app code keeps working.

## Payment sync-back (inbound AR/AP) — the family-agnostic core

Provider payments (a customer invoice paid, or a **vendor bill paid**) flow back
into Carbon as `payment` + `invoiceSettlement` rows that close the
`salesInvoice`/`purchaseInvoice`. All three providers share one core:

- `core/payment-application.ts` — `NormalizedPayment` (`family: 'ar'|'ap'`,
  `documentRemoteId`, `paymentRemoteId`, amount/currency/date/reference, `status`,
  optional `linkedDocuments` for multi-doc fan-out) + `upsertLocalPaymentDraft`,
  which writes a **Draft** `payment` (AR→`Receipt`/`customerId`; AP→`Disbursement`/
  `supplierId`) + one `invoiceSettlement` per mapped document
  (`targetSalesInvoiceId`/`targetPurchaseInvoiceId`), idempotent by the `payment`
  mapping, dropping unmapped documents. Returns a `postAction` (`post`/`void`/`none`).
- `core/payment-syncer.ts` — `PaymentSyncerBase` (pull, plus the Phase G push below). Providers implement
  `mapToNormalized(remote, entityId)` + `fetchRemote`. The base overrides
  `pullFromAccounting`/`pullBatchFromAccounting`: Draft write in the base tx, then
  **after commit** calls `postPayment` (`invoicing.service.ts`, ported from the `post-payment` server function) (`{type:'post'|'void'}`), which builds the GL journal,
  sets `payment.journalId`, and derives document status. **Pulled payments DO post
  to Carbon's GL** — no double-count because `documents`-mode `Payment` journals are
  DOC_BACKED-excluded from outbound push (the payment journal never re-posts to the
  provider). `getSettledInvoiceStatus` is retained for tests only (status is
  view-derived). Provider-omitted rates remain `null` until authoritative company
  and currency reads confirm identity; foreign payments require a valid snapshot.
  Inbound payment amounts/source principal stay in document currency, while
  target principal is base. Outbound prior-credit-funded payments are rejected
  before provider writes because the existing provider cash endpoints cannot
  represent those allocations.
- Provider syncers: `providers/{rillet,quickbooks-online,xero}/entities/payment.ts`.
  Composite entity-id convention: AR = `<documentRemoteId>:<paymentRemoteId>` (no
  prefix, back-compat), AP = `bill:<billRemoteId>:<paymentRemoteId>`.
  Detection: Rillet AR = `/invoice-payments?updated.gt` (poll). Rillet AP has NO
  org-wide feed — `GET /bill-payments` does not exist (verified 404 on sandbox
  2026-08-13; the unguarded call used to kill every pull sweep), so
  `listBillPaymentsUpdatedSince` is composed: `GET /bills?updated.gt` (paying a
  bill bumps its `updated_at`) then `GET /bills/{id}/payments` per changed bill,
  each payment stamped with its bill's `updated_at`. QBO `Payment` +
  `BillPayment` (CDC + `webhook.quickbooks.$companyId.ts`); Xero `/Payments` via a
  new `listChanges` (`If-Modified-Since`) + Invoice-update webhook accelerator.
- Gate: `isPaymentSyncbackEnabled(metadata, family)` — pull-back only when the
  family is in `documents` mode (`PostingSyncSettings.families`); `journals`/`none`
  means Carbon owns the payment (v3 Phase 4 pushes it outbound). `shouldSync` also
  benignly skips a payment whose settled document has no local mapping (ownership).

### Outbound payment write-back (Phase G — Rillet, Xero, QBO)

Payments executed OUTSIDE the provider (e.g. a bill paid through Ramp, recorded
in Carbon, or a manual Carbon payment) push back so the provider's bill/invoice
closes. `PaymentSyncerBase` gained a bespoke `pushToAccounting` (not the templated
fetchLocal→mapToRemote flow): it reads the Carbon `payment` + `invoiceSettlement`
directly, gates on the SAME documents-mode families gate as pull, and routes
per-record by the `payment` mapping — a payment that already carries a mapping is
provider-known and skips (the loop guard: a pulled payment links its mapping
BEFORE post-payment flips it to Posted, so its Posted event finds the mapping and
skips). A mapping-less Carbon-born payment is pushed via the provider adapter
`pushRemotePayment` (one provider payment per settled document), then linked under
the composite id with `metadata.origin = "carbon"` so a later void echoes out and
a later pull no-ops. `supportsPaymentPush` gates the whole thing — **Rillet, Xero,
AND QBO all set it true** (2026-08-14 parity). The capability set
`PAYMENT_PUSH_PROVIDERS` (`core/payment-syncer.ts`, must stay in sync with the
syncer flags) is what the reconcile executor and outbound sweep read instead of the
old `providerId === "rillet"` literal. Push validation controls supported
currency, funding and discount shapes; unsupported payments park as Skipped.
Rillet supports native voids for Carbon-origin payments: every persisted mapping
under the payment's single/fan-out identity is deleted remotely, then marked
`metadata.voided=true` in one local transaction. Mapping identities survive;
404 means the desired deletion already happened, while provider refusals remain
visible failures. Pulled/provider-origin payments never echo deletion. The paid date goes
through `toPostingDateString` (Kysely's pg driver returns DATE columns as JS
`Date`s; a bare `.slice` crashed the push). Provider adapters (`pushRemotePayment`):
**Rillet** `createInvoicePayment`/`createBillPayment` (`POST /{invoices,bills}/{id}/payments`,
flat body `{ amount, date, account_code }` — `date`, NOT `payment_date`; bill path
VERIFIED sandbox 2026-08-11). **Xero** `createPayment` (`PUT /Payments`
`{ Payments:[{ Invoice:{InvoiceID}, Account:{Code}, Amount, Date }] }` —
**live-VERIFIED sandbox 2026-08-14**: bill flipped to PAID; the Account must be a
Xero `Type:"BANK"` account, and `EnablePaymentsToAccount` is NOT the gate for bank
accounts). **QBO** AP `createBillPayment` / AR `createPayment` via `writeEntity`
(**live-VERIFIED on a US sandbox 2026-11-30**: both closed their invoice and bill
in QuickBooks; needs `VendorRef`/`CustomerRef` + `PayType`/`BankAccountRef` (AP)
or `DepositToAccountRef` (AR)). Trigger: the
`payment` table has an event trigger (`20260807152238_payment-event-trigger.sql`)
+ a `${provider}-sync` `payment` subscription from `REQUIRED_SYNC_SUBSCRIPTIONS`
convergence (now Rillet/Xero/QBO; no migration backfill — see the subscriptions
section); the reconciler enqueues push only on a transition to Posted/Voided. (Phase G design lived in the
removed v2 engine spec; the behavior is documented in this section — see git for history.)

## Document representation model (bills, invoices, items)

AR/AP **documents** preserve Carbon's component amounts and account effects.
Base-currency GL parity also requires the provider to accept Carbon's FX snapshot.
Rillet uses REVENUE_RECOGNITION_ONLY invoices with a fixed rate and same-day
recognition; AR_ONLY ignores the invoice rate and initially credits deferred
revenue, so it cannot mirror Carbon's posting. Spec:
`.ai/specs/implemented/2026-08-05-accounting-document-representation.md`.

- **AP bills = account-costed replay of the posted "Purchase Invoice" journal**,
  NOT the item's account. `core/document-costing.ts` is the shared core:
  `loadBillCostingLines(db, { companyId, billId })` reads the
  posted journal (`journal.sourceType='Purchase Invoice'`, `status='Posted'`),
  excludes original AP/IC control rows using `classifyAccountingPostingRole` from
  `@carbon/utils` (never today's payables default), and returns base-currency debit-signed
  `CostingLine[]` (+ `currencyCode`/`exchangeRate`, document total, base currency and precision). Item labels are joined via
  `journalLine.documentLineReference` (`purchase-invoice:<purchaseOrderLineId>`
  → `purchaseOrderLine.itemId` → `item`); direct no-PO / variance lines have
  `sourceItem: undefined`. `toTransactionCurrencyLines(lines, {exchangeRate, documentTotal, decimalPlaces})`
  multiplies base values by the foreign-per-base rate, rounds at document
  currency precision, and reconciles only a permitted rounding residual to the
  largest absolute line; its storage envelope derives from shared `SCALE`.
  Identity conversion also rounds; signed PPV is retained. The item is a **description
  label only** (`costingLineItemLabel`). Bill tax: see "Bill tax" below. FX bills pin the provider rate
  (Rillet named `exchange_rate` object, QBO `CurrencyRef` + reciprocal
  `ExchangeRate = 1/r`, Xero `CurrencyRate = r`, including foreign 1:1 snapshots).
  Rillet's directed pair is document currency → subsidiary base currency at
  `1/r`, not Carbon's base → document convention. Foreign1:1 must stay explicit.
  This direction is verified against the sandbox's independent journal report.
  Every bill syncer has a posted-status `shouldSync` (Draft excluded — no
  journal to replay). Missing original journal/control/account metadata throws
  the structured `UNMAPPED_ACCOUNTS` Warning before numeric reconciliation.
  A genuine costing amount discrepancy remains a failure. Provider builders
  accept costing-only rows and do not repeat the AP filter.
  - QBO bill emits `AccountBasedExpenseLineDetail` from a NEW bill-only builder
    (`buildQboBillLines`); it no longer uses the shared `buildQboExpenseLines`
    or `ensureDependencySynced("item")`. Xero bill uses `buildXeroBillLineItems`.
    Rillet bill (`mapBillToRilletBill`) is the reference (prepends the label;
    QBO/Xero substitute it). Account codes resolve through the shared
    `loadAccountCodesById` (Xero) / `loadQboAccountRefsById` (QBO) /
    `loadRilletAccountCodesById` (Rillet).
  - **Bill tax.** The purchase posting splits each line's tax. The recoverable
    share posts to Tax Paid. The non-recoverable share stays in cost, and so
    does the line's share of the UNTAXED header freight
    (`purchaseInvoiceDelivery.supplierShippingCost`, weighted on gross). A cost
    leg is therefore net + non-recoverable tax + freight, and its taxable base
    CANNOT be derived from its amount.
    `loadBillCostingLines` returns every leg and flags each tax leg by its
    posting role (`classifyAccountingPostingRole`): `"TaxPaid"` →
    `taxLeg: true`; `"ReverseChargeTax"` (`REVERSE_CHARGE_TAX_POSTING_DESCRIPTION`,
    the credit for self-assessed tax) → `reverseChargeLeg: true`. It also
    returns the bill's `taxLedger` rows (`BillTaxLedgerRow`, base currency).
    - `resolveCostingLineTax` ties each cost leg to one tax
      (`{ taxCodeId, taxPercent }`). The journal names no invoice line, so it
      tries, in order:
      1. the one tax every line of the bill shares;
      2. else the invoice lines of the leg's purchase-order line;
      3. else the direct (no PO) lines on the leg's account;
      4. else `tax: null`.
    - **One shared planner, `planBillTaxLines`** (`core/bill-tax-plan.ts`),
      used by Xero and QBO. A provider does no tax maths of its own: Xero maps
      each planned line to a `TaxType` (`buildXeroBillLineItems`,
      `xero/entities/bill-lines.ts`), QBO to a `TaxCodeRef`
      (`resolveQboPurchaseTaxLines`, called from
      `quickbooks-online/entities/bill-lines.ts`).
      1. `billSendsTax` decides. No Tax Paid leg and no zero-rated coded leg:
         every leg replays at no tax, **byte-identical** to before, and the tax
         catalog is never read (`replayBillTaxNeutral`).
      2. Otherwise the Tax Paid legs come out. Their converted total is
         `toDocumentTaxTotal` (the legs summed, then converted ONCE; leg-by-leg
         rounding drifts by up to half a unit per leg). `toTransactionCurrencyLines`
         reconciles the cost legs against the same figure.
      3. `recoverableByCodeFromLedger` gives each code's recoverable tax R
         (Σ`recoverableAmount`) and recoverable net N. A ledger line (one row
         per component, components sharing the line's `taxableAmount`) adds
         `taxableAmount × recoverable ÷ tax` ONCE, so a fully recoverable line
         adds its whole net. N is never R ÷ rate: per-line rounding of the
         supplier's VAT (net 2.53, VAT 0.51) would push R ÷ rate past the legs
         (refusal) or short of them (a stray 1p no-tax line). The codes' R are
         converted with `distributeRoundingResidual`, so they sum exactly to
         the Tax Paid total; N is converted with `toDocumentAmount`. A ledger
         that disagrees with Tax Paid refuses.
      4. `allocateRecoverableTax`: N fills that code's legs of the same sign,
         largest first, each up to its own amount. Each piece's tax starts at
         `round(piece × the code's rate)`, and R minus their sum goes one minor
         unit per piece, largest remainder first (`distributeRoundingResidual`).
         So every piece is within one minor unit of net × rate (the provider
         check) and the pieces sum to R. Never spread R in proportion to net:
         R ÷ N is not exactly the rate, so the largest piece would absorb the
         small lines' rounding and fail the check (1000 + 5 × 2.53 at 20%). A
         leftover larger than one unit per piece refuses with the Warning.
         Each piece is a line at the mapped purchase rate with its tax. The
         rest of the leg is a second line on the same account at no tax (Xero
         `NONE`, QBO the company's non-taxable code from `qboNonTaxableCode`).
         On a fully recoverable code (`RecoverableTax.fullyRecoverable`: the
         ledger's recoverable equals its tax), that rest and the code's legs
         left whole are `untaxedPurchase`: header freight, or a variance that
         offsets it. A foreign bill allows one minor unit per leg
         (`perLegTolerance`) for conversion rounding: a leg that close to the
         unplaced net is taken whole.
      5. Every other leg is one line: a code at 0% (zero-rated or exempt) at its
         mapped rate with tax 0, so the net reaches the return (UK box 7); tax
         folded into cost (r ≠ 0, nothing recoverable), no code, or `tax: null`
         at no tax. On Xero, a leg with no code and no tax, and an
         `untaxedPurchase` line, take the mapped "no tax code" fallback rate
         with `TaxAmount` 0 when the purchase fallback is on and the bill has
         no reverse-charge leg (`takesBillFallback`; see "Tax-code mapping"),
         as untaxed sales shipping does. A partly recoverable leg's rest holds
         tax in cost and stays `NONE` (deferred box 7 work).
      Legs of a code that cannot absorb N (none tied to the code, or too small)
      refuse with the `UNMAPPED_TAX_CODES` Warning. Every refusal is a
      `JournalEntrySyncError` with `warning: true`, never a plain Error.
    - **Reverse charge — Phase 1.** A bill with a Reverse Charge Tax leg sends
      NO tax: every leg, the Tax Paid and Reverse Charge Tax legs included, is an
      account line at no tax, as before bills carried tax. This keeps GL parity.
      Provider reverse-charge rates are not mapped yet.
      <!-- UNVERIFIED: how Xero (reverse-charge TaxTypes) and QBO (reverse-charge codes) take a reverse-charge bill natively; Phase 1 avoids them -->
    - **Supplier memos share the split.** Xero's credit note and QBO's vendor
      credit call `planMemoRecoverableLines` (recoverable net = net × share,
      recoverable tax = tax × share, through `allocateRecoverableTax`) with the
      share from `loadMemoRecoverableShare` (the memo's tax-ledger rows; a
      coded taxed memo with none waits for a repost). Both live in
      `core/bill-tax-plan.ts`. A Reverse Charge supplier memo goes out
      tax-neutral (Xero `NONE` for the gross; QBO no tax fields).
    - Xero sets `LineAmountTypes: "Exclusive"` only when a line carries a mapped
      `TaxType` (`hasXeroMappedTax`). QBO sends `GlobalTaxCalculation: "TaxExcluded"`
      and `TxnTaxDetail` (`buildQboTxnTaxDetail`) outside the US. A QBO US company
      has no purchase tax codes, so its bills replay as before and the Tax Paid
      legs stay account lines.
    - Every tax resolves before `ensureDependencySynced`, so a refused bill
      pushes no vendor.
    - **Rillet is unchanged.** It replays every leg, Tax Paid and reverse-charge
      legs included, as an account line with no `tax_rate`.
    <!-- UNVERIFIED: the taxed Xero and QBO bill payloads (two-line split, zero-rated leg, TxnTaxDetail) are pinned by unit tests only; no provider sandbox accepted them yet (plan Task 39) -->
- **AR invoices are ACCOUNT-referenced, not item-referenced** (changed 2026-09-28).
  Every line carries a SYNTHETIC item standing for the posted revenue ACCOUNT —
  a Rillet product / QBO Service item provisioned per account, or nothing at all
  on Xero, whose lines are account-coded already. Two helper items per company
  instead of a mirrored parts catalog.
  This reverses the 2026-08-05 spec's item-referenced AR decision, whose stated
  premise was "the item's revenue account *is* what the invoice should post".
  That premise is false in current Carbon: there is **no per-item revenue
  account** in the schema — `post-sales-invoice` credits
  `accountDefault.salesAccount` for ALL merchandise and
  `salesShippingRevenueAccount` for shipping (posting groups were dropped). So
  the item reference bought subledger detail only, and the posted GL is
  byte-identical without it. The trade-off is real and deliberate: the
  provider's AR subledger loses per-product breakdown (the item name stays in
  the line Description; Carbon remains the system of record for sales detail).
  The account is REPLAYED from the posted journal
  (`salesRevenueAccountId`/`requirePostedSalesAccountId`, the same discipline
  shipping already used), so changing a default after posting cannot change the
  account a retry uses. Rillet/QBO helper items live under the `salesItem`
  mapping entityType beside the existing `shippingItem`; Rillet's shipping
  idempotency key is deliberately unchanged so existing installs keep deduping.
- **Service job lines go to Service Revenue, not Sales.** `post-sales-invoice`
  credits a line with `serviceJobId` to `accountDefault.serviceRevenueAccount`
  (else `salesAccount`), description "Service Revenue", after a "Contract
  Assets" leg for the job's accrued revenue (`.claude/rules/service-jobs.md` →
  Revenue). `classifyAccountingPostingRole` (`@carbon/database`
  `accounting-posting.ts`) maps "Service Revenue" to the `ServiceRevenue` role;
  the "Contract Assets" leg stays unclassified, so the provider books the whole
  line as revenue (the run journals that accrued it do not sync).
  `loadSalesInvoices` replays `serviceRevenueAccountId` like
  `salesRevenueAccountId`. If no "Service Revenue" line posted (the accrual
  covered every service line), it reads the `creditAccountId` of the Accrual
  rows the invoice stamped (`billedBySalesInvoiceLineId`). Each component
  carries `serviceJobId`; `isServiceRevenueComponent` /
  `hasServiceRevenueComponent` / `hasSalesRevenueComponent`
  (`core/sales-document-components.ts`) split the document, and
  `requirePostedServiceRevenueAccountId` refuses with `UNMAPPED_ACCOUNTS` when
  the journal names no single account. QBO and Rillet provision a second
  synthetic sales item or product for that account (`ensureSalesItem` /
  `ensureSalesProduct`, the same one when it equals the Sales account); Xero
  puts the account code on the line (`getServiceAccountCode`).
- **AR invoices preserve separate sales, shipping and native tax components.**
  `core/sales-invoice-source.ts` is the single typed batch loader for all three
  invoice adapters: authoritative view totals, add-ons, line/header shipping,
  group-scoped currency metadata and the original posted Shipping Revenue
  account. `core/sales-document-components.ts` shares the internal posting
  breakdown, converts base amounts once and reconciles document rounding
  through `distributeRoundingResidual` (`@carbon/utils`) — **largest remainder,
  one minor unit per component**, ordered by component id so an exact tie
  resolves the same way whatever order the lines arrive in. Do NOT go back to
  concentrating the residual on a single component: that breaks the component's
  own percent/amount pair, and QBO's `tax = net × percent` preflight
  (`invoice-tax.ts`) then refuses the invoice with a message blaming the
  customer's tax configuration, which they cannot act on. A component's unit
  price is DERIVED from its reconciled net when the stored `convertedUnitPrice`
  mirror and the converted extension straddle a rounding tie (the two are
  rounded on independent float paths); it still refuses when no representable
  price can reproduce the net, which is a real quantity/total contradiction.
  Original journal reads scope company, document, source type and Posted
  status; the shared role selector excludes VOID descriptions. Missing or
  ambiguous original shipping accounts refuse sync before dependency writes.
  Changing defaults after posting cannot change the account used on retry.
  Merchandise and add-ons retain the item's existing sales mapping. QBO and
  Rillet provision reusable service/product helpers under `shippingItem`, keyed
  by the original shipping account (Rillet also includes base currency).
  Tax appears once through native provider fields; COGS stays on the pushed
  `Sales Shipment` journal. Each component carries `taxCodeId` and
  `taxPercent`. Header shipping is split by tax: one `HeaderShipping`
  component per (code, rate), from each line's allocated share at that line's
  rate when the line's code taxes shipping (`taxesShipping`), the rest untaxed.
  The first keeps the id `<invoiceId>:HeaderShipping`; the others add `:<index>`.
  A `NonTaxableAddOn` has `taxCodeId: null`, which overrides the line's code:
  inheriting the code at zero tax made the provider rate check refuse it.
  - Xero sends one monetary unit per component, keeping original quantity and
    unit price in Description. This preserves net and native tax for bulk
    quantities and fine unit prices. Actual invoice/bill POSTs use `unitdp=4`;
    amounts that cannot be represented at Xero's two-decimal monetary boundary
    are refused before document writes rather than rounded away. Tax magnitude
    cannot exceed the monetary line unit; exotic/negative taxable adjustments
    still need provider acceptance. [Xero rounding contract](https://developer.xero.com/documentation/guides/how-to-guides/rounding-in-xero/).
    CurrencyRate is omitted only for identical currencies; foreign 1:1 stays
    explicit. Preflight and mocked transports do not prove returned-provider
    totals; connected acceptance must compare those independently.
  - **Open gap (QBO multicurrency off)**: QuickBooks ignores `CurrencyRef` when
    the company has multicurrency off and books the document-currency amounts
    as home currency, and nothing refuses such a document first (a EUR invoice
    worth 4,800 USD went in as 4,416 USD on a US sandbox, 2026-11-30).
  - QBO (`resolveQboInvoiceTax`, `invoice-tax.ts`): a component with a Carbon
    tax code uses its mapped QuickBooks code (`resolveQboLineTax`). A legacy
    component (no code) matches its percentage to one active single-rate code
    (in the US, a code whose rates sum to it). A US code is a tax group of one
    or more rates (`qboUsSalesRates`): QuickBooks books each rate on the
    transaction's taxable net rounded on its own, so the push sends exactly
    those `TaxLine`s (`usTaxLines`) and refuses with `UNMAPPED_TAX_CODES`,
    naming both amounts, when their sum differs from Carbon's tax (a
    multi-rate group can be a cent off; a one-rate group never is).
    US line `TAX`/`NON` values are documented protocol markers, so an
    untaxed US invoice does not require catalog marker rows. Nonzero US
    transaction tax rates and all non-US line codes still resolve from the
    real active catalog; missing/ambiguous configuration raises
    `UNMAPPED_TAX_CODES` before dependencies. Tax goes in `TxnTaxDetail`, one
    `TaxLine` per rate. A mapped 0% code keeps its tax line outside the US, so
    its net reaches the return. Outside the US the invoice sends
    `GlobalTaxCalculation: "TaxExcluded"`; a US invoice sends a `TxnTaxCodeRef`
    and allows one transaction code. Failed catalog reads evict the
    cached promise so another invoice can retry. [Intuit SDK tax contract](https://intuit.github.io/QuickBooks-V3-PHP-SDK/quickstart.html#constructing-entities-with-tax).
  - Xero: each line's `TaxType` comes from `resolveXeroTaxType`
    (`providers/xero/tax.ts`), with the context from the syncer's one
    `XeroTaxContextLoader` (`forLines`). A line `sendsProviderNoTax` names is
    `NONE`: an untaxed line (no code, 0%, no tax) in a direction that uses no
    codes, or a Reverse Charge purchase line. When no line needs a rate the
    loader reads only the tax-code facts, never `GET /TaxRates`. Any other
    line goes through `resolveProviderTaxRate`. Sales orders, purchase orders
    and credit notes resolve the same way.
  - Xero purchase order: amounts are the order currency's
    (`supplierUnitPrice`, `supplierExtendedPrice`, `supplierTaxAmount`,
    `supplierShippingCost`), never the base-currency generated columns, under
    the order's `CurrencyCode`. Each line's shipping is a line of its own
    (`xeroPurchaseOrderLineParts`): the line's tax is split between goods and
    shipping, each starting at net × rate, so each line's tax check is on its
    own `LineAmount`. The QBO PO still sends base amounts without shipping.
  - Rillet REVENUE_RECOGNITION_ONLY accepts the same directed fixed rate as bills.
    Each item has a DAILY revenue period beginning and ending on Carbon's
    posting date, also used as the remote invoice/FX date. The interim
    deferred-revenue entries net to zero and recognition
    credits the mapped revenue account; shipping retains its original-account
    override. Native invoice/bill DELETE handles Carbon Voided status before
    the mapped-create idempotency shortcut. Reconciliation and the outbound
    sweep include mapped voided documents/payments, and mapping tombstones stop
    repeated deletes. Compare independent remote GL, including recognition
    and reversal, instead of treating create HTTP200 as accounting parity.
- **Sales invoice line discount reaches providers at NET.** `salesInvoiceLine.discountPercent`
  (a 0–1 fraction, merchandise only; add-ons and shipping are never discounted) is loaded by
  `loadSalesInvoices` (`sales-invoice-source.ts`, `lineAmount = quantity × unitPrice × (1 −
  discountPercent)`, the expression the `salesInvoices` view and `calculateSalesPostingAmounts`
  use) and carried on `SalesInvoiceLineSchema.discountPercent` (optional; absent = 0, so a line
  pulled back from a provider carries its net price). `buildSalesDocumentComponents` sends every
  provider the NET unit price: `unitPrice` and `convertedUnitPrice` are both LIST prices, the
  discount is applied to each before they are reconciled, and a discounted converted price is
  rounded to storage scale. Pinned by `sales-document-components.test.ts` and the Xero / QBO /
  Rillet invoice tests. Contract invoices (drafted by `create-contract-invoices`) are ordinary
  `Service` lines with a `discountPercent`, and no mapper treats them differently. But Carbon
  posts their revenue legs to Contract Assets / Deferred Revenue with `documentType 'Contract'`
  / `documentId` = the contract (`planContractInvoiceLine`, `invoicing.service.ts`), never to Sales, so
  the selection caveat of rental lines below applies to them too: a reader of an invoice's
  `documentType = 'Invoice'` journal lines never sees a contract revenue leg.
  <!-- UNVERIFIED: which account each provider books a contract invoice line to remotely -->

- **Rental invoice lines — provider behavior is a spike pending, not a
  decision.** A rental agreement drafts sales invoices whose lines are
  `invoiceLineType 'Rental'` with **no item** (`itemId` null;
  `rentalLineType` Rent / Charge / Purchase Option; an early-return credit
  is a Rent line with a NEGATIVE unit price). Carbon posts their revenue legs to
  Contract Assets / Deferred Revenue (Rent of a `Rental` line), Rental Income (Charge) or
  Net Investment in Leases, an ASSET (Rent and Purchase Option of a `Sale`
  line, i.e. a sales-type lease), NOT to the Sales default, and those legs carry `documentType 'Rental Agreement'` /
  `documentId = rentalAgreement.id` — only the AR and tax legs keep
  `documentType 'Invoice'`. Anything that selects an invoice's journal lines by
  `documentType = 'Invoice'` (`sales-invoice-source.ts` shipping-account read,
  `document-costing.ts`, `invoicing.service.ts` control-line totals) therefore
  never sees a rental revenue leg; today none of them needs it, but a future
  "replay the invoice's revenue accounts" mapper would miss them. Static read of
  the current mappers (`sales-document-components.ts` turns an itemless line
  into a `Merchandise` component with `itemId` null):
  - **Xero** (`buildXeroSalesInvoiceLines`): the line goes out with
    `AccountCode` = the company's `accountDefault.salesAccount` code and no
    `ItemCode`, so the remote invoice books rent to Sales, not to Deferred
    Revenue / Contract Assets. <!-- UNVERIFIED: not exercised against a Xero
    tenant; whether a negative early-return line is accepted is also untested -->
  - **QBO** (`buildQboInvoiceLines`): an itemless component is sent as
    `SalesItemLineDetail` with NO `ItemRef` (the throw only fires when an item
    or shipping id fails to resolve). <!-- UNVERIFIED: which income account
    QuickBooks books an ItemRef-less line to, and whether it accepts it, is
    untested -->
  - **Rillet** (`preflightRilletComponents`): refuses the whole invoice with
    the structured `UNMAPPED_ACCOUNTS` Warning "Cannot sync invoice: Rillet
    revenue recognition lines require a product and positive quantity; some
    components have no item or unsupported quantities" — rental invoices park
    as Warnings. (Static read; not exercised against a Rillet sandbox.)
  The spec's intent (§1 Sync) is an account-costed line to the deferred-revenue
  account per provider, or an exclusion with a reason code relying on the
  `Revenue Recognition` journals (`POSTING_POLICY` `defaultEnabled: false`, so
  those journals do not push unless the company turns them on). None of that
  is built; record the outcome per provider here when the spike runs.
- **Provider items are non-tracked** so the provider never posts inventory
  (bills) or COGS (invoices): Xero pushes `IsTrackedAsInventory: false` on
  create and OMITS the flag on update (Xero rejects untracking an item with
  stock/txns; a still-tracked remote logs a recorded warning to untrack
  manually). QBO items are Service/NonInventory (never Inventory).
- **PO / SO / Quote stay item-referenced** — no GL constraint (QBO PO
  keeps `buildQboExpenseLines` / `ItemBasedExpenseLineDetail`). Their lines
  carry mapped tax (see "Tax-code mapping"). A QBO PO outside the US puts a
  `TaxCodeRef` on each line and sends `TxnTaxDetail` with
  `GlobalTaxCalculation: "TaxExcluded"`. A partly recoverable PO line is NOT
  split as a bill leg is: a PO posts nothing, and an item line's amount must
  stay quantity × unit price. A QBO US company's PO sends no tax fields.

## Card charges as provider objects (`charge` entity)

A Carbon `charge` (Ramp card spend, `.claude/rules/ramp-integration.md`) is
pushed as each provider's **native card-charge object** instead of an opaque journal
entry — Rillet `POST /charges`, QBO `Purchase` with `PaymentType: "CreditCard"`, Xero
`BankTransactions` `Type: "SPEND"` on the `CREDITCARD` bank account. Every one of them
derives the same posting Carbon's `Charge` journal already books (debit the
coded lines, credit the card liability), so the switch carries no GL-drift risk and
recovers the merchant (vendor) and dimensions the journal path dropped. Ramp receipts stay
on Carbon `document` rows; Rillet additionally uploads them best-effort after create, while
the Xero and QBO charge adapters do not currently attach remote files. Entity type `charge`
(`AccountingEntityType`, `ENTITY_DEFINITIONS`,
`DEFAULT_SYNC_CONFIG`, `SyncConfigSchema`); table map `charge → charge`
(`events/sync-tables.ts`); subscription `{ table: "charge", INSERT/UPDATE }`
in `COMMON_PUSH_TABLES` for all three providers; the event trigger and tenant-safe
`supplierId` relationship are converged by
`20260919152233_ramp-integration.sql` (no subscription backfill —
runtime subscription convergence). Syncers:
`providers/rillet/entities/charge.ts` (`RilletChargeSyncer`, reference), plus the Xero
and QBO adapters cloned from their bill syncers. Costing lines come from the shared
`loadChargeCostingLines` (`core/document-costing.ts`): the posted journal's
coded lines minus the card-liability line (identified by the header's `cardAccountId`,
not a description role), base-currency debit-signed, with dimensions.

**Per-row policy, not per source type.** `POSTING_POLICY["Charge"]` stays
`representation: "journal"`; `getJournalPostingPolicyDecision` (`core/posting.ts`)
carries an additive carve-out beside the Inventory Adjustment one:
`isDocBackedCharge({ type, hasSupplier }, docSync)` → `DOC_BACKED` with
`backingDocument: { entityType: "charge" }` only when the `charge` entity is enabled
AND the row is a `Charge` with a supplier (or a `Credit` where the provider is in
`CHARGE_CREDIT_PROVIDERS` — Xero, QBO and Rillet; Rillet posts a Credit as a charge with
NEGATIVE items, which its sandbox accepted on 2026-09-10). `Payment` / `Cashback` / `Repayment` rows (card-liability ↔ bank movements, no
vendor) and a Charge with no merchant supplier keep pushing as journal entries. The
executor (`reconcile-executor.ts`) and the event planner (`planJournalPostingOperation`)
resolve the backing row through the shared `loadChargePolicyInputs`
(`accounting-sync-operations.ts`): **journal LINES → `documentType = 'Charge'`,
`documentId = charge.id`**, then one `charge` query per batch (`type,
supplierId`), with `charge.journalId` only as a fallback for unlinked journals.
The line link is what the posting journal AND the "VOID Charge" journal share —
the void is a NEW Posted journal (`post-charge`, no `reversalOfId`), so keying on
`charge.journalId` resolved only the original and the void pushed as a plain
journal entry on top of the charge DELETE, netting Rillet to minus one charge (found live
2026-09-10, fixed the same day). Each charge syncer's `shouldSync` mirrors the same rule, so
the spend reaches the provider as exactly one of the two, never both and never neither. Already-
synced journals are never re-planned (`reconcileJournal` skips covered rows).
Statuses: `SWEPT_CHARGE_STATUSES = ["Posted", "Voided"]`; the sweep pages
`charge` by `transactionDate` (+ `voidedAt` for late voids) filtered to
`type IN ('Charge','Credit')`. `ChargeSyncerBase` handles the lifecycle uniformly: a
successful create is mapped before the batch advances; a mapped Void invokes the provider's
native delete and tombstones the mapping only after the provider confirms it. Rillet uses
`DELETE /charges/{id}` (**live-verified 2026-09-10**: GET → 404); Xero rereads the complete
bank transaction and POSTs that resource with `Status: DELETED`; QBO performs the required
`POST /purchase?operation=delete` with its current `SyncToken`. The Xero/QBO paths follow their official
contracts but still need live sandbox verification. A Voided charge without a durable remote
id fails closed as `UNCONFIRMED_REMOTE_VOID` for manual provider verification rather than
claiming success. QBO's
`DepartmentRef` is header-level on a `Purchase` (only `ClassRef` is per line) and its
`TxnDate` is the posting date (already period-shifted by the Ramp sync). Both
adapters use provider-prefixed aliases (`XeroCardCharge`, `QboCardCharge`) of the shared
`CardChargeSource` in `core/card-charge-source.ts`; the shared loader batches tenant- and
provider-scoped local rows for one drain. Create retry identity is provider-specific and
stable: Rillet's entity-scoped idempotency key, Xero's deterministic Carbon `Reference` lookup
plus its six-minute idempotency key, and QBO's deterministic `requestid`. QBO retains sparse
updates with `SyncToken` retry. Each successful item links immediately, so a later item failure
cannot lose the earlier remote identity.

**Rillet charge — live-verified 2026-09-10 on the sandbox** (`.ai/plans/2026-09-19-ramp-integration.md` Part C): `POST /charges` lands with `vendor_id` (the merchant vendor, JIT-synced), one item per coded line (`account_code`, amount, `fields[]` = the auto-provisioned Cost Center Field + value), `charge_date` = transaction date, `impact_date` = posting date, both `external_references`. Two preconditions a customer must meet, both surfaced truthfully rather than guessed: (1) every account on the charge must be mapped (Account Mapping tab → "Match by code"), else Warning `UNMAPPED_ACCOUNTS` naming the ids; (2) **the Carbon account chosen as Ramp's card liability must map to a Rillet account of subtype "Credit Card"** — Rillet rejects anything else with `400 "Account <code> is not a credit card account"` (recorded as Failed with that message; remap and Retry). Rillet IS in `CHARGE_CREDIT_PROVIDERS`: a `Credit` (Delta refund) posts as a charge whose items are negative and its journal records `Excluded/DOC_BACKED/charge` — one representation, never both (before the flip it verifiably closed Skipped with the journal pushed instead, so the mirror holds both ways).
The tie-out needs nothing new: `getBackingDocumentDelivery` is entity-type-generic and
`journalLine.documentId` already carries the `charge.id`.

`charge.supplierId` (same migration) is the merchant resolved to a Carbon
supplier by the Ramp sync (`resolveMerchantSupplier`: mapping under entityType
`merchant` by Ramp `merchant_id` → exact-name match to an existing supplier → the
single `"Card Merchant"` **house supplier** per company — never one supplier per
merchant; see `.ai/specs/2026-09-19-ramp-integration.md`); the existing
vendor syncers carry it to the provider via `ensureDependencySynced("vendor")`. Since
card spend collapses to that catch-all vendor, each charge adapter now sets the charge
**line description** to `charge.merchantName ?? line.description ?? charge.memo` so the
pushed charge still shows which merchant the spend was at.

**Ramp inbound financial records are staged transactionally.** Charges and bills
advisory-lock a company/Ramp id and atomically stage their Draft header, lines, supporting
rows, and mapping before calling the posting; ambiguous responses require a
tenant-scoped reread proving `Posted`. Single-PO bills preserve exact covered-line provenance
and quantity, while multi-PO bills remain standalone instead of choosing an arbitrary order.
Mapped card Drafts refresh their header and coding from validated Ramp input atomically;
Posted cards cannot be rewritten. Payment/Cashback reject coding lines they would otherwise ignore, and
Charge/Credit/Repayment require finite positive line magnitudes. Post and reversal allocate
journal-line ids before insertion, so dimension linkage never depends on RETURNING order.

Bill payments and reimbursements follow the same rule.
`ramp-sync-bill.ts` owns the bill-payment drain/confirm family and delegates each item to
`syncRampBillPayment` in `ramp-sync-payment.ts`. `stageRampPaymentDraft` writes or resumes
the Draft `payment`, `invoiceSettlement`, and Ramp mapping in one Kysely transaction while
preserving the stored source-FX snapshot; `createOrResumeRampPayment` posts and accepts an
ambiguous posting response only when a tenant-scoped reread shows the payment is
Posted. Card-backed bill payments are confirmed without an AP payment because the card
transaction already represents the cash movement.
The explicit card set includes `ONE_TIME_CARD_DELIVERY`; only documented bank rails enter
the AP bank-payment path. Unknown methods, vendor credits, manual payments, and other
unmapped funding semantics fail visibly rather than becoming a statement-bank payment.
`ramp-sync-reimbursement-family.ts` owns listing and confirmation and delegates an item to
`syncRampReimbursement` in `ramp-sync-reimbursement.ts`. The staging helper uses an
advisory lock scoped to the company and Ramp reimbursement id, then
`stageOrResumeRampReimbursementInvoice` atomically creates the supplier interaction, Draft
purchase invoice, delivery, lines, and mapping. It may adopt only one unposted system Draft
whose expected Ramp reference, supplier, dates, currency, complete delivery/line structure,
coding and amounts match, with valid preserved FX, zero tax/shipping, and no PO/item/asset
provenance. Partial or mismatched reference-only invoices are rejected without rewriting.
The family confirms Ramp only after the
invoice, and the payment when Ramp-paid, are observably Posted. Do not split either staged
write set into Supabase-client calls; those calls do not form a transaction.
`REIMBURSED` and `REIMBURSED_VIA_PUSH` require that payment; the supported invoice-only
states are `APPROVED`, `AWAITING_PAYMENT`, `AWAITING_PUSH_PAYMENT`, and
`MANUALLY_REIMBURSED`. Other states fail before any financial write. Repayment funding is
also explicit: only documented lowercase `ach` currently selects the bank offset; unknown
or statement-credit funding cannot fall through to a bank account.

Ramp outbound invoice export ships as a coded DRAFT-only bill push (live-verified
2026-09-11; the old release gate is gone). Like the AP bills pushed to QBO/Xero/Rillet, its
lines are the **account-costed replay of the posted "Purchase Invoice" journal**
(`loadBillCostingLines` + `toTransactionCurrencyLines`), NOT `purchaseInvoiceLine.accountId`
(null for item lines). Carbon `POST /bills/drafts` with `remote_id` (the echo guard +
bill-match key the inbound bill step dedupes on; Ramp 422s `enable_accounting_sync: false`
alongside a remote_id, and a draft is not in the `/bills` feed anyway), decimal
document-currency line amounts, per-line coding on Ramp's `"Category"` GL field + the custom
`"carbon-cost-center"` field, and NEVER submits (submit needs per-vendor Ramp payment config
Carbon doesn't own). Foreign-currency invoices require a finite positive
stored rate. Supplier lookup errors and failed pushes retain their outbound cursor
positions. There is no bill archive-on-settlement — a Ramp draft has no delete endpoint, so
Ramp owns the bill lifecycle after handoff (PO archive on Completed/Closed is separate).
Ramp ownership challenges require a valid body HMAC before callback or echo; query
parameters are unsigned and cannot supply the challenge. See `ramp-integration.md` for
these support boundaries.

## Reimbursements as provider documents (`reimbursement` entity)

A Carbon `reimbursement` (its own document since 2026-09-23 — NOT a purchase invoice to
an "Employee" supplier any more) is pushed as each provider's native object: Rillet
`POST /reimbursements`, QBO a `Bill` with `APAccountRef`, Xero an ACCPAY invoice. The
journal it derives is the one Carbon already posts — debit each coding line, credit the
employee payable — so the representation carries no GL-drift risk.

**The employee is linked through its own `employeeVendor` mapping entityType**, never
`vendor` (which holds Carbon supplier ids, and reusing it would recreate exactly the
vendor-master pollution this design removes) and never `employee` (reserved for a payroll
master sync; Xero's `Employees` is a different object from a Contact, so pointing it at a
Vendor id would poison it in advance). Precedent: the Ramp sync's `merchant` entityType.
Each provider JIT-creates its own vendor/contact and links under this key, wrapped in
`withTriggersDisabled()`.

Shared core: `core/reimbursement-source.ts` — one batched tenant-scoped load (header,
employee identity, employee-vendor mapping, lines, generic dimensions, currency scale),
plus the pure `mergeReimbursementLineDimensions`, `resolveReimbursementSyncGate` and
`validateReimbursementAccountMapping`. Create-only on all three providers
(`updateMappedCharges` stays false): a Posted reimbursement is immutable in Carbon, so
there is never a later edit to push.

Provider specifics that are easy to get wrong:

- **Xero `Reference` is ACCREC-ONLY.** On an ACCPAY the value the UI shows as "Reference"
  is `InvoiceNumber`, and a `Reference` sent on an ACCPAY is silently dropped. So the
  deterministic create-recovery key rides `InvoiceNumber` and recovery reads back
  `Type=="ACCPAY" AND InvoiceNumber==…` — the same shape the credit-note syncer uses for
  `CreditNoteNumber`. Using `Reference` looks right and passes unit tests while recovering
  nothing after a lost create response, which duplicates the document on retry.
- **Xero cannot segregate the payable.** Its AP control account is an org-level system
  account with no per-document override, so `validateReimbursementAccountMapping` takes
  `requirePayableAccount: false` for Xero alone. Demanding a mapping Xero cannot use would
  park documents it would have accepted.
- **Xero void** is `Status: "VOIDED"` (DELETED applies only to DRAFT/SUBMITTED) and Xero
  REFUSES it once any payment is applied; the refusal is surfaced, never tombstoned.
- **QBO** `Bill.APAccountRef` must reference a Liability account of sub-type Payables —
  a mismatched mapping is rejected by QBO with Intuit's own message.
- **Rillet payouts now work.** `POST /reimbursements/{id}/payments`
  (`{amount, date, account_code}`) exists, so the old
  `UNSUPPORTED_REIMBURSEMENT_PAYMENT` park is gone. Rillet reimbursement payments get
  their own composite id space (`reimbursement:<docId>:<payId>`) — without it a voided
  payout would `DELETE /bills/{reimbursementId}/payments/…`.

`REIMBURSEMENT_NATIVE_VOID_PROVIDERS` (`core/posting.ts`) is the capability declaration
the reconciler reads, and must stay in step with the syncers' `deleteRemote`: a provider
missing from it has its void silently suppressed as "no active native push mapping to
void", leaving the remote document live with nothing failing.

**Two jobs-side omissions that no typecheck catches** (the relevant types are
`Record<string, …>` or their own unions, so every one of these compiles green):
the `docSync` flag builders MUST set `reimbursementEnabled`, or `decideDocumentFamily`
reads `undefined` → false and every Reimbursement journal parks as a
`DOC_SYNC_DISABLED` Warning; and `reconcileDocument` picks accepted statuses by a ternary
chain that must have an explicit `reimbursement → SWEPT_REIMBURSEMENT_STATUSES` arm, or a
Posted reimbursement falls through to `SWEPT_INVOICE_STATUSES` (which never contains
"Posted") and never enqueues.

NOT live-verified — no provider sandbox credentials were available. Flagged VERIFY in
code: Rillet `external_references` on the reimbursement-payment body (undocumented on that
path, though the bill-payment path accepts it), QBO `APAccountRef` and
`POST /bill?operation=delete`, and the Xero VOIDED round trip.

## Dimensions (journal / bill analytics)

Journal-entry and bill line dimensions (`journalLineDimension`) map to provider
analytics fields. **Rillet sends ALL dimensions on every line and auto-provisions
what's missing** — there is no per-company slot/cap (Rillet Fields are unlimited).
`RilletTransactionSyncer.resolveLineDimensions(lines)` (`providers/rillet/entities/shared.ts`)
resolves each distinct dimension to a Rillet Field id (reuse an existing Field by
name, else `createField(name, "EXPENSES")` — journal entries + bills are
expense-side) and each value to a Field-value id (`upsertFieldValue` by the
value's readable label), persisting both in `externalIntegrationMapping`
(`entityType` `"dimension"` for the Field via `upsertDimensionMapping`,
`"dimensionValue"` for the value). The Rillet mappers iterate `line.dimensions`;
a dimension whose Field or value can't be provisioned is dropped from that line's
refs. `createField` (`POST /fields`) is VERIFY-flagged — confirm the payload on
the Rillet sandbox.

**Xero/QBO keep the slot system** (`dimensionSlots` + `maxJournalDimensionSlots`
= 2 each; `validateDimensionSlots`, the Dimensions settings tab). For Rillet the
slot config is now inert (the mapper no longer reads it) — the tab's slot editor
is dead config for Rillet only, left in place for the capped providers.

## Tax-code mapping (Xero and QBO only)

A Carbon tax code maps to one provider tax rate per direction: a Xero
`TaxType`, a QBO `TaxCode` id. Spec: `.ai/specs/2026-10-16-multi-jurisdiction-tax.md`
(grills 6, 8, 9, 10). Rillet maps no tax codes (grill 6).

- **Storage** (`core/tax-mapping.ts`): `externalIntegrationMapping` rows with
  `entityType` `"taxCode"` and `entityId` `<taxCodeId>:<direction>`
  (`buildTaxCodeMappingEntityId`; direction `sales` | `purchase`). One code needs
  both: Xero refuses a revenue rate on an expense account. Many codes may share
  one provider rate (`allowDuplicateExternalId: true`). `metadata` holds
  `externalName` and `externalRate` (0..1) for display only: the save reads
  them from the provider, and no check uses them.
- **"No tax code" fallback (Xero only, `NO_TAX_CODE_FALLBACK_PROVIDERS`)**:
  the sentinel `NO_TAX_CODE_MAPPING_ID` (`noTaxCode:<direction>`, same storage,
  no schema change). In a direction where the company uses any tax code AND
  the fallback row is mapped (`noTaxCodeFallbackDirections(usage, mappings)`),
  a line with no code, 0% and no tax (an exempt customer, a non-taxable item,
  header shipping on a code that does not tax shipping, a legacy untaxed line,
  a fully recoverable bill's untaxed freight) sends this mapped rate instead
  of `NONE`, so its net reaches the VAT return. An unmapped fallback never
  parks a document and never holds the sync off: those lines keep `NONE`, and
  the Tax Rates tab warns (`unmappedNoTaxCodeDirections`) that they stay off
  the VAT return. A company that starts using codes while syncing is not
  affected until it maps the row. A direction (or company) with no codes
  keeps `NONE`. QBO keeps its non-taxable code (`qboNonTaxableCode`).
- **Catalogs**: Xero `listTaxRates` (`GET /TaxRates`, ACTIVE only, `[]` on
  failure) → `toXeroTaxRateOptions` (a rate is a sales option unless
  `CanApplyToRevenue` is false, a purchase option unless `CanApplyToExpenses` is
  false; each option carries `reportTaxType` and `canApplyTo` by account
  class). QBO `listTaxRateOptions` → `qboTaxOptions`: outside the US, active
  codes with exactly one rate in the direction's list, no tax groups. A US
  company returns every sales tax code as a group (`TaxGroup: true`, even one
  rate), so in the US every active sales code whose rates are each on the
  amount (`qboUsSalesRates`) is offered at the sum of its rates, plus the
  `NON` marker as the 0% option for an exempt code (`QBO_US_NON_TAXABLE`: a
  line mapped to it goes out as `NON` with no tax line), and no purchase code: QuickBooks US has no purchase tax, and its bills, purchase
  orders and vendor credits read no mapping. `qboTaxDirections(country)` says
  which directions a company maps (sales only in the US); the Tax Rates tab
  shows the purchase rate as "Not needed" and the sync gate requires sales
  mappings only (`getProviderTaxDirections`, read from the company profile
  when sync is turned on).
  Live on a US sandbox with classic sales tax (no Automated Sales Tax),
  2026-12-03: the options listed the two groups and `NON`; an invoice with a
  line mapped to a two-rate group (7.1% + 2%) was created with the group as
  `TxnTaxCodeRef`, the line as `TAX` and one `TaxLine` per rate. QuickBooks
  recomputes those lines from the code, rounding each rate on its own, and
  ignores the amounts and `TotalTax` sent (a sparse update with `TotalTax`
  alone did not change it): 1,234.57 booked 87.65 + 24.69 = 112.34 where
  Carbon's rounded tax is 112.35. Such an invoice is refused rather than
  booked at a different amount (above).
  <!-- UNVERIFIED: a company with Automated Sales Tax on -->
- **Used-but-unmapped** (`loadTaxCodeUsage` + `computeUnmappedTaxCodes`,
  wrapped by `getUnmappedTaxCodes`): one statement with an EXISTS per source
  table per code (each on the table's `taxCodeId` index). A code, retired
  ones included, is used for sales when `customerTax`, `customerLocation`,
  `quoteLine`, `salesOrderLine`, `salesInvoiceLine`, `rentalAgreement`,
  `rentalAgreementCharge`, `customerContractLine` or a customer `memo` names
  it. It is used for purchases when `supplierTax`, `supplierQuoteLinePrice`,
  `purchaseOrderLine`, `purchaseInvoiceLine` or a supplier `memo` names it.
  Items and locations do not count. A Reverse Charge code needs no purchase
  mapping, and no code does for a US QuickBooks company (`directions`). The
  fallback row is never required.
- **Resolution** (`core/provider-tax.ts` `resolveProviderTaxRate`, shared by
  Xero `resolveXeroTaxType` and QBO `resolveQboLineTax`):
  1. A line with a code uses the code's mapping for the direction; an untaxed
     code-less line uses the fallback mapping when `noTaxCodeFallback` is set.
     No mapping, or a mapping to a rate the provider no longer offers
     (archived), raises the retryable `UNMAPPED_TAX_CODES` Warning.
  2. A legacy line (bare `taxPercent`, no code) matches its percentage with
     `pickRateByPercent`: one rate wins; among several, capital-goods rates
     (`CAP` in `ReportTaxType` or `TaxType`) drop out, then the one with the
     standard `ReportTaxType` (OUTPUT / INPUT) wins; else the Warning. A 0%
     legacy line takes the provider's `NONE` rate when it has one.
  3. The line's tax must be within one minor unit of `round(net × provider rate,
     decimalPlaces)`. Else the Warning: a code mapped to a rate with a different
     percentage is caught before the push, not on the VAT return. A Reverse
     Charge sale charges 0%, so only a 0% sales rate passes.
  4. When the line's account class is known (Xero: the chart's `Class`, read
     with the catalog), a rate whose `CanApplyTo<class>` is false raises the
     Warning ("cannot be used on liability account 2125"). The code checked
     always comes from the integration's account mapping
     (`loadAccountCodesById`): bills, invoices and credit notes send mapped
     codes. Purchase orders and quotes send Carbon's own `account.number`, so
     they check only when the mapping maps that account to the same Xero code
     (`verifiedXeroAccountCode`); otherwise the check is skipped. Never match
     a Carbon number against Xero's chart.
  `sendsProviderNoTax` runs first: a Reverse Charge purchase line (bill,
  purchase order, supplier memo) is tax-neutral in Phase 1 and needs no
  mapping (Xero `NONE`; QBO the non-taxable code on a PO, no tax fields on a
  vendor credit; `loadReverseChargeCodeIds`). Every syncer resolves tax
  BEFORE `ensureDependencySynced`, so an `UNMAPPED_TAX_CODES` Warning
  provisions nothing in the provider. Xero's `XeroTaxContextLoader` (one per
  syncer) memoizes the tax-code facts and the catalog and drops a failed read.
- **ERP surface**: the integration drawer's **Tax Rates** tab
  (`x+/settings+/integrations.$id.tsx` `getTaxRateTabData`,
  `modules/settings/ui/Integrations/TaxRateMapping.tsx`), rendered only for
  `TAX_RATE_MAPPING_PROVIDERS` (Xero, QBO). It lists "Unmapped tax codes" then
  "Tax codes", each with a Sales and a Purchase provider rate: the fallback
  row first (Xero), then active codes at their charged rate (0 for Reverse
  Charge), then retired codes documents still use. A mapping to a rate the
  provider no longer offers shows "Archived in the provider. Re-map it." A
  direction that uses codes with the fallback unmapped shows a warning. An
  empty Xero rate list counts as a failed read (`optionsError`).
  Intent `upsert-tax-code-mapping` saves one code through
  `saveTaxCodeMappings`: it re-reads the provider's options
  (`getProviderTaxRateOptions`, `settings.service.ts`), refuses an unknown
  rate and a non-0% sales rate for a Reverse Charge code, and stores the
  option's name and rate (`upsertTaxCodeMappings`, all or none, ids checked
  against `companyId`). **Match by rate** (`matchTaxCodesByRate`) proposes the
  `pickRateByPercent` winner for the code's charged rate, and never a
  purchase rate for a Reverse Charge code. It skips retired codes and codes
  with no component in force today (`inForce: false`): such a code charges 0%
  today, so the match would propose a zero rate.
- **Sync gate**: `update-sync-enabled` refuses ON while `getUnmappedTaxCodes` is
  non-empty (see "The sync switch" above).
- **Deferred (Phase 2, needs an accountant)**: the non-recoverable remainder of
  a partly recoverable purchase goes out at `NONE` (UK box 7 understated), and
  a reverse-charge bill reports nothing in boxes 1, 4 and 7.
- **Inbound bills carry no code**: a bill pulled from Xero or QBO writes
  `taxPercent` and `supplierTaxAmount` but no `taxCodeId`, so its posting folds
  the tax into cost, recoverable VAT included. Phase 1 does not map a provider
  rate back to a Carbon code.
  Each Xero bill line's account resolves through the account mapping (the
  Xero code must map to exactly one Carbon account); otherwise the bill parks
  with `UNMAPPED_ACCOUNTS`. A Xero code is never matched against a Carbon
  account number. Xero dates arrive as `/Date(ms)/` and are read with
  `toXeroDateString` (`xero/models.ts`).
<!-- UNVERIFIED: no Xero or QBO sandbox has accepted a document with a mapped tax rate yet (plan Task 39) -->

## Gotchas

- All DB writes during sync are wrapped in `withTriggersDisabled(database, tx => ...)` to break the loop (sync writes DB → event trigger → sync again). Since migration `20260811224732`, that suppression is **scoped**: `dispatch_event_batch()` drops only SYNC/WEBHOOK/WORKFLOW subscriptions while `app.sync_in_progress` is set (the loop/echo-prone types); SEARCH/AUDIT/EMBEDDING observers now see sync-written rows (v4 F13). **Exception:** payment sync-back invokes `post-payment` *outside* that tx (triggers enabled), like a user posting a payment — intended.
- Rillet create POSTs carry a deterministic, **entity-scoped** `Idempotency-Key`: `buildRilletIdempotencyKey` (`providers/rillet/provider.ts`) = sha256 of `companyId:operation:localId`; Rillet replays the stored response for 24h. The payload is deliberately **NOT hashed** (v4 Pillar C): a crash between the remote create and the local mapping write retries with a possibly-drifted payload, and a payload-sensitive key would mint a fresh key and duplicate the remote document. Contract pinned by `providers/rillet/__tests__/provider.test.ts`.
- The event-queue drainer (`events/queue.ts`) archives unknown-`handlerType` messages to pgmq's dead-letter table (`pgmq.a_event_system`) instead of crash-looping the whole drain (v4 F8) — a poison message can no longer wedge ALL event processing.
- `ContactSyncer.getRemoteId` checks both `customer` and `vendor` mappings (one Xero Contact backs both).
- Transaction syncers (PO, invoice, bill) use `ensureDependencySynced(type, localId)` for JIT dependency syncing (e.g. push the customer before its invoice); `dependsOn` is declared in `ENTITY_DEFINITIONS`.
- DELETE is entity-specific rather than generic: mapped documents/payments and native card
  charges implement provider-aware void/delete paths where supported; unsupported or
  unconfirmed deletes fail or park visibly and never receive a false tombstone.
- Don't hand-edit generated DB types; read the newest migration for schema truth.
- **Default-off journal types are opt-in per source type.** Despite the
  "no per-source-type on/off" framing above, `getJournalPostingPolicyDecision`
  (`core/posting.ts`) excludes a source type whose `POSTING_POLICY` entry has
  `defaultEnabled: false` with `SOURCE_TYPE_DISABLED` ("Source type … is
  disabled — enable it in the accounting sync settings to push these
  journals") unless the company's per-type config sets `enabled`. The
  default-off set (`POSTING_SYNC_DEFAULT_SOURCE_TYPES` excludes them) is the
  three return types, `'Revenue Recognition'`, `'Asset Transfer'`, `'Lease'`
  and `'Lease Run'`: a new journal type never starts pushing to a customer's
  external ledger unasked (plan decision 1 of
  `.ai/plans/implemented/2026-09-22-revenue-recognition-rentals-and-contracts.md` Part I).
  **`'Lease'`** (migration `20261006220301_fleet-rental-lease-enums.sql`,
  `packages/ee/src/accounting/core/models.ts`, `individual` granularity)
  carries the one-off lease journals, never a monthly run:
  - a sales-type lease's commencement (Dr Net Investment in Leases / Dr COGS /
    Dr accumulated depreciation, Cr Lease Revenue / Cr fleet class asset) and
    its end-of-term residual return (Dr Rental Fleet class asset or inventory /
    Cr Net Investment in Leases), written by `post-rental-agreement` with
    `documentType 'Rental Agreement'`;
  - a lessee lease's commencement or opening balance, modification,
    termination, purchase and the Cancel `VOID`, written by `post-lease` with
    `documentType 'Lease'` and `documentLineReference` = the leased asset
    (`leaseLine`).

  **`'Lease Run'`** (`20261011163133_lessee-lease-enums.sql`, same models file and
  granularity) carries the lease run's monthly journals: lessee interest and
  ROU amortization, rental deferrals and accruals, and sales-type lease
  interest. Before lease runs existed those rental rows posted inside
  `'Revenue Recognition'`; `20261011192957_lease-run-sync-policy.sql` copied
  each integration's `Revenue Recognition` setting
  (`metadata.settings.postingSync.sourceTypes`) to `Lease Run` where none was
  set, so they keep syncing exactly as before. Rent invoices go out through the
  invoice mappers (the Rental-line spike above). <!-- UNVERIFIED: no provider
  has been exercised with a Lease or Lease Run journal or a sales-type rental
  invoice -->

## Invoice and bill voids

Voiding a synced invoice or bill in Carbon voids the provider's copy for Rillet
(DELETE) and Xero. `DEFAULT_NATIVE_VOID_PROVIDERS` (`reconcile-executor.ts`) lists
both; QBO is not in it, so a QBO document voided in Carbon stays live there. Xero's
invoice and bill syncers call `pushXeroVoids` (`xero/entities/void.ts`) before the
normal push: `POST /Invoices/{id}` with `Status: "VOIDED"`, then the mapping gets
`metadata.voided = true` so the reconciler stops asking. Xero refuses to void a
document with a payment applied; that fails with Xero's message. A Paid invoice or bill goes out
`AUTHORISED`, never `PAID`: Xero refuses `PAID` on a write and marks the document
paid itself once the payment push applies the payment.

## Credit memos and supplier credits as provider documents

A Carbon `memo` pushes as the provider's native credit document — Rillet credit memo /
vendor credit, QBO `CreditMemo` / `VendorCredit`, Xero `ACCRECCREDIT` / `ACCPAYCREDIT`.
Two entity types (`creditMemo`, `supplierCredit`) read the SAME `memo` table; the party is
what separates them, resolved by the `"per-party"` `PostingSourceFamily` (customer →
`creditMemo`, supplier → `supplierCredit`) and never by the sign of the amount.

Direction is NOT derived from the party. `memoDirection` carries both `Credit` and `Debit`,
`memo`'s only party constraint is customer-XOR-supplier, and both list routes filter on the
party while offering direction as a separate filter — so all four combinations are legal and
authorable. `MemoForm` briefly derived direction from the party and force-submitted it,
which overwrote a stored direction on save; `invoicing.models.test.ts` pins the contract.

**Memo tax.** A memo stores its GROSS `amount`, plus `taxCodeId` and
`taxAmount`; the net is `amount − taxAmount`. A memo with neither goes out as
before, with no tax.
- A customer memo with tax goes out as one line for the net at the code's
  mapped sales rate with its tax (a legacy memo matches its percentage). Its
  posting moved all the tax through Tax Received.
- A coded supplier memo with tax mirrors its posting (`planMemoTax`), which
  moved only the recoverable share through Tax Paid. The share comes from the
  memo's `taxLedger` rows (`documentType 'Memo'`, `source 'Purchase'`). It
  splits like a bill leg: the recoverable net at the mapped purchase rate with
  the recoverable tax, the rest at no tax (Xero `NONE`, QBO the non-taxable
  code). A coded, taxed memo with no ledger rows refuses with
  `UNMAPPED_TAX_CODES` ("Repost the memo, then retry").
- A codeless taxed supplier memo kept all its tax in cost, so it goes out
  gross at no tax and is never percent-matched.
- QBO: a customer `CreditMemo` sends the line at net with `TxnTaxDetail`. A
  `VendorCredit` sends tax only outside the US.

Three things that are easy to get wrong, all of them shipped wrong once:

- **`computeReconcileDecision` needs an explicit arm.** Both types were wired into the
  entity union, `SNAPSHOT_TABLES`, `TABLE_TO_ENTITY_MAP`, `REQUIRED_SYNC_SUBSCRIPTIONS` and
  the outbound sweep, but had no `case` — so every ref fell to `default` and returned
  "not reconciled" while the memo's journal was simultaneously excluded as DOC_BACKED. The
  credit reached neither the provider's GL nor its subledger, and nothing failed. They must
  also be in the executor's `MAPPED_TYPES`, or `hasMappingWithExternalId` is always false
  and every pass re-enqueues a duplicate push.
- **The posted-status set is a lookup, not a ternary chain.** `DOCUMENT_POSTED_STATUSES`
  (`reconcile.ts`) maps each document entity type to its swept statuses. The chain it
  replaced fell through to the sales-invoice set, which never contains "Posted" — which is
  how a type with no arm silently never enqueued. Memos use their own
  `SWEPT_MEMO_STATUSES`, deliberately NOT a reuse of `SWEPT_CHARGE_STATUSES`: the values
  coincide today and would otherwise follow any future change to charge statuses.
- **Void support is per provider and must be declared.** Only Rillet has a memo void path;
  `BaseEntitySyncer` has no `deleteRemote`, so the Xero and QBO memo syncers cannot retract
  one. Voiding a Xero-synced credit memo therefore leaves AR permanently reduced in the
  ledger of record with nothing failing. That hole is declared rather than hidden — see
  `MEMO_NATIVE_VOID_PROVIDERS`, the counterpart of `CHARGE_NATIVE_VOID_PROVIDERS` and
  `REIMBURSEMENT_NATIVE_VOID_PROVIDERS`.

## Fixed-asset disposals are refused, not mirrored

`post-sales-invoice` posts NO `"Sales Account"` line for a `Fixed Asset` invoice line
(`sales-posting-amounts.ts`, `if (!isAsset)`) — the proceeds go to the asset's disposal
gain/loss accounts. `SalesDocumentComponent` therefore carries `invoiceLineType`, and
`isRevenueComponent` / `assertNoAssetDisposalComponents`
(`core/sales-document-components.ts`) are the one place that decides.

All three invoice mappers call `assertNoAssetDisposalComponents` and refuse a document
carrying a disposal. Without it a mixed part + asset invoice bound BOTH components to the
replayed sales-revenue account, so a $5,000 machine disposal appeared as $5,000 of sales
revenue and $0 of disposal gain — in the customer's ledger of record, with nothing failing.
Rillet used to refuse these incidentally (its preflight demanded an `itemId`, which an
asset line has not); dropping that demand so manual-charge and service lines could pass
removed the accidental guard, and this is the deliberate replacement. Replaying the
disposal accounts is the real fix and needs its own posting-role classification.

## One-shot master data sync (`accounting-master-sync`)

`accounting-master-sync.ts` + `apps/erp/app/routes/api+/integrations.master-sync.ts`,
reached from the **Import customers & vendors** and **Push customers, vendors & items**
actions declared on ALL THREE accounting descriptors (`packages/ee/src/{rillet,xero,quickbooks}/config.tsx`).
Provider and direction ride the query string, because `IntegrationActionButton` POSTs the
descriptor's `endpoint` with no body.

It replaced two mirror-image jobs. `accounting-backfill` (Xero-only route) pushed
unmapped Carbon records out, and also carried a journal-disposition phase — now the
separate `accounting-journal-backfill` — plus two PULL phases that could never run: they
gated on the entity's configured `direction`, and all three providers force master data to
`push-to-accounting` / `owner: "carbon"`, so `shouldPull` was always false.
`rillet-import-contacts` existed precisely BECAUSE of that, enqueueing
`pull-from-accounting` operations explicitly.

Seeds Carbon from a provider organization that already has contacts, and — the actual
point — writes the `externalIntegrationMapping` rows. `upsertRemote` resolves
`getRemoteId(localId)` before writing, so once a Carbon customer is linked, a sales
invoice raised in Carbon updates the ORIGINAL remote customer instead of creating a
second one. Same for vendors and bills.

- **Enumeration is a provider capability, not a branch.** `provider.listRemoteEntityIds(kind)`
  plus `capabilities.importableEntities` (`providerSupportsMasterDataImport` requires both,
  like the counterpart ladder). Rillet reuses its memoized org lists; Xero pages `/Contacts`
  with `IsCustomer==true` / `IsSupplier==true` SEPARATELY (its `listContacts` OR-filter would
  have made Carbon customers out of supplier-only contacts); QBO runs an unfiltered
  `SELECT * FROM Customer|Vendor`. A kind a provider cannot enumerate is reported as
  `notAttempted` rather than importing nothing and reporting success.
- **`direction` is a payload field, not a config read.** A pull here is a person overriding
  the automatic direction on purpose. A PUSH still respects the configured direction — an
  entity set pull-only must stay pull-only.
- The job lists per entity type in ONE step (Rillet cursors expire after 2 h and are never
  resumed), then enqueues ledger operations in `batchSize` chunks and drains each through
  the shared `drainSyncOperations`. `concurrency: { key: "event.data.companyId", limit: 1 }`
  — two concurrent runs would race on the name-match ladder below.
- A `RatelimitError` propagates out of the step so Inngest retries with backoff; the
  idempotency keys absorb the re-enqueue. (The old push path wrapped its drain in a helper
  that awaited `step.sleep` from INSIDE a `step.run` — a nested-step violation, removed.)
- **Direction is NOT changed.** Every provider's `build*SyncConfig` still forces
  `push-to-accounting` / `owner: "carbon"` for both entities, so no sweep, webhook or
  event pulls a contact on its own. The ledger row's own `direction` is what routes the
  drain to `pullBatchFromAccounting` — the same override the inbound webhook path uses.
- **Re-running is safe at two levels.** A linked record is skipped by
  `pullBatchFromAccounting`'s `owner: "carbon"` gate (Rillet never overwrites a
  Carbon-owned record), and an unlinked one resolves through `upsertLocal`'s match ladder:
  mapping row → the Carbon id on the record's own `carbon` external_reference (qualified
  by `carbon-company`, so another Carbon instance's colliding id is refused) → the name,
  which `customer_name_unique`/`supplier_name_unique (name, companyId)` makes a real key.
  A name match onto a supplier/customer already linked to a DIFFERENT Rillet record
  THROWS (named ids, visible in Sync Activity) rather than silently re-pointing the
  mapping.
- Rillet specifics: `RilletEntitySyncer` is Rillet plumbing only; the pull rejections moved to
  `RilletPushOnlyEntitySyncer`, which `RilletItemSyncer` and `RilletTransactionSyncer`
  extend. Customer and vendor extend `RilletEntitySyncer` and implement
  `mapToLocal`/`upsertLocal`.
- `fetchRemoteBatch` on both syncers reads ONE cursor-drained list for a multi-id batch
  and keeps the direct GET for a single id — Rillet has no get-many endpoint, so the
  alternative is N GETs. The list is memoized on the **provider** (`listCustomers`/
  `listVendors` in `provider.ts`), and the import builds ONE provider and reuses it for
  the id-listing step and every batch, so the full drain per entity type runs once for
  the whole import instead of once per 50-id batch (the drain builds a fresh syncer per
  batch, so per-syncer memoization alone would rescan). A failed list is not cached, so a
  retried batch can list again. On an Inngest replay the list step is skipped and the
  provider is fresh, so the first re-executing batch re-lists once — bounded, never
  per-batch.
- A Rillet contact email that collides with an existing same-class contact
  (`contact_email_companyId_unique (email, companyId, isCustomer)`, and `contact.email`
  is nullable) is **skipped**, not created/filled — the insert or fill-missing UPDATE
  would throw inside the shared pull transaction and roll back the mapping the import
  exists to write. The contact is secondary; the checked-up-front guard covers both the
  insert and the fill branches.
- **Not imported:** addresses (`address.countryCode` is an FK to `country.alpha2`, and a
  free-text Rillet country would fail the whole row) and payment terms (Carbon's is an FK
  to `paymentTerm`, and the outbound mapper does not read it either). A contact person is
  created only when Rillet carries an email — a Rillet contact has no person name, so
  with no email there is nothing a contact row would say that the customer row does not.
