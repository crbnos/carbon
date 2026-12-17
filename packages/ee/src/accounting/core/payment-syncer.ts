// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { posting } from "@carbon/api/postings.server";
import type { KyselyTx } from "@carbon/database/client";
import { round } from "@carbon/database/precision";
import { sql } from "kysely";
import { createMappingService } from "./external-mapping";
import { ProviderID } from "./models";
import {
  type NormalizedPayment,
  SETTLEMENT_KEY_SEPARATOR,
  upsertLocalPaymentDraft
} from "./payment-application";
import { isPaymentSyncbackEnabled, toPostingDateString } from "./posting";
import {
  BaseEntitySyncer,
  type BatchSyncResult,
  type SyncResult,
  stopsBatch,
  toSyncResultError
} from "./types";
import { withTriggersDisabled } from "./utils";

/**
 * PaymentSyncerBase — the family-agnostic, PULL-ONLY base for every payment
 * syncer. Providers implement `mapToNormalized` (native payment object →
 * NormalizedPayment) plus the remote-fetch/timestamp/shouldSync methods; the
 * base owns the write half:
 *
 *  1. In the base pull transaction, `upsertLocal` writes an idempotent **Draft**
 *     `payment` + `invoiceSettlement` via `upsertLocalPaymentDraft`.
 *  2. AFTER the transaction commits, the pull override invokes the native
 *     `post-payment` server function (`{ type: "post" }` for a settled payment,
 *     `{ type: "void" }` for a failed/void one), which builds the GL journal,
 *     sets `payment.journalId`, flips the status to Posted/Voided, and lets the
 *     invoice/bill status derive from the settlement.
 *
 * Posting is a separate invocation (not the base `withTriggersDisabled` tx) — it
 * runs with triggers ENABLED, exactly like a user posting a payment. Its journal
 * is a DOC_BACKED disposition and is never re-pushed to the provider, so the
 * provider's GL is not double-posted. This is intentional; do not add extra
 * trigger suppression around the post-payment call.
 */

export const PAYMENT_PULL_ONLY_MESSAGE =
  "Payments are pull-only: pushing Carbon payments to the accounting provider is not supported";

/**
 * Providers whose payment syncer overrides `supportsPaymentPush = true` — i.e.
 * they can write a Carbon-born payment back out as a provider payment document
 * (Phase G outbound write-back). The reconciler and the outbound sweep read
 * this to decide whether to page posted payments as candidate push refs.
 *
 * MUST stay in sync with each provider syncer's `supportsPaymentPush` override
 * (RilletPaymentSyncer, XeroPaymentSyncer, QboPaymentSyncer) — a provider in
 * this set whose syncer still rejects push would enqueue ops that only ever
 * Skip, and a provider absent from it whose syncer supports push would never be
 * swept.
 */
export const PAYMENT_PUSH_PROVIDERS: ReadonlySet<ProviderID> = new Set([
  ProviderID.RILLET,
  ProviderID.XERO,
  ProviderID.QUICKBOOKS
]);

type PendingPost = {
  paymentRowId: string;
  postAction: "post" | "void" | "none";
  actorId: string;
  /** A payment Carbon made, linked again: the link carries origin "carbon". */
  relinked?: boolean;
};

export abstract class PaymentSyncerBase<TRemote> extends BaseEntitySyncer<
  TRemote,
  TRemote,
  never
