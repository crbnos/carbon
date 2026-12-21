// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase, KyselyTx } from "@carbon/database/client";
import { getLogger } from "@carbon/logger";
import { fromDate, parseAbsolute } from "@internationalized/date";
import type { SupabaseClient } from "@supabase/supabase-js";
import type z from "zod";
import type {
  AccountingCapabilities,
  SyncProviderCapabilities
} from "../../sync/capabilities";
import type { AccountingProvider } from "../providers";
import type {
  CounterpartSearchKeys,
  ExternalIdentityKind,
  RemoteCandidate
} from "./counterpart-types";
import { type RemoteCreateKey, remoteCreateKey } from "./create-key";
import {
  createMappingService,
  type ExternalIntegrationMappingService
} from "./external-mapping";
import type {
  AccountingSyncSchema,
  BillLineSchema,
  BillSchema,
  ContactSchema,
  EmployeeSchema,
  InventoryAdjustmentSchema,
  ItemSchema,
  JournalEntryLineSchema,
  JournalEntrySchema,
  ProviderCredentialsSchema,
  ProviderID,
  ProviderIntegrationMetadataSchema,
  PurchaseOrderLineSchema,
  PurchaseOrderSchema,
  SalesInvoiceLineSchema,
  SalesInvoiceSchema,
  SalesOrderLineSchema,
  SalesOrderSchema,
  SyncDirectionSchema,
  SyncOperationDirectionSchema,
  SyncOperationSchema,
  SyncOperationStatusSchema,
  SyncOperationTriggerSchema,
  SyncProviderID
} from "./models";
import type { LedgerProfile } from "./organization-change";
import {
  isJournalEntrySyncFailure,
  JournalEntrySyncError,
  type JournalEntrySyncFailure,
  providerAuthFailure
} from "./posting";
import {
  AccountingApiError,
  AccountingAuthError,
  RatelimitError,
  withTriggersDisabled
} from "./utils";

const logger = getLogger("ee", "accounting");

export type ProviderCredentials = z.output<typeof ProviderCredentialsSchema>;
export type ProviderIntegrationMetadata = z.infer<
  typeof ProviderIntegrationMetadataSchema
>;

export interface OAuthClientOptions {
  clientId: string;
  clientSecret: string;
  tokenUrl: string;
  accessToken?: string;
  refreshToken?: string;
  redirectUri?: string;
  getAuthUrl: (scopes: string[], redirectUri: string) => string;
  onTokenRefresh?: (creds: ProviderCredentials) => Promise<void>;
  /**
   * Re-read the stored credentials right before a refresh. Several runners
   * (pull/outbound sweeps, webhooks, event sync) hold the same pair and the
   * providers rotate refresh tokens, so whoever refreshes second burns a token
   * that is already dead. Returning a pair whose refreshToken differs from the
   * in-memory one means another runner already rotated: adopt it, skip the call.
   */
  beforeRefresh?: () => Promise<{
    accessToken: string;
    refreshToken: string;
    expiresAt?: string;
  } | null>;
}

export interface AuthProvider {
  getCredentials(): ProviderCredentials;
  getAuthUrl(scopes: string[], redirectUri: string): string;
  exchangeCode(code: string, redirectUri: string): Promise<ProviderCredentials>;
  refresh(): Promise<ProviderCredentials>;
}

export type ProviderConfig<T = unknown> = {
  id: ProviderID;
  companyId: string;
  syncConfig: GlobalSyncConfig;
  onTokenRefresh?: OAuthClientOptions["onTokenRefresh"];
  beforeRefresh?: OAuthClientOptions["beforeRefresh"];
} & T;

/**
 * Static description of how a provider communicates and what it supports.
 *
 * Now an alias of the shared, role-discriminated surface in `../../sync/capabilities`
 * so spend providers and accounting providers answer capability questions through
 * ONE vocabulary. Accounting providers are the "accounting" arm; the name is kept
 * because every existing declaration and import uses it.
 *
 * Read it through `resolveCapabilities()`, never directly: `XeroProvider`
 * deliberately declares no capabilities object at all.
 */
export type ProviderCapabilities = AccountingCapabilities;

/**
 * One analytics field a provider can carry on pushed journal lines — a
 * QBO Class/Department, a Xero tracking category, a Rillet Field. The
 * settings UI offers only targets the provider actually declares (via
 * `journalDimensionTargets()`), so slot config can never point at a
 * feature the org doesn't have.
 */
export interface DimensionTarget {
  /**
   * Provider-specific target id stored on the dimension slot:
   * QBO `"class"` / `"department"`, Xero `"tracking:<categoryId>"`,
   * Rillet `"field:<fieldId>"`.
   */
  id: string;
  /** Human label for the settings UI (e.g. the tracking category name). */
  label: string;
  /** Max slots that may use this target. Absent = 1. */
  capacity?: number;
}

/**
 * One remote change observed by an incremental pull (the sweep cron).
 */
export interface ProviderChange {
  entityType: AccountingEntityType;
  /**
   * Remote id used as the sync operation's entityId. Composite ids are
   * allowed where an entity is only addressable through its parent (e.g.
   * Rillet payments use "<invoiceRemoteId>:<paymentRemoteId>").
   */
  remoteId: string;
  /** Remote last-updated timestamp (ISO 8601) driving cursor advance. */
  updatedAt: string | null;
  /** Remote deletion stub — logged and skipped (DELETE sync is unimplemented). */
  deleted?: boolean;
  /**
   * Local mapping this change's processing depends on. The sweep skips the
   * change (without a ledger row) when the mapping is absent — the
   * ownership filter for providers whose org is shared by several Carbon
   * instances (e.g. Rillet payments on another subsidiary's invoices).
   */
  dependsOnMapping?: {
    entityType: AccountingEntityType;
    remoteId: string;
    /**
     * Other documents the change also settles: it is kept when any one of
     * them is mapped. A payment whose first line is a provider-only invoice
     * still settles the Carbon invoice on its second.
     */
    alsoRemoteIds?: string[];
  };
}

export interface ListChangesResult {
  changes: ProviderChange[];
}

