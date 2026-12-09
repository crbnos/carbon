// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { round } from "@carbon/database/precision";
import { getAccountMappings } from "../../../core/account-mapping";
import { createMappingService } from "../../../core/external-mapping";
import {
  JournalEntrySyncError,
  type PostingSyncSettings,
  resolvePostingSyncSettings
} from "../../../core/posting";
import type { ProviderTaxCodeFacts } from "../../../core/provider-tax";
import {
  buildTaxCodeMappingLookup,
  getTaxCodeMappings,
  type TaxCodeMapping,
  type TaxRateOption
} from "../../../core/tax-mapping";
import {
  type Accounting,
  BaseEntitySyncer,
  type BatchSyncResult,
  getPushedVersion,
  type RemoteUpsertOutcome,
  type SyncResult
} from "../../../core/types";
import { withTriggersDisabled } from "../../../core/utils";
import type { Sage } from "../models";
import type { SageAccountingProvider } from "../provider";

/**
 * Shared plumbing for Sage Accounting entity syncers:
 *
 * - `SageEntitySyncer` — master-data base (`customer`, `vendor`, `item`):
 *   preserves `JournalEntrySyncError` warnings and implements sequential
 *   `upsertRemoteBatch` via `upsertRemoteEach`.
 * - `SageTransactionSyncer` — immutable posting-document base (`invoice`,
 *   `bill`, `journalEntry`): skips already-mapped pushes idempotently and
 *   supports native voiding when `isVoided` + `deleteRemote` are overridden.
 * - Shared DB/mapping helpers: account UUID lookups (`externalId`), currency
 *   precision, tax-code context loading, and contact address/name mapping.
 */

/**
 * Carbon `account.id` -> Sage `ledger_account_id` (UUID stored in `externalId`).
 */
export async function loadSageAccountIdsById(
  database: Kysely<KyselyDatabase>,
  args: { companyId: string; integration: string }
): Promise<Map<string, string>> {
  const mappings = await getAccountMappings(database, args);
  if (mappings.error) {
    throw new Error(`Failed to load account mappings: ${mappings.error}`);
  }
  const idsByAccountId = new Map<string, string>();
  for (const mapping of mappings.data ?? []) {
    if (mapping.externalId) {
      idsByAccountId.set(mapping.accountId, mapping.externalId);
    }
  }
  return idsByAccountId;
}

/** `company.baseCurrencyCode` fallback for entities without an explicit currency. */
export async function loadSageCompanyBaseCurrency(
  database: Kysely<KyselyDatabase>,
  companyId: string
): Promise<string> {
  const company = await database
    .selectFrom("company")
    .select("baseCurrencyCode")
    .where("id", "=", companyId)
    .executeTakeFirst();
  return company?.baseCurrencyCode ?? "USD";
}

/** Authoritative `currency.decimalPlaces` for a company's currency code. */
export async function loadSageCurrencyDecimalPlaces(
  database: Kysely<KyselyDatabase>,
  args: { companyId: string; currencyCode: string }
): Promise<number> {
  const company = await database
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", args.companyId)
    .executeTakeFirst();
  if (!company?.companyGroupId) {
    throw new Error(
      "Company group is required to resolve currency decimal places"
    );
  }
  const currency = await database
    .selectFrom("currency")
    .select("decimalPlaces")
    .where("code", "=", args.currencyCode)
    .where("companyGroupId", "=", company.companyGroupId)
    .executeTakeFirst();
  if (!currency || currency.decimalPlaces == null) {
    throw new Error(
      `Currency precision for ${args.currencyCode} is required to serialize Sage amounts`
    );
  }
  return currency.decimalPlaces;
}

/** Round an amount to the document currency's decimal places. */
export function toSageAmount(amount: number, decimalPlaces: number): number {
  return round(amount, decimalPlaces);
}

/** Split a single Sage contact person name into Carbon's first/last pair. */
export function splitSageContactName(name: string): {
  firstName: string;
  lastName: string;
} {
  const trimmed = name.trim().replace(/\s+/g, " ");
  const lastSpace = trimmed.lastIndexOf(" ");
  if (lastSpace === -1) return { firstName: trimmed, lastName: "" };
  return {
    firstName: trimmed.slice(0, lastSpace),
    lastName: trimmed.slice(lastSpace + 1)
  };
}