> {
  /**
   * Keyed by the composite remote id, populated during `upsertLocal` (inside the
   * base pull tx) and drained after commit to invoke `post-payment`.
   */
  private pendingPosts = new Map<string, PendingPost>();

  /**
   * Per-instance cache of the resolved integration metadata read from
   * `companyIntegration.metadata`. A drain reuses one syncer across its claimed
   * operations, so the read happens at most once per drain (mirrors the
   * journal-entry syncers' `getPostingSyncSettings` cache).
   */
  private integrationMetadataPromise?: Promise<unknown>;

  /**
   * `currency.decimalPlaces` per currency code, read once per syncer instance:
   * a drain pushes all of its claimed payments through one syncer.
   */
  private currencyDecimalPlaces = new Map<string, Promise<number | null>>();

  // =================================================================
  // Provider contract
  // =================================================================

  /** Map the native payment object + composite entity id → NormalizedPayment. */
  protected abstract mapToNormalized(
    remote: TRemote,
    entityId: string
  ): NormalizedPayment;

  /**
   * What the provider's payment says beyond the normalized shape. The default
   * says nothing: the company's bank account and the provider's id stand.
   *
   * @param _tx - The open transaction: a second connection taken inside it can
   * wait for ever on a full pool.
   */
  protected async readPaymentDetail(
    _tx: KyselyTx,
    _remote: TRemote,
    _normalized: NormalizedPayment,
    _remoteId: string
  ): Promise<{ bankAccount?: string; reference?: string }> {
    return {};
  }

  // fetchRemote / fetchRemoteBatch / getRemoteUpdatedAt / shouldSync are
  // implemented by concrete providers.

  // =================================================================
  // Write half (shared)
  // =================================================================

  /**
   * Identity passthrough: the real normalization needs the composite entity id,
   * which is only available in `upsertLocal`. The base pull flow calls
   * `mapToLocal(remote)` (no id) then `upsertLocal(tx, data, remoteId)`, so we
   * carry the raw remote through `data` and normalize in `upsertLocal`.
   */
  protected async mapToLocal(remote: TRemote): Promise<Partial<TRemote>> {
    return remote;
  }

  protected async upsertLocal(
    tx: KyselyTx,
    data: Partial<TRemote>,
    remoteId: string
  ): Promise<string> {
    const normalized = this.mapToNormalized(data as TRemote, remoteId);
    const actorId = await this.getDefaultUser(tx);
    const detail = await this.readPaymentDetail(
      tx,
      data as TRemote,
      normalized,
      remoteId
    );
    const bankAccount =
      detail.bankAccount ?? (await this.getBankCashAccount(tx));

    const result = await upsertLocalPaymentDraft(tx, {
      providerId: this.provider.id,
      companyId: this.companyId,
      actorId,
      bankAccount,
      paymentMappingId: remoteId,
      getNextReadableId: () => this.getNextPaymentReadableId(tx, normalized),
      normalized: detail.reference
        ? { ...normalized, reference: detail.reference }
        : normalized
    });

    this.pendingPosts.set(remoteId, {
      paymentRowId: result.paymentRowId,
      postAction: result.postAction,
      actorId,
      ...(result.relinkKey ? { relinked: true } : {})
    });

    return result.relinkKey ?? result.paymentRowId;
  }

  // =================================================================
  // Pull overrides: base upsert (Draft) + post-payment after commit
  // =================================================================

  /**
   * Payment mappings are identity-critical, so the base link is unsafe here:
   * a payment Carbon pushed already carries this remote id — under a
   * settlement-scoped key (`<paymentId>:<docId>`) for a multi-settlement
   * fan-out — with `metadata.origin = "carbon"` (the void-echo routing flag).
   * The base `link` would insert a second row for the same externalId (fatal:
   * the mapping table's unique-externalId constraint) or, on the bare-id
   * upsert path, `doUpdateSet` the metadata to null and wipe the origin.
   * When ANY payment mapping already carries this remote id, refresh its sync
   * timestamps and leave the row alone; only a genuinely new pull links.
   */
  protected override async linkEntities(
    tx: KyselyTx,
    localId: string,
    remoteId: string,
    remoteUpdatedAt?: Date,
    lastSyncedAt?: string
  ): Promise<void> {
    const txMapping = createMappingService(tx, this.companyId);
    const existing = await txMapping.getByExternalId(
      this.provider.id,
      remoteId,
      "payment"
    );
    if (existing) {
      await txMapping.touchLastSyncedAt(
        "payment",
        existing.entityId,
        this.provider.id,
        remoteUpdatedAt,
        lastSyncedAt
      );
      return;
    }
    // Carbon made it: the link keeps origin "carbon", so a later void in
    // Carbon still reaches the provider.
    if (this.pendingPosts.get(remoteId)?.relinked) {
      await txMapping.link("payment", localId, this.provider.id, remoteId, {
        metadata: { origin: "carbon" }
      });
      return;
    }
    await super.linkEntities(
      tx,
      localId,
      remoteId,
      remoteUpdatedAt,
      lastSyncedAt
    );
  }

  override async pullFromAccounting(remoteId: string): Promise<SyncResult> {
    const result = await super.pullFromAccounting(remoteId);
    return this.applyPostPayment(remoteId, result);
  }

  override async pullBatchFromAccounting(
    remoteIds: string[]
  ): Promise<BatchSyncResult> {
    const batch = await super.pullBatchFromAccounting(remoteIds);

    const results: SyncResult[] = [];
    for (const result of batch.results) {
      results.push(
        result.remoteId
          ? await this.applyPostPayment(result.remoteId, result)
          : result
      );
    }

    return {
      results,
      successCount: results.filter((r) => r.status === "success").length,
      errorCount: results.filter((r) => r.status === "error").length,
      skippedCount: results.filter((r) => r.status === "skipped").length,
      ...(batch.stoppedBy !== undefined ? { stoppedBy: batch.stoppedBy } : {})
    };
  }

  /**
   * After the base upsert commits, invoke `post-payment` for the drained
   * pending write. A post-payment failure surfaces as an `error` result (its
   * message carried through) rather than being swallowed.
   */
  private async applyPostPayment(
    remoteId: string,
    result: SyncResult
  ): Promise<SyncResult> {
    const pending = this.pendingPosts.get(remoteId);
    this.pendingPosts.delete(remoteId);

    if (
      result.status !== "success" ||
      !result.localId ||
      !pending ||
      pending.postAction === "none"
    ) {
      return result;
    }

    const posted = await this.runPostPayment(
      pending.paymentRowId,
      pending.postAction,
      pending.actorId
    );

    if (posted.error) {
      return {
        status: "error",
        action: "none",
        localId: result.localId,
        remoteId,
        error: posted.message
      };
    }

    return result;
  }

  private async runPostPayment(
    paymentId: string,
    type: "post" | "void",
    userId: string
  ): Promise<{ error: false } | { error: true; message: string }> {
    const posted = await posting(
      "post-payment",
      { db: this.database, companyId: this.companyId, userId },
      { type, paymentId }
    );

    if (posted.error) {
      const message =
        posted.error.message || `Failed to ${type} payment ${paymentId}`;
      return { error: true, message };
    }
    return { error: false };
  }

  // =================================================================
  // Documents-mode sync-back gate (Phase 0.4)
  // =================================================================

  /**
   * The company's raw `companyIntegration.metadata` for this provider, read
   * once per syncer instance. The provider only carries the RESOLVED sync
   * config, not the raw `settings.postingSync` fragment, so the gate reads the
   * metadata directly (same keying + caching as the journal-entry syncers).
   */
  protected getIntegrationMetadata(): Promise<unknown> {
    if (!this.integrationMetadataPromise) {
      this.integrationMetadataPromise = (async () => {
        const integration = await this.database
          .selectFrom("companyIntegration")
          .select("metadata")
          .where("id", "=", this.provider.id)
          .where("companyId", "=", this.companyId)
          .executeTakeFirst();
        return integration?.metadata;
      })();
    }
    return this.integrationMetadataPromise;
  }

  /**
   * Whether inbound payment sync-back is allowed for the given AR/AP family:
   * true ONLY when that family is in `documents` mode. Providers call this from
   * `shouldSync` to skip the pull for `journals`/`none` families. An
   * absent/invalid config resolves to defaults (documents), so an unconfigured
   * integration keeps sync-back enabled.
   */
  protected async isPaymentSyncbackEnabled(
    family: "ar" | "ap"
  ): Promise<boolean> {
    return isPaymentSyncbackEnabled(
      await this.getIntegrationMetadata(),
      family
    );
  }

  // =================================================================
  // Shared resolution helpers (moved from RilletPaymentSyncer)
  // =================================================================

  /** Next readable payment id via get_next_sequence, with a stable fallback. */
  protected async getNextPaymentReadableId(
    tx: KyselyTx,
    normalized: NormalizedPayment
  ): Promise<string> {
    const sequence = await sql<{ get_next_sequence: string }>`
      SELECT get_next_sequence('payment', ${this.companyId}) as get_next_sequence
    `.execute(tx);
    return (
      sequence.rows[0]?.get_next_sequence ??
      `PAY-${normalized.paymentRemoteId.slice(0, 8)}`
    );
  }

  /** accountDefault.bankCashAccount — payment.bankAccount is NOT NULL. */
  protected async getBankCashAccount(tx: KyselyTx): Promise<string> {
    const defaults = await tx
      .selectFrom("accountDefault")
      .select("bankCashAccount")
      .where("companyId", "=", this.companyId)
      .executeTakeFirst();

    if (!defaults?.bankCashAccount) {
      throw new Error(
        `No bank/cash account default (accountDefault.bankCashAccount) configured for company ${this.companyId} — required to record pulled payments`
      );
    }
    return defaults.bankCashAccount;
  }

  /**
   * Default user for system-generated records: company group owner, then first
   * active employee (QBO/Xero bill-syncer parity).
   */
  protected async getDefaultUser(tx: KyselyTx): Promise<string> {
    const group = await tx
      .selectFrom("company")
      .innerJoin("companyGroup", "companyGroup.id", "company.companyGroupId")
      .select("companyGroup.ownerId")
      .where("company.id", "=", this.companyId)
      .executeTakeFirst();

    if (group?.ownerId) {
      return group.ownerId;
    }

    const employee = await tx
      .selectFrom("employeeJob")
      .innerJoin("user", "user.id", "employeeJob.id")
      .select("employeeJob.id")
      .where("employeeJob.companyId", "=", this.companyId)
      .where("user.active", "=", true)
      .orderBy("user.createdAt", "asc")
      .limit(1)
      .executeTakeFirst();

    if (!employee?.id) {
      throw new Error(
        `Cannot record pulled payment: no default user found for company ${this.companyId}`
      );
    }
    return employee.id;
  }

  // =================================================================
  // Push workflow (Phase G — outbound payment write-back)
  // =================================================================

  /**
   * Whether this provider can write a Carbon-born payment back out as a
   * provider payment document. Off by default (QBO/Xero keep rejecting push);
   * RilletPaymentSyncer sets it true. When false, `pushToAccounting` returns
   * the pull-only error and `pushRemotePayment` is never reached.
   */
  protected supportsPaymentPush = false;

  /**
   * Whether this provider can echo a void of a Carbon-pushed payment back out.
   * Opt-in: Rillet deletes native invoice/bill payments; other providers keep
   * their existing unsupported-void behavior.
   */
  protected supportsPaymentVoidPush = false;

  /**
   * Whether `pushRemotePayment` sends a settlement's discount and write-off
   * (`PaymentPushContext.discount` / `writeOff`). Off: a payment carrying
   * either parks Skipped, since a cash-only push leaves the document open in
   * the provider for the adjusted amount.
   */
  protected supportsSettlementAdjustments = false;

  /**
   * Whether a payment over several documents is sent as one provider payment
   * instead of one per document.
   */
  protected async sendsPaymentsWhole(): Promise<boolean> {
    return false;
  }

  /**
   * Provider adapter: create ONE provider payment document for the settled
   * Carbon document (and `others`, when `sendsPaymentsWhole`) and return its remote id plus the composite entity id the
   * `payment` mapping is stored under (`<invoiceRemoteId>:<paymentRemoteId>` for
   * AR, `bill:<billRemoteId>:<paymentRemoteId>` for AP). Resolves the settled
   * document's remote id and the bank account's provider code itself, throwing a
   * `JournalEntrySyncError` (warning) when either mapping is missing. Only
   * reached when `supportsPaymentPush` is true.
   */
  protected pushRemotePayment(
    _context: PaymentPushContext,
    _others?: PaymentPushContext[]
  ): Promise<{
    remoteId: string;
    compositeEntityId: string;
    /** Kept on the payment mapping and handed back to `voidRemotePayment`. */
    metadata?: Record<string, unknown>;
  }> {
    throw new Error(PAYMENT_PULL_ONLY_MESSAGE);
  }

  override async pushToAccounting(entityId: string): Promise<SyncResult> {
    if (!this.supportsPaymentPush) {
      return {
        status: "error",
        action: "none",
        localId: entityId,
        error: PAYMENT_PULL_ONLY_MESSAGE
      };
    }

    if (!this.config.enabled) {
      return {
        status: "skipped",
        action: "none",
        localId: entityId,
        error: "Sync disabled in config"
      };
    }

    try {
      const payment = await this.loadLocalPaymentForPush(entityId);
      if (!payment) {
        return {
          status: "error",
          action: "none",
          localId: entityId,
          error: `Payment ${entityId} not found in Carbon`
        };
      }

      // The event trigger only enqueues on transitions to Posted/Voided, but
      // guard anyway — a Draft payment has no settled GL to represent.
      if (payment.status !== "Posted" && payment.status !== "Voided") {
        return skipped(
          entityId,
          `Payment is ${payment.status} — only Posted or Voided payments push`
        );
      }

      const family: "ar" | "ap" =
        payment.paymentType === "Receipt" ? "ar" : "ap";

      // Same gate as inbound pull: outbound push only runs while the family is
      // in documents mode (the provider owns the settled document, so a payment
      // document is what closes it). In journals/none mode Carbon's payment is
      // represented by the v3 journal path, not a document.
      if (!(await this.isPaymentSyncbackEnabled(family))) {
        return skipped(
          entityId,
          `payment push is disabled: the ${family} family is not in documents mode`
        );
      }

      if (payment.status === "Voided") {
        return await this.pushVoid(entityId);
      }

      // Origin routing via the payment mapping. A pulled payment links its
      // mapping in the pull upsert BEFORE post-payment flips it to Posted, so
      // its Posted event finds a mapping here and skips — the loop guard.
      const mapping = await this.mappingService.getByEntity(
        "payment",
        entityId,
        this.provider.id
      );

      if (mapping?.externalId) {
        // Provider-known (pulled) or already pushed — idempotent skip.
        return {
          status: "skipped",
          action: "none",
          localId: entityId,
          remoteId: mapping.externalId,
          error: `Payment ${entityId} already linked to ${this.provider.id} — skipping (idempotent)`
        };
      }

      const plan = planPaymentPush(entityId, payment, family, {
        adjustments: this.supportsSettlementAdjustments
      });
      if ("skip" in plan) return skipped(entityId, plan.skip);

      const toSend: { key: string; contexts: PaymentPushContext[] }[] = [];
      for (const {
        key,
        target,
        amount,
        discount,
        writeOff
      } of plan.settlements) {
        if (!target) {
          return skipped(
            entityId,
            `Payment ${entityId} settlement has no ${
              family === "ar"
                ? "sales invoice"
                : "purchase invoice or reimbursement"
            } target`
          );
        }
        toSend.push({
          key,
          contexts: [
            {
              carbonPaymentId: entityId,
              family,
              targetEntityType: target.entityType,
              targetDocumentId: target.id,
              bankAccountId: payment.bankAccount,
              amount,
              discount,
              writeOff,
              currencyCode: payment.currencyCode,
              paidDate: payment.paidDate,
              reference: payment.reference
            }
          ]
        });
      }
      if (
        toSend.length > 1 &&
        plan.settlements.every(
          (settlement) => settlement.target?.entityType !== "reimbursement"
        ) &&
        (await this.sendsPaymentsWhole()) &&
        // One that began as a payment per document is finished that way.
        !(await this.hasSettlementLinks(toSend.map((item) => item.key)))
      ) {
        const contexts = toSend.flatMap((item) => item.contexts);
        toSend.splice(0, toSend.length, { key: entityId, contexts });
      }

      let firstRemoteId: string | null = null;
      const linked = await this.mappingService.getByEntities(
        "payment",
        toSend.map((item) => item.key),
        this.provider.id
      );
      for (const { key, contexts } of toSend) {
        const covered = linked.get(key);
        if (covered?.externalId) {
          firstRemoteId ??= covered.externalId;
          continue;
        }

        const { remoteId, compositeEntityId, metadata } =
          await this.pushRemotePayment(contexts[0]!, contexts.slice(1));
        firstRemoteId ??= remoteId;

        // Stamp origin:"carbon" so a subsequent void of THIS payment echoes
        // out (pulled payments have no origin and never echo their void
        // back), and so a later pull of the same provider payment
        // recognizes the composite and no-ops. Linked per settlement so
        // partial fan-out progress survives a failure. Trigger-suppressed
        // to break the sync loop.
        await withTriggersDisabled(this.database, async (tx) => {
          await createMappingService(tx, this.companyId).link(
            "payment",
            key,
            this.provider.id,
            compositeEntityId,
            { metadata: { ...metadata, origin: "carbon" } }
          );
        });
      }

      return {
        status: "success",
        action: "created",
        localId: entityId,
        remoteId: firstRemoteId ?? undefined
      };
    } catch (err) {
      if (stopsBatch(err)) throw err;
      return {
        status: "error",
        action: "none",
        localId: entityId,
        error: toSyncResultError(err)
      };
    }
  }

  /**
   * Whether part of the payment was already sent, one document at a time:
   * any of its settlement keys is linked. Exact keys, so the mapping's unique
   * index serves the read.
   */
  private async hasSettlementLinks(keys: string[]): Promise<boolean> {
    const link = await this.database
      .selectFrom("externalIntegrationMapping")
      .select("id")
      .where("companyId", "=", this.companyId)
      .where("integration", "=", this.provider.id)
      .where("entityType", "=", "payment")
      .where("entityId", "in", keys)
      .limit(1)
      .executeTakeFirst();
    return link !== undefined;
  }

  /** Provider-native delete; only adapters opting into void push implement it. */
  protected async voidRemotePayment(
    _compositeId: string,
    _metadata: Record<string, unknown> | null
  ): Promise<void> {
    throw new Error(
      `Payment void push is not supported by ${this.provider.id}`
    );
  }

  /**
   * Mapping keys are the durable authority for both single and fan-out pushes.
   * Keep them after deletion, marking completion only after every native delete
   * succeeds. A partial remote failure retries safely through idempotent deletes.
   */
  private async pushVoid(entityId: string): Promise<SyncResult> {
    if (!this.supportsPaymentVoidPush) {
      return skipped(
        entityId,
        `Voiding a pushed payment in ${this.provider.id} is not supported`
      );
    }
    const mappings = await this.database
      .selectFrom("externalIntegrationMapping")
      .select(["entityId", "externalId", "metadata"])
      .where("companyId", "=", this.companyId)
      .where("integration", "=", this.provider.id)
      .where("entityType", "=", "payment")
      .where(
        sql<string>`split_part("entityId", ${SETTLEMENT_KEY_SEPARATOR}, 1)`,
        "=",
        entityId
      )
      .execute();
    const owned = mappings.filter(
      (mapping): mapping is typeof mapping & { externalId: string } =>
        typeof mapping.externalId === "string" &&
        mapping.externalId.length > 0 &&
        (mapping.metadata as Record<string, unknown> | null)?.origin ===
          "carbon"
    );
    if (owned.length === 0) {
      return skipped(
        entityId,
        `Voided payment ${entityId} has no Carbon-originated provider payment to reverse`
      );
    }
    const pending = owned.filter(
      (mapping) =>
        (mapping.metadata as Record<string, unknown> | null)?.voided !== true
    );
    for (const mapping of pending) {
      await this.voidRemotePayment(
        mapping.externalId,
        mapping.metadata as Record<string, unknown> | null
      );
    }
    if (pending.length > 0)
      await withTriggersDisabled(this.database, async (tx) => {
        await createMappingService(tx, this.companyId).linkBatch(
          pending.map((mapping) => ({
            entityType: "payment",
            entityId: mapping.entityId,
            integration: this.provider.id,
            externalId: mapping.externalId,
            options: {
              metadata: {
                ...(mapping.metadata as Record<string, unknown> | null),
                voided: true
              }
            }
          }))
        );
      });
    return {
      status: "success",
      action: "deleted",
      localId: entityId,
      remoteId: owned[0]!.externalId
    };
  }

  override async pushBatchToAccounting(
    entityIds: string[]
  ): Promise<BatchSyncResult> {
    return this.pushEach(entityIds);
  }

  /**
   * Load the Carbon payment + its settlements for an outbound push. Numeric
   * columns arrive as strings from Kysely and are coerced. `paidDate` is the
   * posting date when set (the payment is posted), else the payment date.
   */
  private async loadLocalPaymentForPush(
    paymentId: string
  ): Promise<LocalPaymentForPush | null> {
    const payment = await this.database
      .selectFrom("payment")
      .select([
        "id",
        "status",
        "paymentType",
        "customerId",
        "supplierId",
        "bankAccount",
        "currencyCode",
        "exchangeRate",
        "paymentDate",
        "postingDate",
        "reference",
        "totalAmount"
      ])
      .where("id", "=", paymentId)
      .where("companyId", "=", this.companyId)
      .executeTakeFirst();

    if (!payment) return null;

    const settlements = await this.database
      .selectFrom("invoiceSettlement")
      .select([
        "targetSalesInvoiceId",
        "targetPurchaseInvoiceId",
        "targetReimbursementId",
        "appliedAmount",
        "sourceAmount",
        "sourcePaymentId",
        "targetExchangeRate",
        "fxGainLossAmount",
        "discountAmount",
        "writeOffAmount"
      ])
      .where("paymentId", "=", paymentId)
      .where("companyId", "=", this.companyId)
      .execute();

    const currencyDecimalPlaces = await this.getCurrencyDecimalPlaces(
      payment.currencyCode
    );

    return {
      status: payment.status,
      paymentType: payment.paymentType,
      bankAccount: payment.bankAccount,
      currencyCode: payment.currencyCode,
      currencyDecimalPlaces,
      exchangeRate: Number(payment.exchangeRate),
      totalAmount: Number(payment.totalAmount),
      // Kysely's pg driver hands DATE columns back as Date objects (local
      // midnight) — toPostingDateString recovers the stored calendar date
      // for both Date and string values; a bare .slice crashed the push.
      paidDate: toPostingDateString(payment.postingDate ?? payment.paymentDate),
      reference: payment.reference,
      settlements: settlements.map((s) => ({
        targetSalesInvoiceId: s.targetSalesInvoiceId,
        targetPurchaseInvoiceId: s.targetPurchaseInvoiceId,
        targetReimbursementId: s.targetReimbursementId,
        appliedAmount: Number(s.appliedAmount ?? 0),
        sourceAmount: Number(s.sourceAmount),
        sourcePaymentId: s.sourcePaymentId,
        targetExchangeRate: Number(s.targetExchangeRate),
        fxGainLossAmount: Number(s.fxGainLossAmount),
        discountAmount: Number(s.discountAmount ?? 0),
        writeOffAmount: Number(s.writeOffAmount ?? 0)
      }))
    };
  }

  /** `currency.decimalPlaces` in the company's group; null when it has none. */
  private getCurrencyDecimalPlaces(
    currencyCode: string
  ): Promise<number | null> {
    let pending = this.currencyDecimalPlaces.get(currencyCode);
    if (!pending) {
      // `currency` is scoped by companyGroupId, not companyId.
      pending = this.database
        .selectFrom("currency")
        .select("decimalPlaces")
        .where("code", "=", currencyCode)
        .where("companyGroupId", "=", (eb) =>
          eb
            .selectFrom("company")
            .select("company.companyGroupId")
            .where("company.id", "=", this.companyId)
        )
        .executeTakeFirst()
        .then((currency) => currency?.decimalPlaces ?? null)
        .catch((error) => {
          this.currencyDecimalPlaces.delete(currencyCode);
          throw error;
        });
      this.currencyDecimalPlaces.set(currencyCode, pending);
    }
    return pending;
  }

  // fetchLocal / mapToRemote / upsertRemote are unused by the bespoke push
  // above (which reads the Carbon payment directly), but the abstract base
  // still declares them — keep them as hard rejections.
  async fetchLocal(_id: string): Promise<TRemote | null> {
    throw new Error(PAYMENT_PULL_ONLY_MESSAGE);
  }

  protected async fetchLocalBatch(
    _ids: string[]
  ): Promise<Map<string, TRemote>> {
    throw new Error(PAYMENT_PULL_ONLY_MESSAGE);
  }

  protected async mapToRemote(_local: TRemote): Promise<TRemote> {
    throw new Error(PAYMENT_PULL_ONLY_MESSAGE);
  }

  protected async upsertRemote(
    _data: TRemote,
    _localId: string
  ): Promise<string> {
    throw new Error(PAYMENT_PULL_ONLY_MESSAGE);
  }

  protected async upsertRemoteBatch(
    _data: Array<{ localId: string; payload: TRemote }>
  ): Promise<Map<string, string>> {
    throw new Error(PAYMENT_PULL_ONLY_MESSAGE);
  }
}