/**
 * Incremental remote-change pull, implemented by providers the generic
 * accounting-pull-sweep cron can poll (webhooks are a latency
 * optimization; the sweep is the correctness guarantee). Providers filter
 * internally to entities whose resolved sync config allows pull; the
 * sweep owns cursor state and clamps `since` to `pullLookbackDays` before
 * calling.
 */
export interface SupportsIncrementalPull {
  /**
   * Days the provider's change feed can reach back, when capped (QBO CDC:
   * 30, clamped to 29 for margin). Absent = unbounded.
   */
  readonly pullLookbackDays?: number;
  listChanges(args: { since: string }): Promise<ListChangesResult>;
}

export function providerSupportsIncrementalPull<T extends BaseProvider>(
  provider: T
): provider is T & SupportsIncrementalPull {
  return (
    typeof (provider as Partial<SupportsIncrementalPull>).listChanges ===
    "function"
  );
}

/**
 * Whether this provider can search for an existing counterpart of `kind`.
 *
 * BOTH conditions are required, and the `?? []` default is load-bearing: a
 * provider that declares no `capabilities` object must read as "no search"
 * rather than throwing. A provider that implements the method but does not list
 * the kind is treated as not supporting it — declaring the kind is the opt-in,
 * so a half-wired provider creates duplicates loudly rather than searching with
 * a shape nobody reviewed.
 */
export function providerSupportsCounterpartSearch<T extends BaseProvider>(
  provider: T,
  kind: ExternalIdentityKind
): provider is T & Required<Pick<BaseProvider, "findRemoteCandidates">> {
  return (
    typeof provider.findRemoteCandidates === "function" &&
    (provider.capabilities?.searchableCounterparts ?? []).includes(kind)
  );
}

/**
 * Whether this provider can enumerate every remote record of `kind` for the
 * master-data import. Same both-conditions rule as
 * `providerSupportsCounterpartSearch`: the method must exist AND the kind must
 * be declared, so a half-wired provider reports "cannot import" rather than
 * importing nothing and calling it success.
 */
export function providerSupportsMasterDataImport<T extends BaseProvider>(
  provider: T,
  kind: ExternalIdentityKind
): provider is T & Required<Pick<BaseProvider, "listRemoteEntityIds">> {
  return (
    typeof provider.listRemoteEntityIds === "function" &&
    (provider.capabilities?.importableEntities ?? []).includes(kind)
  );
}

/**
 * The entity types the sync engine dispatches on.
 *
 * An alias, not a rename: `AccountingEntityType` is load-bearing in ~200 places
 * and the naming debt is deliberately deferred. New role-agnostic code should
 * say `SyncEntityType`, so the eventual rename is a deletion rather than a
 * sweep.
 */
export type SyncEntityType = AccountingEntityType;

/**
 * The provider surface the sync engine itself depends on — role-agnostic.
 *
 * `BaseProvider` is the accounting-side base class; this is the structural
 * subset `SyncFactory` and `BaseEntitySyncer` actually use, so a spend platform
 * can satisfy it without inheriting accounting-shaped machinery. Every concrete
 * syncer still narrows back to its own client (`this.qboProvider`,
 * `this.rilletProvider`, …) for API calls, exactly as it already did.
 *
 * `authenticate` is deliberately omitted: its signature is `any[]` and no
 * shared caller invokes it.
 */
export interface SyncProvider {
  readonly id: SyncProviderID;
  readonly capabilities?: SyncProviderCapabilities;
  getSyncConfig<T extends SyncEntityType>(
    entity: T
  ): GlobalSyncConfig["entities"][T];
  validate(auth: ProviderCredentials): Promise<boolean>;
}

/**
 * The Warning a document parks with when a customer, vendor or other record
 * it references did not sync. It names the record and passes the record's own
 * reason through, instead of the "[object Object]" a flattened structured
 * failure printed.
 */
export function dependencyFailure(args: {
  type: string;
  localId: string;
  skipped: boolean;
  cause: unknown;
}): JournalEntrySyncFailure {
  const { cause } = args;
  const fields = typeof cause === "object" && cause !== null ? cause : null;
  // A refused connection is the problem, not the record that met it.
  if (
    isJournalEntrySyncFailure(fields) &&
    (fields.errorCode === "AUTH_REVOKED" ||
      fields.errorCode === "AUTH_FORBIDDEN")
  ) {
    return fields;
  }
  const causeCode =
    fields && "errorCode" in fields ? String(fields.errorCode) : null;
  const reason =
    fields && "message" in fields
      ? String(fields.message)
      : typeof cause === "string"
        ? cause
        : args.skipped
          ? "its sync is turned off"
          : "no remote id was returned";
  // A person's fix (a duplicate name, an unmapped account) parks a Warning;
  // anything else (a rate limit, a dropped connection) is a Failed retry.
  const fixable = !!fields && "warning" in fields && fields.warning === true;
  return {
    errorCode: "DEPENDENCY_FAILED",
    warning: args.skipped || fixable,
    message: `Cannot sync until ${args.type} ${args.localId} syncs: ${reason}`,
    metadata: {
      dependencyType: args.type,
      dependencyId: args.localId,
      ...(causeCode ? { causeErrorCode: causeCode } : {})
    }
  };
}

export abstract class BaseProvider {
  static id: ProviderID;

  /**
   * Optional capability declaration. When absent, callers should assume a
   * REST provider (`transport: "rest"`) — see `CAPABILITY_DEFAULTS`. All three
   * accounting providers declare one today; the optionality is what keeps a
   * new provider compiling before its capabilities are worked out.
   *
   * Declaring the object opts OUT of every default: an omitted field then
   * asserts the default value rather than "unknown". `maxJournalDimensionSlots`
   * is the one that bites — omitted, it means "no cap".
   */
  readonly capabilities?: ProviderCapabilities;

  protected creds?: ProviderCredentials;
  public auth!: AuthProvider;

  /**
   * Optional: the journal-line analytics targets this provider offers for
   * dimension slots (see DimensionTarget). Absent = the provider carries
   * no journal dimensions.
   */
  journalDimensionTargets?(): Promise<DimensionTarget[]>;