/** Map the first Carbon contact address to Sage's `main_address` payload. */
export function mapContactAddressToSageAddress(
  local: Accounting.Contact
): Sage.ContactPayload["main_address"] | undefined {
  const address = local.addresses[0];
  if (!address) return undefined;
  const payload: NonNullable<Sage.ContactPayload["main_address"]> = {
    ...(address.line1 ? { address_line_1: address.line1 } : {}),
    ...(address.line2 ? { address_line_2: address.line2 } : {}),
    ...(address.city ? { city: address.city } : {}),
    ...(address.region ? { region: address.region } : {}),
    ...(address.postalCode ? { postal_code: address.postalCode } : {}),
    ...(address.country ? { country_id: address.country } : {})
  };
  return Object.keys(payload).length > 0 ? payload : undefined;
}

export interface SageTaxContext {
  mappings: ReadonlyMap<string, TaxCodeMapping>;
  options: ReadonlyArray<TaxRateOption>;
  facts: ProviderTaxCodeFacts;
}

/**
 * Load tax-code mappings, company tax-code facts (names + Reverse Charge ids),
 * and live Sage tax rate options once per syncer drain.
 */
export async function loadSageTaxContext(
  database: Kysely<KyselyDatabase>,
  provider: SageAccountingProvider,
  args: { companyId: string; integration: string }
): Promise<SageTaxContext> {
  const [mappingsResult, taxCodes, rateResult] = await Promise.all([
    getTaxCodeMappings(database, args),
    database
      .selectFrom("taxCode")
      .select(["id", "name", "calculationType"])
      .where("companyId", "=", args.companyId)
      .execute(),
    provider.listTaxRateOptions()
  ]);

  if (mappingsResult.error) {
    throw new Error(
      `Failed to load tax code mappings: ${mappingsResult.error}`
    );
  }

  const reverseChargeCodeIds = new Set<string>();
  const taxCodeNames = new Map<string, string>();
  for (const code of taxCodes) {
    taxCodeNames.set(code.id, code.name);
    if (code.calculationType === "Reverse Charge") {
      reverseChargeCodeIds.add(code.id);
    }
  }

  return {
    mappings: buildTaxCodeMappingLookup(mappingsResult.data ?? []),
    options: rateResult.options,
    facts: {
      reverseChargeCodeIds,
      noTaxCodeFallback: new Set(),
      taxCodeNames
    }
  };
}

/**
 * Base class for Sage master-data syncers (`customer`, `vendor`, `item`).
 * Sequential writes per business align with Sage's concurrency guidance.
 */
export abstract class SageEntitySyncer<
  TLocal,
  TRemote,
  TOmit extends string | symbol | number = never