/**
 * Which Carbon document a settlement targets — and therefore the mapping
 * `entityType` the provider resolves its remote id through. `family` alone
 * cannot answer this any more: an employee REIMBURSEMENT is an AP payout
 * whose remote id lives under the `reimbursement` mapping, not `bill`.
 */
export type PaymentTargetEntityType = "invoice" | "bill" | "reimbursement";

/**
 * How each settled document is named in a user-facing sync message. Canonical
 * here because all three providers word the UNSYNCED_DOCUMENT warning the same
 * way and `accounting/index.ts` star-exports core and providers into one
 * namespace — three independently-declared copies would collide at typecheck.
 */
export const PAYMENT_TARGET_LABELS: Record<PaymentTargetEntityType, string> = {
  invoice: "invoice",
  bill: "bill",
  reimbursement: "reimbursement"
};

/** Context handed to a provider's `pushRemotePayment` adapter (Phase G). */
export interface PaymentPushContext {
  carbonPaymentId: string;
  family: "ar" | "ap";
  /**
   * The mapping entityType of `targetDocumentId`. Always "invoice" for AR;
   * "bill" or "reimbursement" for AP.
   */
  targetEntityType: PaymentTargetEntityType;
  /** Carbon salesInvoice (AR), purchaseInvoice or reimbursement id being settled. */
  targetDocumentId: string;
  /** Carbon account id (payment.bankAccount) the payment clears through. */
  bankAccountId: string;
  /** The cash applied to the document. */
  amount: number;
  /** Settlement discount, in the document's currency; 0 unless the provider opts in. */
  discount: number;
  /** Amount written off, in the document's currency; 0 unless the provider opts in. */
  writeOff: number;
  currencyCode: string;
  /** YYYY-MM-DD. */
  paidDate: string;
  reference: string | null;
}

