// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { fromDate, parseAbsolute } from "@internationalized/date";
import {
  createMappingService,
  type ExternalIntegrationMapping
} from "./external-mapping";
import {
  BaseEntitySyncer,
  type BatchSyncResult,
  getPushedVersion,
  type SyncResult,
  toSyncResultError,
  stopsBatch
} from "./types";
import { withTriggersDisabled } from "./utils";

/** Mapping reads use node-postgres Date values; fixtures/API inputs use ISO strings. */
function syncInstant(value: string | Date) {
  return value instanceof Date
    ? fromDate(value, "UTC")
    : parseAbsolute(value, "UTC");
}

/** Posted card documents: persist each create before advancing the batch,
 * and apply native voids before the existing-mapping shortcut. Providers own the
 * remote retry identity and must prove deletion before this base tombstones it. */
export abstract class ChargeSyncerBase<
  TLocal extends { status: string; updatedAt: string | null },
  TRemote,
  TOmit extends keyof TRemote
> extends BaseEntitySyncer<TLocal, TRemote, TOmit> {
  /** QBO retains its timestamp-gated sparse updates; Xero is create-only. */
  protected readonly updateMappedCharges: boolean = false;
  /**
   * How this document is named in the base's own skip/failure messages. The
   * lifecycle here is not charge-specific — reimbursements use it too — and a
   * reimbursement operation whose reason reads "Card charge already pushed"
   * sends its reader to the wrong table.
   */
  protected get documentLabel(): string {
    return "Card charge";
  }
  protected abstract deleteRemote(remoteId: string): Promise<void>;
  protected abstract override upsertRemote(
    data: Omit<TRemote, TOmit>,
    localId: string,
    existingRemoteId?: string | null
  ): Promise<string>;

  override async pushToAccounting(entityId: string): Promise<SyncResult> {
    if (!this.config.enabled)
      return {
        status: "skipped",
        action: "none",
        localId: entityId,
        error: "Sync disabled in config"
      };
    try {
      const [localEntity, mapping] = await Promise.all([
        this.fetchLocal(entityId),
        this.mappingService.getByEntity(
          this.entityType,
          entityId,
          this.provider.id
        )
      ]);
      return await this.pushLoadedToAccounting(entityId, localEntity, mapping);
    } catch (error) {
      return this.failedPush(entityId, error);
    }
  }

  /** One lifecycle for single and batch callers; never re-fetch a loaded row. */
  private async pushLoadedToAccounting(
    entityId: string,
    localEntity: TLocal | null | undefined,
    mapping: ExternalIntegrationMapping | null | undefined
  ): Promise<SyncResult> {
    try {
      if (!localEntity)
        throw new Error(`Entity ${entityId} not found in Carbon`);
      if (mapping?.externalId && localEntity.status === "Voided") {
        if (mapping.metadata?.voided !== true) {
          await this.deleteRemote(mapping.externalId);
          await withTriggersDisabled(this.database, async (tx) => {
            await createMappingService(tx, this.companyId).link(
              this.entityType,
              entityId,
              this.provider.id,
              mapping.externalId,
              { metadata: { ...mapping.metadata, voided: true } }
            );
          });
        }
        return {
          status: "success",
          action: "deleted",
          localId: entityId,
          remoteId: mapping.externalId
        };
      }
      if (mapping?.externalId && !this.updateMappedCharges) {
        return {
          status: "skipped",
          action: "none",
          localId: entityId,
          remoteId: mapping.externalId,
          error: `${this.documentLabel} already pushed (idempotent)`
        };
      }
      if (localEntity.status === "Voided")
        throw new Error(
          `Cannot confirm ${this.documentLabel.toLowerCase()} void without a durable remote identity; verify the provider transaction before resolving this operation`
        );
      const eligible = await this.shouldSync?.({
        direction: "push",
        localEntity,
        isFirstSync: !mapping,
        entityId
      });
      if (eligible !== true)
        return {
          status: "skipped",
          action: "none",
          localId: entityId,
          error:
            typeof eligible === "string"
              ? eligible
              : "Entity not eligible for sync"
        };
      if (
        mapping?.lastSyncedAt &&
        this.updateMappedCharges &&
        (!localEntity.updatedAt ||
          syncInstant(localEntity.updatedAt).compare(
            syncInstant(mapping.lastSyncedAt)
          ) <= 0)
      ) {
        return {
          status: "skipped",
          action: "none",
          localId: entityId,
          remoteId: mapping.externalId,
          error: "Already synced - local unchanged"
        };
      }
      const payload = await this.mapToRemote(localEntity);
      const remoteId = await this.upsertRemote(
        payload,
        entityId,
        mapping?.externalId ?? null
      );
      await withTriggersDisabled(this.database, (tx) =>
        this.linkEntities(
          tx,
          entityId,
          remoteId,
          undefined,
          getPushedVersion(localEntity)
        )
      );
      return {
        status: "success",
        action: mapping?.externalId ? "updated" : "created",
        localId: entityId,
        remoteId
      };
    } catch (error) {
      return this.failedPush(entityId, error);
    }
  }

  private failedPush(entityId: string, error: unknown): SyncResult {
    if (stopsBatch(error)) throw error;
    return {
      status: "error",
      action: "none",
      localId: entityId,
      error: toSyncResultError(error)
    };
  }

  override async pushBatchToAccounting(
    entityIds: string[]
  ): Promise<BatchSyncResult> {
    const results: SyncResult[] = [];
    let stoppedBy: unknown;
    // Tally per UNIQUE entity: a caller passing duplicate ids must not
    // double-count success/skipped/error. The no-duplicate case is unchanged.
    const ids = [...new Set(entityIds)];
    if (!this.config.enabled) {
      results.push(
        ...ids.map((localId): SyncResult => ({
          status: "skipped",
          action: "none",
          localId,
          error: "Sync disabled in config"
        }))
      );
    } else if (ids.length > 0) {
      try {
        const [localEntities, mappings] = await Promise.all([
          this.fetchLocalBatch(ids),
          this.mappingService.getByEntities(
            this.entityType,
            ids,
            this.provider.id
          )
        ]);
        const completed = new Map<string, SyncResult>();
        for (const id of ids) {
          const result =
            completed.get(id) ??
            (await this.pushLoadedToAccounting(
              id,
              localEntities.get(id),
              mappings.get(id)
            ));
          completed.set(id, result);
          results.push(result);
        }
      } catch (error) {
        if (stopsBatch(error)) stoppedBy = error;
        else results.push(...ids.map((id) => this.failedPush(id, error)));
      }
    }
    return {
      results,
      successCount: results.filter((r) => r.status === "success").length,
      errorCount: results.filter((r) => r.status === "error").length,
      skippedCount: results.filter((r) => r.status === "skipped").length,
      ...(stoppedBy !== undefined ? { stoppedBy } : {})
    };
  }
}