  /**
   * Optional: the ledger's home currency, multicurrency switch and sales-tax
   * mode, for the connect-time check and the document pre-flights. Absent,
   * or null, = the provider does not report them, and nothing is checked.
   */
  getLedgerProfile?(): Promise<LedgerProfile | null>;

  /**
   * Optional: remote records that might already BE this local record, for the
   * counterpart ladder (`core/counterpart.ts`). Returns candidates — it never
   * decides. Declaring this without listing the kind in
   * `capabilities.searchableCounterparts` leaves it unused, and vice versa;
   * `providerSupportsCounterpartSearch` requires both.
   */
  findRemoteCandidates?(
    kind: ExternalIdentityKind,
    keys: CounterpartSearchKeys
  ): Promise<RemoteCandidate[]>;

  /**
   * Optional: every remote id of a master-data kind, for the one-shot import
   * (`jobs/.../accounting-master-sync.ts`). Enumeration, not search — see
   * `capabilities.importableEntities`, which must list the kind for this to be
   * called.
   *
   * Returns ids only. The import enqueues them as `pull-from-accounting` ledger
   * operations and the drain re-fetches each through the syncer, so handing
   * back whole records here would be a second, divergent read path.
   */
  listRemoteEntityIds?(kind: ExternalIdentityKind): Promise<string[]>;

  abstract getSyncConfig<T extends AccountingEntityType>(
    entity: T
  ): GlobalSyncConfig["entities"][T];

  abstract validate(auth: ProviderCredentials): Promise<boolean>;

  abstract authenticate(...args: any[]): Promise<ProviderCredentials>;
}

// /********************************************************\
// *                    Sync Types Start                    *
// \********************************************************/

export type SyncDirection = z.infer<typeof SyncDirectionSchema>;

export type SyncOperation = z.infer<typeof SyncOperationSchema>;
export type SyncOperationStatus = z.infer<typeof SyncOperationStatusSchema>;
export type SyncOperationDirection = z.infer<
  typeof SyncOperationDirectionSchema
>;
export type SyncOperationTrigger = z.infer<typeof SyncOperationTriggerSchema>;

/**
 * Defines which system owns the data integrity.
 * - 'carbon': Carbon data overwrites Accounting data.
 * - 'accounting': Accounting data overwrites Carbon data.
 */
export type SystemOfRecord = "carbon" | "accounting";

// ============================================================================
// 2. CONFIGURATION INTERFACES
// ============================================================================

export type AccountingEntityType =
  | "customer"
  | "vendor"
  | "item"
  | "employee"
  | "purchaseOrder"
  | "bill"
  | "salesOrder"
  | "invoice"
  | "payment"
  | "inventoryAdjustment"
  | "journalEntry"
  /** A Carbon `charge` (Charge/Credit) pushed as the provider's native card-charge object. */
  | "charge"
  /** A Carbon `memo` on a CUSTOMER, pushed as the provider's native customer credit. */
  | "creditMemo"
  /** A Carbon `memo` on a SUPPLIER, pushed as the provider's native vendor credit. */
  | "supplierCredit"
  /**
   * A Carbon `reimbursement` (employee expense payable) pushed as the
   * provider's native reimbursement object, or an employee-vendor bill where
   * the provider has none. Distinct from `employee`, which is declared above
   * for a (still unimplemented) payroll-employee master sync.
   */
  | "reimbursement"
  /** A sales invoice's PDF on the provider's invoice, keyed by the invoice id. */
  | "invoiceAttachments"
  /** The files of a purchase invoice sent to the provider's bill, keyed by its id. */
  | "billAttachments";

export interface EntityConfig {
  /** Is this entity sync active? */
  enabled: boolean;

  /** Direction of sync. */
  direction: SyncDirection;

  /** In case of a data conflict, who wins? */
  owner: SystemOfRecord;

  /**
   * ISO Date string. Only sync records modified after this date.
   * Critical for initial setup to prevent syncing ancient history.
   */
  syncFromDate?: string;
}

export interface GlobalSyncConfig {
  /**
   * The configuration for each specific entity
   */
  entities: Record<AccountingEntityType, EntityConfig>;
}

export interface EntityDefinition {
  label: string;
  type: "master" | "transaction";
  dependsOn?: AccountingEntityType[];
  supportedDirections: SyncDirection[];
}

export type AccountingSyncPayload = z.infer<typeof AccountingSyncSchema>;

export type SyncFn = (input: {
  client: SupabaseClient<Database>;
  kysely: Kysely<KyselyDatabase>;
  entity: AccountingEntity;
  provider: AccountingProvider;
  payload: AccountingSyncPayload;
}) => Promise<any> | any;

export interface AccountingEntity<
  T extends AccountingEntityType = AccountingEntityType
> {
  entityType: T;
  entityId: string;
  operation: "create" | "update" | "delete" | "sync";
  lastSyncedAt?: string;
}

export interface SyncContext {
  database: Kysely<KyselyDatabase>;
  companyId: string;
  provider: SyncProvider;
  config: EntityConfig;
  entityType: AccountingEntityType;
  /**
   * The local ids of `entityType` an earlier push attempt may already have
   * created remotely (`getAttemptedEntityIds`), each to this attempt
   * (`<operationId>:<attemptCount>`). Only these pay a provider's recovery
   * read before their create, and their creates can be told apart
   * (`attemptCreateKey`). A syncer of another entity type (a dependency built
   * from a spread of this context) ignores it, and so does every create when
   * it is absent: those read first.
   */
  attempted?: {
    entityType: AccountingEntityType;
    ids: ReadonlyMap<string, string>;
  };
  /** Document types another system posts in this ledger (`documentsPostedElsewhere`). */
  postedElsewhere?: ReadonlySet<AccountingEntityType>;
}

/** A batch upsert's outcome for one document: its remote id, or why it failed. */
export type RemoteUpsertOutcome = string | { error: unknown };

export interface SyncResult {
  status: "success" | "skipped" | "error";
  action: "created" | "updated" | "deleted" | "none";
  localId?: string;
  remoteId?: string;
  error?: unknown;
}