export type LocalPaymentForPush = {
  status: "Draft" | "Posted" | "Voided";
  paymentType: "Receipt" | "Disbursement";
  bankAccount: string;
  currencyCode: string;
  /** `currency.decimalPlaces` in the company's group; null when it has none. */
  currencyDecimalPlaces: number | null;
  exchangeRate: number;
  totalAmount: number;
  paidDate: string;
  reference: string | null;
  settlements: Array<{
    targetSalesInvoiceId: string | null;
    targetPurchaseInvoiceId: string | null;
    targetReimbursementId: string | null;
    appliedAmount: number;
    sourceAmount: number;
    sourcePaymentId: string | null;
    targetExchangeRate: number;
    fxGainLossAmount: number;
    discountAmount: number;
    writeOffAmount: number;
  }>;
};

/** The settlements to push, or why the payment is parked as Skipped. */
export type PaymentPushPlan =
  | { skip: string }
  | {
      settlements: {
        /** The mapping key of the provider payment this settlement creates. */
        key: string;
        target: { id: string; entityType: PaymentTargetEntityType } | null;
        amount: number;
        discount: number;
        writeOff: number;
      }[];
    };

/**
 * Plan the push of a Carbon-born payment: ONE provider payment per settled
 * document (a multi-document payment fans out to N provider payments), each
 * for its settlement's cash (`sourceAmount`). A same-currency bill or invoice
 * settlement whose applied amount differs from its cash by a rounding residual
 * of half a minor unit or less pushes. FX, discounted, written-off and
 * credit-funded payments stay parked as Skipped, as does a residual on a
 * reimbursement.
 *
 * One mapping row per settlement makes the fan-out RESUMABLE: each
 * pushed provider payment is linked immediately, so a failure on
 * settlement k (e.g. its document not yet synced) leaves 1..k-1
 * durable, and the retry pushes only what is still uncovered.
 * Mapping entity keys: the bare payment id for single-settlement
 * (back-compat with every existing v1 mapping) and
 * `<paymentId>:<targetDocumentId>` per settlement otherwise.
 */