> extends BaseEntitySyncer<TLocal, TRemote, TOmit> {
  protected get sageProvider(): SageAccountingProvider {
    return this.provider as SageAccountingProvider;
  }

  protected override async upsertRemoteBatch(
    data: Array<{ localId: string; payload: Omit<TRemote, TOmit> }>
  ): Promise<Map<string, RemoteUpsertOutcome>> {
    return this.upsertRemoteEach(data);
  }

  protected override async fetchRemoteBatch(
    ids: string[]
  ): Promise<Map<string, TRemote>> {
    const map = new Map<string, TRemote>();
    for (const id of ids) {
      const entity = await this.fetchRemote(id);
      if (entity) map.set(id, entity);
    }
    return map;
  }

  override async pushToAccounting(entityId: string): Promise<SyncResult> {
    try {
      return await super.pushToAccounting(entityId);
    } catch (err) {
      if (err instanceof JournalEntrySyncError) {
        return {
          status: "error",
          action: "none",
          localId: entityId,
          error: err.failure
        };
      }
      return {
        status: "error",
        action: "none",
        localId: entityId,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }
}

/**
 * Base class for immutable Sage transaction syncers (`invoice`, `bill`).
 * Skips re-creation when already mapped, and supports native voiding when
 * overridden.
 */
export abstract class SageTransactionSyncer<
  TLocal,
  TRemote,
  TOmit extends string | symbol | number = never
> extends SageEntitySyncer<TLocal, TRemote, TOmit> {
  protected abstract readonly entityLabel: string;

  private postingSyncSettingsPromise?: Promise<PostingSyncSettings>;
  private accountIdsPromise?: Promise<Map<string, string>>;
  private taxContextPromise?: Promise<SageTaxContext>;

  protected isVoided(_local: TLocal): boolean {
    return false;
  }

  protected async deleteRemote(_remoteId: string): Promise<void> {
    throw new Error(`Voiding ${this.entityLabel} is not implemented for Sage`);
  }

  protected getPostingSyncSettings(): Promise<PostingSyncSettings> {
    if (!this.postingSyncSettingsPromise) {
      this.postingSyncSettingsPromise = (async () => {
        const integration = await this.database
          .selectFrom("companyIntegration")
          .select("metadata")
          .where("id", "=", this.provider.id)
          .where("companyId", "=", this.companyId)
          .executeTakeFirst();
        return resolvePostingSyncSettings(integration?.metadata);
      })();
    }
    return this.postingSyncSettingsPromise;
  }

  protected getAccountIdsById(): Promise<Map<string, string>> {
    if (!this.accountIdsPromise) {
      this.accountIdsPromise = loadSageAccountIdsById(this.database, {
        companyId: this.companyId,
        integration: this.provider.id
      });
    }
    return this.accountIdsPromise;
  }

  protected getTaxContext(): Promise<SageTaxContext> {
    if (!this.taxContextPromise) {
      this.taxContextPromise = loadSageTaxContext(
        this.database,
        this.sageProvider,
        { companyId: this.companyId, integration: this.provider.id }
      );
    }
    return this.taxContextPromise;
  }

  override async pushToAccounting(entityId: string): Promise<SyncResult> {
    if (!this.config.enabled) {
      return {
        status: "skipped",
        action: "none",
        localId: entityId,
        error: "Sync disabled in config"
      };
    }

    try {
      const existingMapping = await this.mappingService.getByEntity(
        this.entityType,
        entityId,
        this.provider.id
      );

      const localEntity = await this.fetchLocal(entityId);
      if (!localEntity) {
        return {
          status: "error",
          action: "none",
          localId: entityId,
          error: `Entity ${entityId} not found in Carbon`
        };
      }

      if (existingMapping?.externalId && this.isVoided(localEntity)) {
        if (existingMapping.metadata?.voided !== true) {
          await this.deleteRemote(existingMapping.externalId);
          await withTriggersDisabled(this.database, async (tx) => {
            await createMappingService(tx, this.companyId).link(
              this.entityType,
              entityId,
              this.provider.id,
              existingMapping.externalId,
              { metadata: { ...existingMapping.metadata, voided: true } }
            );
          });
        }
        return {
          status: "success",
          action: "deleted",
          localId: entityId,
          remoteId: existingMapping.externalId
        };
      }

      if (existingMapping?.externalId) {
        return {
          status: "skipped",
          action: "none",
          localId: entityId,
          remoteId: existingMapping.externalId,
          error: `${this.entityLabel} already pushed to Sage Accounting — skipping (idempotent)`
        };
      }

      if (this.shouldSync) {
        const shouldSyncResult = await this.shouldSync({
          direction: "push",
          localEntity,
          isFirstSync: true,
          entityId
        });

        if (shouldSyncResult !== true) {
          return {
            status: "skipped",
            action: "none",
            localId: entityId,
            error:
              typeof shouldSyncResult === "string"
                ? shouldSyncResult
                : "Entity not eligible for sync"
          };
        }
      }

      const remotePayload = await this.mapToRemote(localEntity);
      const remoteId = await this.upsertRemote(remotePayload, entityId);
      const pushedVersion = getPushedVersion(localEntity);

      await withTriggersDisabled(this.database, async (tx) => {
        await this.linkEntities(
          tx,
          entityId,
          remoteId,
          undefined,
          pushedVersion
        );
      });

      return {
        status: "success",
        action: "created",
        localId: entityId,
        remoteId
      };
    } catch (err) {
      if (err instanceof JournalEntrySyncError) {
        return {
          status: "error",
          action: "none",
          localId: entityId,
          error: err.failure
        };
      }
      return {
        status: "error",
        action: "none",
        localId: entityId,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  override async pushBatchToAccounting(
    entityIds: string[]
  ): Promise<BatchSyncResult> {
    const results: SyncResult[] = [];
    for (const entityId of entityIds) {
      results.push(await this.pushToAccounting(entityId));
    }
    return {
      results,
      successCount: results.filter((r) => r.status === "success").length,
      errorCount: results.filter((r) => r.status === "error").length,
      skippedCount: results.filter((r) => r.status === "skipped").length
    };
  }
}