/**
 * The version a push sent: the entity's `updatedAt` as read before the push.
 * A mapping linked with it, rather than with the link time, stays older than
 * an edit made while the push was in flight, so the next reconcile pushes that
 * edit. Returned as a UTC ISO instant. Undefined when the entity has no
 * readable `updatedAt` (the link then stamps the current time).
 */
export function getPushedVersion(localEntity: unknown): string | undefined {
  const updatedAt = (localEntity as { updatedAt?: unknown } | null | undefined)
    ?.updatedAt;
  try {
    if (updatedAt instanceof Date) {
      return fromDate(updatedAt, "UTC").toAbsoluteString();
    }
    if (typeof updatedAt === "string") {
      // Postgres text output separates the date and the time with a space.
      return parseAbsolute(
        updatedAt.replace(" ", "T"),
        "UTC"
      ).toAbsoluteString();
    }
  } catch {
    // An unparseable value has no version.
  }
  return undefined;
}

/**
 * Normalize a thrown value for SyncResult.error. A JournalEntrySyncError
 * keeps its structured failure envelope (errorCode/warning/metadata) so
 * the ledger drain records a Warning with machine-readable detail instead
 * of a flattened Failed string — batch pushes previously lost this.
 */
export function toSyncResultError(err: unknown): unknown {
  if (err instanceof JournalEntrySyncError) return err.failure;
  const auth = providerAuthFailure(err);
  if (auth) return auth;
  return err instanceof Error ? err.message : String(err);
}

/**
 * A rate limit or a dead grant says nothing about the entity being synced, so
 * it must reach the drain (which retries, or counts the auth failure) instead
 * of closing the entity Failed.
 */
export function stopsBatch(err: unknown): boolean {
  return err instanceof RatelimitError || err instanceof AccountingAuthError;
}

export interface BatchSyncResult {
  results: SyncResult[];
  successCount: number;
  errorCount: number;
  skippedCount: number;
  /**
   * The rate limit or dead grant (`stopsBatch`) that stopped the batch. The
   * entities with a result were finished and close as usual; the ones without
   * one were not, and go back to the drain to retry.
   */
  stoppedBy?: unknown;
}

/**
 * Context passed to the optional shouldSync method to determine
 * if an entity should be synced.
 */
export interface ShouldSyncContext<TLocal, TRemote> {
  /** Direction of the sync operation */
  direction: "push" | "pull";

  /** The local entity (available for push, and after mapping for pull) */
  localEntity?: TLocal;

  /** The remote entity (available for pull, before mapping) */
  remoteEntity?: TRemote;

  /** Whether this is a first-time sync (no existing mapping) */
  isFirstSync: boolean;

  /** The entity ID (local for push, remote for pull) */
  entityId: string;
}

export interface IEntitySyncer {
  // Single-item methods
  pushToAccounting(entityId: string): Promise<SyncResult>;
  pullFromAccounting(remoteId: string): Promise<SyncResult>;

  // Batch methods
  pushBatchToAccounting(entityIds: string[]): Promise<BatchSyncResult>;
  pullBatchFromAccounting(remoteIds: string[]): Promise<BatchSyncResult>;
}

export abstract class BaseEntitySyncer<
  TLocal, // Carbon DB Entity Type (e.g. Invoice)
  TRemote, // Accounting API Entity Type (e.g. Xero.Invoice)
  TOmit extends string | symbol | number // Fields to omit from mapping