export function planPaymentPush(
  paymentId: string,
  payment: LocalPaymentForPush,
  family: "ar" | "ap",
  options: { adjustments?: boolean } = {}
): PaymentPushPlan {
  const settlements = [...payment.settlements].sort((a, b) => {
    const aTarget = resolveSettlementTarget(a, family)?.id ?? "";
    const bTarget = resolveSettlementTarget(b, family)?.id ?? "";
    return aTarget.localeCompare(bTarget);
  });
  if (settlements.length === 0) {
    return {
      skip: `Payment ${paymentId} has no settlements — nothing to push`
    };
  }
  const adjusted = settlements.some(
    (settlement) =>
      settlement.discountAmount !== 0 || settlement.writeOffAmount !== 0
  );
  if (adjusted && !options.adjustments) {
    return {
      skip: `Payment ${paymentId} carries a discount or write-off — outbound push of adjusted payments is not supported in v1`
    };
  }
  if (
    settlements.some(
      (settlement) =>
        !(settlement.discountAmount >= 0) || !(settlement.writeOffAmount >= 0)
    )
  ) {
    return {
      skip: `Payment ${paymentId} has a negative or unreadable discount or write-off`
    };
  }
  if (settlements.some((s) => s.sourcePaymentId !== null)) {
    return {
      skip: `Payment ${paymentId} uses prior credit funding — outbound credit-funded payments are not supported`
    };
  }
  // At rate 1 the only gap between applied and cash is rounding: a full
  // payment pays the base balance rounded to the currency, so the gap is half
  // a minor unit at most. The payment's own rate is parked by the
  // foreign-currency gate below. A reimbursement's provider copy is not
  // rounded to its total, so its gap stays parked. `round` drops the float
  // noise: 0.005 is half of 1 minor unit. Decimals that are not a nonnegative
  // integer (`assertCurrencyDecimals`) count as missing.
  const decimals = payment.currencyDecimalPlaces;
  const currencyDecimals =
    decimals !== null && Number.isSafeInteger(decimals) && decimals >= 0
      ? decimals
      : null;
  const minorUnits = (amount: number, scale: number) =>
    round(Math.abs(amount) * 10 ** scale);
  const isRoundingResidual = (s: LocalPaymentForPush["settlements"][number]) =>
    s.targetReimbursementId === null &&
    currencyDecimals !== null &&
    minorUnits(s.appliedAmount - s.sourceAmount, currencyDecimals) <= 0.5 &&
    minorUnits(s.fxGainLossAmount, currencyDecimals) <= 0.5;
  if (
    settlements.some(
      (s) =>
        !Number.isFinite(s.sourceAmount) ||
        s.sourceAmount <= 0 ||
        s.targetExchangeRate !== 1 ||
        ((s.fxGainLossAmount !== 0 || s.sourceAmount !== s.appliedAmount) &&
          !isRoundingResidual(s))
    )
  ) {
    return {
      skip: `Payment ${paymentId} has unsupported FX or non-cash principal — outbound FX payment push is not supported`
    };
  }
  if (
    !Number.isFinite(payment.totalAmount) ||
    round(settlements.reduce((sum, s) => sum + s.sourceAmount, 0)) >
      payment.totalAmount
  ) {
    return {
      skip: `Payment ${paymentId} settlement principal exceeds its cash total`
    };
  }
  if (payment.exchangeRate !== 1) {
    return {
      skip: `Payment ${paymentId} is foreign-currency (rate ${payment.exchangeRate}) — outbound FX payment push is not supported in v1`
    };
  }

  return {
    settlements: settlements.map((settlement) => {
      const target = resolveSettlementTarget(settlement, family);
      return {
        key:
          settlements.length === 1
            ? paymentId
            : `${paymentId}${SETTLEMENT_KEY_SEPARATOR}${target?.id}`,
        target,
        amount: settlement.sourceAmount,
        discount: settlement.discountAmount,
        writeOff: settlement.writeOffAmount
      };
    })
  };
}

/**
 * Which document a settlement row settles, and the mapping entityType its
 * remote id lives under. `invoiceSettlement`'s CHECK makes exactly one target
 * column non-null, so the order below is a readability choice, not a
 * precedence rule — but a reimbursement IS an AP payout, so it is tested on
 * the AP side alongside the purchase invoice rather than getting a family of
 * its own.
 */
function resolveSettlementTarget(
  settlement: LocalPaymentForPush["settlements"][number],
  family: "ar" | "ap"
): { id: string; entityType: PaymentTargetEntityType } | null {
  if (family === "ar") {
    return settlement.targetSalesInvoiceId
      ? { id: settlement.targetSalesInvoiceId, entityType: "invoice" }
      : null;
  }
  if (settlement.targetReimbursementId) {
    return {
      id: settlement.targetReimbursementId,
      entityType: "reimbursement"
    };
  }
  return settlement.targetPurchaseInvoiceId
    ? { id: settlement.targetPurchaseInvoiceId, entityType: "bill" }
    : null;
}

function skipped(entityId: string, reason: string): SyncResult {
  return {
    status: "skipped",
    action: "none",
    localId: entityId,
    error: reason
  };
}