> implements IEntitySyncer {
  protected database: Kysely<KyselyDatabase>;
  protected companyId: string;
  protected provider: SyncProvider;
  protected config: EntityConfig;
  protected entityType: AccountingEntityType;
  protected mappingService: ExternalIntegrationMappingService;
  private _companyGroupId: string | null | undefined = undefined;

  constructor(protected context: SyncContext) {
    this.database = context.database;
    this.companyId = context.companyId;
    this.provider = context.provider;
    this.config = context.config;
    this.entityType = context.entityType;
    this.mappingService = createMappingService(
      context.database,
      context.companyId
    );
  }

  // =================================================================
  // 1. ID MAPPING (Default implementations using mapping service)
  // =================================================================

  /**
   * Look up the Remote ID (e.g. Xero ID) for a given Local ID (Carbon ID).
   * Default implementation uses the external integration mapping table.
   * Can be overridden by subclasses for custom behavior.
   */
  public async getRemoteId(localId: string): Promise<string | null> {
    return this.mappingService.getExternalId(
      this.entityType,
      localId,
      this.provider.id
    );
  }

  /**
   * Look up the Local ID (Carbon ID) for a given Remote ID (e.g. Xero ID).
   * Default implementation uses the external integration mapping table.
   * Can be overridden by subclasses for custom behavior.
   */
  public async getLocalId(remoteId: string): Promise<string | null> {
    return this.mappingService.getEntityId(
      this.provider.id,
      remoteId,
      this.entityType
    );
  }

  /**
   * Whether an earlier attempt may have created `localId` remotely, so its
   * create must first look for that document. A first attempt skips the read.
   */
  protected mayExistRemotely(localId: string): boolean {
    const attempted = this.context.attempted;
    return attempted?.entityType === this.entityType
      ? attempted.ids.has(localId)
      : true;
  }

  /**
   * This attempt's own create key when an earlier attempt may have created
   * `localId` remotely; undefined on a first attempt or when the attempt is
   * unknown. A provider that replays a key's first response sends it when
   * that replay cannot be used (QuickBooks: a replayed validation fault).
   */
  protected attemptCreateKey(
    localId: string,
    operation: string = this.entityType
  ): RemoteCreateKey | undefined {
    const attempt = this.attemptOf(localId);
    return attempt === undefined
      ? undefined
      : this.createKey(`${localId}:attempt:${attempt}`, operation);
  }

  /** This attempt at `localId` (`<operationId>:<attemptCount>`) when it is a retry. */
  protected attemptOf(localId: string): string | undefined {
    const attempted = this.context.attempted;
    return attempted?.entityType === this.entityType
      ? attempted.ids.get(localId)
      : undefined;
  }

  /** The key every attempt at creating `localId` remotely sends. */
  protected createKey(
    localId: string,
    operation: string = this.entityType
  ): RemoteCreateKey {
    return remoteCreateKey({ companyId: this.companyId, operation, localId });
  }

  /**
   * Save the link between a Carbon ID and a Remote ID.
   * Default implementation uses the external integration mapping table.
   * Can be overridden by subclasses for custom behavior.
   */
  protected async linkEntities(
    tx: KyselyTx,
    localId: string,
    remoteId: string,
    remoteUpdatedAt?: Date,
    lastSyncedAt?: string
  ): Promise<void> {
    // Create a mapping service with the transaction
    const txMappingService = createMappingService(tx, this.companyId);
    await txMappingService.link(
      this.entityType,
      localId,
      this.provider.id,
      remoteId,
      { remoteUpdatedAt, lastSyncedAt }
    );
  }

  protected async getCompanyGroupId(dbOrTx?: KyselyTx): Promise<string | null> {
    if (this._companyGroupId !== undefined) return this._companyGroupId;
    const db = dbOrTx ?? this.database;
    const result = await db
      .selectFrom("company")
      .select("companyGroupId")
      .where("id", "=", this.companyId)
      .executeTakeFirst();
    this._companyGroupId = result?.companyGroupId ?? null;
    return this._companyGroupId;
  }

  protected async resolveAccountIdByNumber(
    tx: KyselyTx,
    accountNumber: string
  ): Promise<string | null> {
    const companyGroupId = await this.getCompanyGroupId(tx);
    if (!companyGroupId) return null;

    const match = await tx
      .selectFrom("account")
      .select("id")
      .where("companyGroupId", "=", companyGroupId)
      .where("number", "=", accountNumber)
      .where("active", "=", true)
      .executeTakeFirst();

    return match?.id ?? null;
  }

  protected abstract fetchLocal(id: string): Promise<TLocal | null>;

  protected abstract fetchRemote(id: string): Promise<TRemote | null>;

  protected abstract mapToRemote(local: TLocal): Promise<Omit<TRemote, TOmit>>;

  protected abstract mapToLocal(remote: TRemote): Promise<Partial<TLocal>>;

  /**
   * Extract the last updated timestamp from a remote entity.
   * Used to compare with local entity to avoid unnecessary updates.
   */
  protected abstract getRemoteUpdatedAt(remote: TRemote): Date | null;

  protected abstract upsertLocal(
    tx: KyselyTx,
    data: Partial<TLocal>,
    remoteId: string
  ): Promise<string>;

  protected abstract upsertRemote(
    data: Omit<TRemote, TOmit>,
    localId: string
  ): Promise<string>;

  // =================================================================
  // 2. ABSTRACT BATCH METHODS (Implemented by Subclasses)
  // =================================================================

  /**
   * Fetch multiple local entities by their IDs.
   * Returns a Map of localId -> entity.
   */
  protected abstract fetchLocalBatch(
    ids: string[]
  ): Promise<Map<string, TLocal>>;

  /**
   * Fetch multiple remote entities by their IDs.
   * Returns a Map of remoteId -> entity.
   */
  protected abstract fetchRemoteBatch(
    ids: string[]
  ): Promise<Map<string, TRemote>>;

  /**
   * Upsert multiple remote entities in a single API call.
   * Returns a Map of localId -> remoteId, or -> the error of a document that
   * failed on its own.
   */
  protected abstract upsertRemoteBatch(
    data: Array<{ localId: string; payload: Omit<TRemote, TOmit> }>
  ): Promise<Map<string, RemoteUpsertOutcome>>;

  /**
   * `upsertRemoteBatch` for a provider with no batch endpoint: one request per
   * document. A document that fails reports its own error, and the ones
   * already created are still returned, so they are linked. A rate limit or a
   * dead grant stops the batch, and the documents not tried report it.
   */
  protected async upsertRemoteEach(
    data: Array<{ localId: string; payload: Omit<TRemote, TOmit> }>
  ): Promise<Map<string, RemoteUpsertOutcome>> {
    const outcomes = new Map<string, RemoteUpsertOutcome>();
    let stoppedBy: unknown;
    for (const { localId, payload } of data) {
      if (stoppedBy !== undefined) {
        outcomes.set(localId, { error: stoppedBy });
        continue;
      }
      try {
        outcomes.set(localId, await this.upsertRemote(payload, localId));
      } catch (error) {
        outcomes.set(localId, { error });
        if (stopsBatch(error)) stoppedBy = error;
      }
    }
    return outcomes;
  }

  /**
   * Optional method to determine if an entity should be synced.
   * Override this in subclasses to implement business logic like
   * "only sync posted invoices" or "don't sync archived items".
   *
   * @param context - Context about the sync operation including direction,
   *                  the entity being synced, and whether it's a first sync
   * @returns true to proceed with sync, false to skip silently,
   *          or a string with a reason to skip
   */
  protected shouldSync?(
    context: ShouldSyncContext<TLocal, TRemote>
  ): boolean | string | Promise<boolean | string>;

  // =================================================================
  // 3. PUSH WORKFLOW (Carbon -> Accounting)
  // =================================================================

  /**
   * @throws A `RatelimitError` or `AccountingAuthError` (`stopsBatch`): neither
   * is the entity's own failure, so neither comes back as an error result.
   */
  async pushToAccounting(entityId: string): Promise<SyncResult> {
    if (!this.config.enabled) {
      return {
        status: "skipped",
        action: "none",
        localId: entityId,
        error: "Sync disabled in config"
      };
    }

    try {
      // 1. Check if already linked
      const existingMapping = await this.mappingService.getByEntity(
        this.entityType,
        entityId,
        this.provider.id
      );

      // 2. Fetch local entity
      const localEntity = await this.fetchLocal(entityId);
      if (!localEntity) {
        return {
          status: "error",
          action: "none",
          error: `Entity ${entityId} not found in Carbon`
        };
      }

      // 3. Check if entity should be synced (optional business logic)
      if (this.shouldSync) {
        const shouldSyncResult = await this.shouldSync({
          direction: "push",
          localEntity,
          isFirstSync: !existingMapping,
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

      const localUpdatedAt = new Date((localEntity as any).updatedAt);

      // 4. FAST BAILOUT: If already synced and local hasn't changed
      if (existingMapping?.lastSyncedAt) {
        if (localUpdatedAt <= new Date(existingMapping.lastSyncedAt)) {
          return {
            status: "skipped",
            action: "none",
            localId: entityId,
            remoteId: existingMapping.externalId,
            error: "Already synced - local unchanged"
          };
        }
      }

      // 5. Map and push
      const remotePayload = await this.mapToRemote(localEntity);
      const id = await this.upsertRemote(remotePayload, entityId);

      // 6. Update mapping
      const remoteId = await withTriggersDisabled(this.database, async (tx) => {
        await this.linkEntities(
          tx,
          entityId,
          id,
          undefined,
          getPushedVersion(localEntity)
        );
        return id;
      });

      await this.logSyncOperation("push", entityId, remoteId, "success");

      return {
        status: "success",
        action: existingMapping ? "updated" : "created",
        localId: entityId,
        remoteId
      };
    } catch (err: any) {
      await this.logSyncOperation("push", entityId, undefined, "error", err);
      if (stopsBatch(err)) throw err;
      return {
        status: "error",
        action: "none",
        localId: entityId,
        error: toSyncResultError(err)
      };
    }
  }

  // =================================================================
  // 4. PULL WORKFLOW (Accounting -> Carbon)
  // =================================================================

  /**
   * @throws A `RatelimitError` or `AccountingAuthError` (`stopsBatch`), as
   * `pushToAccounting` does.
   */
  async pullFromAccounting(remoteId: string): Promise<SyncResult> {
    if (!this.config.enabled) {
      return {
        status: "skipped",
        action: "none",
        remoteId,
        error: "Sync disabled in config"
      };
    }

    try {
      // 1. Check mapping table FIRST (fast, indexed lookup)
      const existingMapping = await this.mappingService.getByExternalId(
        this.provider.id,
        remoteId,
        this.entityType
      );

      // 2. Fetch remote entity
      const remoteEntity = await this.fetchRemote(remoteId);
      if (!remoteEntity) {
        return {
          status: "error",
          action: "none",
          error: `Entity ${remoteId} not found in Remote`
        };
      }

      // 3. Check if entity should be synced (optional business logic)
      if (this.shouldSync) {
        const shouldSyncResult = await this.shouldSync({
          direction: "pull",
          remoteEntity,
          isFirstSync: !existingMapping,
          entityId: remoteId
        });

        if (shouldSyncResult !== true) {
          return {
            status: "skipped",
            action: "none",
            remoteId,
            error:
              typeof shouldSyncResult === "string"
                ? shouldSyncResult
                : "Entity not eligible for sync"
          };
        }
      }

      const remoteUpdatedAt = this.getRemoteUpdatedAt(remoteEntity);

      // 4. FAST BAILOUT: Compare timestamps without fetching local entity
      if (existingMapping?.remoteUpdatedAt && remoteUpdatedAt) {
        if (new Date(existingMapping.remoteUpdatedAt) >= remoteUpdatedAt) {
          return {
            status: "skipped",
            action: "none",
            localId: existingMapping.entityId,
            remoteId,
            error: "Already synced - remote unchanged"
          };
        }
      }

      // 5. Map and upsert (only if needed)
      const localPayload = await this.mapToLocal(remoteEntity);

      // Wrap DB writes in withTriggersDisabled to prevent circular triggers
      // (external sync -> DB write -> trigger -> sync back to external)
      const newLocalId = await withTriggersDisabled(
        this.database,
        async (tx) => {
          const id = await this.upsertLocal(tx, localPayload, remoteId);
          await this.linkEntities(
            tx,
            id,
            remoteId,
            remoteUpdatedAt ?? undefined
          );

          return id;
        }
      );

      await this.logSyncOperation("pull", newLocalId, remoteId, "success");

      return {
        status: "success",
        action: existingMapping ? "updated" : "created",
        localId: newLocalId,
        remoteId
      };
    } catch (err: any) {
      await this.logSyncOperation("pull", undefined, remoteId, "error", err);
      if (stopsBatch(err)) throw err;
      return {
        status: "error",
        action: "none",
        remoteId,
        error: toSyncResultError(err)
      };
    }
  }

  // =================================================================
  // 5. BATCH PUSH WORKFLOW (Carbon -> Accounting)
  // =================================================================

  /**
   * A rate limit or dead grant does not throw: it comes back as `stoppedBy`,
   * with the results of the entities already finished.
   */
  async pushBatchToAccounting(entityIds: string[]): Promise<BatchSyncResult> {
    const results: SyncResult[] = [];
    let stoppedBy: unknown;

    if (!this.config.enabled) {
      for (const id of entityIds) {
        results.push({
          status: "skipped",
          action: "none",
          localId: id,
          error: "Sync disabled in config"
        });
      }
      return this.summarizeBatchResults(results);
    }

    try {
      // 1. Fetch all local entities in batch
      const localEntities = await this.fetchLocalBatch(entityIds);

      // Track entities not found locally
      const notFoundIds = entityIds.filter((id) => !localEntities.has(id));
      for (const id of notFoundIds) {
        results.push({
          status: "error",
          action: "none",
          localId: id,
          error: `Entity ${id} not found in Carbon`
        });
      }

      // 2. Check shouldSync and map all found entities to remote payloads
      const batchPayloads: Array<{
        localId: string;
        payload: Omit<TRemote, TOmit>;
      }> = [];

      for (const [localId, entity] of localEntities) {
        try {
          // Check if entity should be synced (optional business logic)
          if (this.shouldSync) {
            const shouldSyncResult = await this.shouldSync({
              direction: "push",
              localEntity: entity,
              isFirstSync: true, // Batch doesn't check existing mappings for perf
              entityId: localId
            });

            if (shouldSyncResult !== true) {
              results.push({
                status: "skipped",
                action: "none",
                localId,
                error:
                  typeof shouldSyncResult === "string"
                    ? shouldSyncResult
                    : "Entity not eligible for sync"
              });
              continue;
            }
          }

          const payload = await this.mapToRemote(entity);
          batchPayloads.push({ localId, payload });
        } catch (err) {
          if (stopsBatch(err)) throw err;
          results.push({
            status: "error",
            action: "none",
            localId,
            error: toSyncResultError(err)
          });
        }
      }

      if (batchPayloads.length === 0) {
        return this.summarizeBatchResults(results);
      }

      // 3. Upsert all in a single batch call
      const remoteIdMap = await this.upsertRemoteBatch(batchPayloads);

      // 4. Link entities using batch operation
      const mappingsToLink: Array<{
        entityType: string;
        entityId: string;
        integration: string;
        externalId: string;
        options?: { lastSyncedAt: string };
      }> = [];

      for (const { localId } of batchPayloads) {
        const outcome = remoteIdMap.get(localId);
        if (outcome !== undefined && typeof outcome !== "string") {
          // A rate limit or a dead grant stops the batch: the documents
          // already created are linked below, and this one has no result.
          if (stopsBatch(outcome.error)) {
            stoppedBy ??= outcome.error;
            continue;
          }
          results.push({
            status: "error",
            action: "none",
            localId,
            error: toSyncResultError(outcome.error)
          });
          continue;
        }
        const remoteId = outcome;
        if (remoteId) {
          const lastSyncedAt = getPushedVersion(localEntities.get(localId));
          mappingsToLink.push({
            entityType: this.entityType,
            entityId: localId,
            integration: this.provider.id,
            externalId: remoteId,
            ...(lastSyncedAt ? { options: { lastSyncedAt } } : {})
          });
        } else {
          results.push({
            status: "error",
            action: "none",
            localId,
            error: "Remote upsert did not return ID"
          });
        }
      }

      if (mappingsToLink.length > 0) {
        await withTriggersDisabled(this.database, async (tx) => {
          const txMappingService = createMappingService(tx, this.companyId);
          await txMappingService.linkBatch(mappingsToLink);
        });
      }
      // A success only once its mapping is saved: closed Completed without
      // one, the next attempt would create the document again.
      for (const { entityId, externalId } of mappingsToLink) {
        results.push({
          status: "success",
          action: "updated",
          localId: entityId,
          remoteId: externalId
        });
      }
    } catch (err: any) {
      if (stopsBatch(err)) {
        stoppedBy ??= err;
      } else {
        // If the whole batch fails, mark all as errors
        for (const id of entityIds) {
          if (!results.find((r) => r.localId === id)) {
            results.push({
              status: "error",
              action: "none",
              localId: id,
              error: toSyncResultError(err)
            });
          }
        }
      }
    }

    return this.summarizeBatchResults(results, stoppedBy);
  }

  /**
   * `pushBatchToAccounting` for a syncer that pushes one entity at a time. A
   * rate limit or dead grant stops it with the finished results kept.
   */
  protected async pushEach(entityIds: string[]): Promise<BatchSyncResult> {
    const results: SyncResult[] = [];
    for (const entityId of entityIds) {
      try {
        results.push(await this.pushToAccounting(entityId));
      } catch (error) {
        if (!stopsBatch(error)) throw error;
        return this.summarizeBatchResults(results, error);
      }
    }
    return this.summarizeBatchResults(results);
  }

  // =================================================================
  // 6. BATCH PULL WORKFLOW (Accounting -> Carbon)
  // =================================================================

  /** A rate limit or dead grant comes back as `stoppedBy`, as in the batch push. */
  async pullBatchFromAccounting(remoteIds: string[]): Promise<BatchSyncResult> {
    const results: SyncResult[] = [];
    let stoppedBy: unknown;

    if (!this.config.enabled) {
      for (const id of remoteIds) {
        results.push({
          status: "skipped",
          action: "none",
          remoteId: id,
          error: "Sync disabled in config"
        });
      }
      return this.summarizeBatchResults(results);
    }

    try {
      // 1. Fetch all remote entities in batch
      const remoteEntities = await this.fetchRemoteBatch(remoteIds);

      // Track entities not found remotely
      const notFoundIds = remoteIds.filter((id) => !remoteEntities.has(id));
      for (const id of notFoundIds) {
        results.push({
          status: "error",
          action: "none",
          remoteId: id,
          error: `Entity ${id} not found in Remote`
        });
      }

      // 2. Process each found entity
      for (const [remoteId, entity] of remoteEntities) {
        try {
          // Check system of record
          const existingLocalId = await this.getLocalId(remoteId);
          if (existingLocalId && this.config.owner === "carbon") {
            results.push({
              status: "skipped",
              action: "none",
              remoteId,
              localId: existingLocalId,
              error: "Carbon is System of Record"
            });
            continue;
          }

          // Check if entity should be synced (optional business logic)
          if (this.shouldSync) {
            const shouldSyncResult = await this.shouldSync({
              direction: "pull",
              remoteEntity: entity,
              isFirstSync: !existingLocalId,
              entityId: remoteId
            });

            if (shouldSyncResult !== true) {
              results.push({
                status: "skipped",
                action: "none",
                remoteId,
                error:
                  typeof shouldSyncResult === "string"
                    ? shouldSyncResult
                    : "Entity not eligible for sync"
              });
              continue;
            }
          }

          // Map and upsert locally
          const localPayload = await this.mapToLocal(entity);

          const localId = await withTriggersDisabled(
            this.database,
            async (tx) => {
              const id = await this.upsertLocal(tx, localPayload, remoteId);

              await this.linkEntities(tx, id, remoteId);

              return id;
            }
          );

          results.push({
            status: "success",
            action: "updated",
            localId,
            remoteId
          });
        } catch (err) {
          if (stopsBatch(err)) throw err;
          results.push({
            status: "error",
            action: "none",
            remoteId,
            error: toSyncResultError(err)
          });
        }
      }
    } catch (err: any) {
      if (stopsBatch(err)) {
        stoppedBy = err;
      } else {
        // If the whole batch fails, mark all as errors
        for (const id of remoteIds) {
          if (!results.find((r) => r.remoteId === id)) {
            results.push({
              status: "error",
              action: "none",
              remoteId: id,
              error: toSyncResultError(err)
            });
          }
        }
      }
    }

    return this.summarizeBatchResults(results, stoppedBy);
  }

  private summarizeBatchResults(
    results: SyncResult[],
    stoppedBy?: unknown
  ): BatchSyncResult {
    return {
      results,
      successCount: results.filter((r) => r.status === "success").length,
      errorCount: results.filter((r) => r.status === "error").length,
      skippedCount: results.filter((r) => r.status === "skipped").length,
      ...(stoppedBy !== undefined ? { stoppedBy } : {})
    };
  }

  // =================================================================
  // 7. DEPENDENCY HELPER
  // =================================================================

  /**
   * JIT (Just-In-Time) Dependency Sync.
   * Finds the Remote ID for a related entity. If not synced, it syncs it,
   * unless another system posts that kind of document: the ledger then has it
   * already, and a second one would count it twice.
   */
  protected async ensureDependencySynced(
    type: AccountingEntityType,
    localId: string
  ): Promise<string> {
    logger.info("Resolving dependency", { type, localId });

    // 1. Instantiate the dependency's Syncer
    // Dynamic import to avoid circular dependency
    const { SyncFactory } = await import("./sync");

    // Get sync config for the dependency, with a fallback to enabled by default
    const dependencyConfig = this.context.provider.getSyncConfig(type) ?? {
      enabled: true,
      direction: "two-way" as const,
      owner: "carbon" as const
    };

    const syncer = SyncFactory.getSyncer({
      ...this.context,
      config: dependencyConfig,
      entityType: type
    });

    // 2. Check if it's already synced (using the dependency's own logic)
    // Note: This requires getRemoteId to be exposed on the syncer instance
    const existingRemoteId = await (syncer as any).getRemoteId(localId);
    if (existingRemoteId) {
      logger.info("Dependency already synced", {
        type,
        localId,
        existingRemoteId
      });
      return existingRemoteId;
    }

    if (this.context.postedElsewhere?.has(type)) {
      throw new JournalEntrySyncError(
        dependencyFailure({
          type,
          localId,
          skipped: true,
          cause: "another connected system posts it there"
        })
      );
    }

    logger.info("Dependency not found, triggering sync", { type, localId });

    // 3. Force a Push
    const result = await syncer.pushToAccounting(localId);

    if (
      result.status === "skipped" ||
      result.status === "error" ||
      !result.remoteId
    ) {
      throw new JournalEntrySyncError(
        dependencyFailure({
          type,
          localId,
          skipped: result.status === "skipped",
          cause: result.error
        })
      );
    }

    logger.info("Dependency synced successfully", {
      type,
      localId,
      remoteId: result.remoteId
    });
    return result.remoteId;
  }

  // =================================================================
  // 6. LOGGING
  // =================================================================

  private async logSyncOperation(
    direction: "push" | "pull",
    localId: string | undefined,
    remoteId: string | undefined,
    status: "success" | "error",
    error?: unknown
  ) {
    const logEntry = {
      direction: direction.toUpperCase(),
      entity: this.getEntityTypeName(),
      localId,
      remoteId,
      status
    };

    if (status === "success") {
      logger.info("Sync log", logEntry);
    } else {
      const errorDetails: Record<string, unknown> = { ...logEntry, error };

      if (error instanceof AccountingApiError) {
        errorDetails.errorType = error.name;
        errorDetails.provider = error.provider;
        errorDetails.operation = error.operation;
        errorDetails.apiDetails = {
          statusCode: error.details.statusCode,
          statusText: error.details.statusText,
          providerErrorType: error.details.providerErrorType,
          providerErrorCode: error.details.providerErrorCode,
          providerMessage: error.details.providerMessage,
          validationErrors: error.details.validationErrors
        };
        errorDetails.userMessage = error.getUserMessage();
      }

      logger.error("Sync log error", errorDetails);
    }
  }

  private getEntityTypeName(): string {
    return (this.context as any).entityType || "unknown";
  }
}

// /********************************************************\
// *                     Sync Types End                     *
// \********************************************************/

export namespace Accounting {
  export type Contact = z.infer<typeof ContactSchema>;
  export type Employee = z.infer<typeof EmployeeSchema>;
  export type Item = z.infer<typeof ItemSchema>;
  export type Bill = z.infer<typeof BillSchema>;
  export type BillLine = z.infer<typeof BillLineSchema>;
  export type SalesInvoice = z.infer<typeof SalesInvoiceSchema>;
  export type SalesInvoiceLine = z.infer<typeof SalesInvoiceLineSchema>;
  export type PurchaseOrder = z.infer<typeof PurchaseOrderSchema>;
  export type PurchaseOrderLine = z.infer<typeof PurchaseOrderLineSchema>;
  export type InventoryAdjustment = z.infer<typeof InventoryAdjustmentSchema>;
  export type SalesOrder = z.infer<typeof SalesOrderSchema>;
  export type SalesOrderLine = z.infer<typeof SalesOrderLineSchema>;
  export type JournalEntry = z.infer<typeof JournalEntrySchema>;
  export type JournalEntryLine = z.infer<typeof JournalEntryLineSchema>;
}

export interface RequestContext {
  auth?: ProviderCredentials;
  signal?: AbortSignal;
}

export interface SyncOptions {
  modifiedSince?: Date;
  cursor?: string;
  limit?: number;
  includeDeleted?: boolean;
}

export interface ReadableResource<T> {
  list(options?: SyncOptions): Promise<T[]>;
  get(id: string): Promise<T>;
}

export type WritableResource<T, Create, Update> = {
  create(data: Create): Promise<T>;
  update(id: string, data: Update): Promise<T>;
  upsert(...data: Array<Update & { id: string }>): Promise<T>;
  delete(id: string): Promise<void>;
};

export type Resource<T, Create, Update = Create> = ReadableResource<T> &
  WritableResource<T, Create, Update>;
