// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Kysely, KyselyDatabase, KyselyTx } from "@carbon/database/client";
import { round } from "@carbon/database/precision";
import { getLogger } from "@carbon/logger";
import { getAccountMappings } from "../../../core/account-mapping";
import { createMappingService } from "../../../core/external-mapping";
import {
  type LedgerProfile,
  storedLedgerProfile
} from "../../../core/organization-change";
import {
  JournalEntrySyncError,
  type JournalEntrySyncFailure,
  type PostingSyncSettings,
  resolvePostingSyncSettings,
  roundCurrency
} from "../../../core/posting";
import {
  BaseEntitySyncer,
  type BatchSyncResult,
  getPushedVersion,
  type SyncResult,
  stopsBatch,
  toSyncResultError
} from "../../../core/types";
import { RatelimitError, withTriggersDisabled } from "../../../core/utils";
import { parseQboDate, type Qbo, type QboEntityFields } from "../models";
import {
  isQboDuplicateNameError,
  isQboStaleObjectError,
  QBO_FAULT_CODES,
  type QboProvider
} from "../provider";
import {
  findUnlinkedPartiesByEmail,
  findUnlinkedPartiesByName,
  normalizePartyName,
  pickPartyByName
} from "./party-match";

const logger = getLogger("ee", "accounting", "quickbooks");

/**
 * Shared plumbing for the QuickBooks Online entity syncers:
 *
 * - `QboEntitySyncer` — a thin BaseEntitySyncer specialization that (a)
 *   preserves structured JournalEntrySyncFailure envelopes on
 *   `SyncResult.error` for the master-data name failures (NAME_EXISTS,
 *   NAME_TOO_LONG) via the same pushToAccounting-override pattern the Xero
 *   JournalEntrySyncer established, and (b) records QBO's SyncToken +
 *   MetaData.LastUpdatedTime on the mapping row (metadata / remoteUpdatedAt,
 *   the Xero pattern).
 * - Pure mapping helpers (DocNumber 21-char rule, name guards, the
 *   stale-SyncToken retry) exported for tests — client mocking is
 *   impractical here, so behavior lives in pure functions per the
 *   established pattern. Customer and vendor rules are in `party.ts`, the
 *   name match of a pulled party in `party-match.ts`.
 */

/** Server-owned fields every QBO write payload omits (create) or echoes (update). */
export type QboWriteOmit = "Id" | "SyncToken" | "MetaData";

/** QBO caps entity names (Customer/Vendor DisplayName, Item Name) at 100 chars. */
export const QBO_NAME_MAX_LENGTH = 100;

/** QBO caps transaction DocNumber at 21 characters. */
export const QBO_DOC_NUMBER_MAX_LENGTH = 21;

/** Which field carries the Carbon readable id on a pushed QBO transaction. */
export type QboDocNumberSource = "docNumber" | "privateNote";

// Lives in the leaf `../query` so `provider.ts` can use it too (this module
// imports `../provider`, so the provider cannot import this one).
export { escapeQboQueryValue } from "../query";

/**
 * Apply QBO's 21-char DocNumber cap: a readable id that fits becomes the
 * DocNumber; a longer one moves to PrivateNote ("Carbon <id>") and QBO
 * auto-numbers the transaction. The `source` is recorded in the mapping
 * metadata so reconciliation knows where to find the Carbon id.
 */
export function buildQboDocNumberFields(
  readableId: string,
  extraNote?: string | null
): { DocNumber?: string; PrivateNote?: string; source: QboDocNumberSource } {
  if (readableId.length <= QBO_DOC_NUMBER_MAX_LENGTH) {
    return {
      DocNumber: readableId,
      PrivateNote: extraNote ?? undefined,
      source: "docNumber"
    };
  }

  const carrier = `Carbon ${readableId}`;
  return {
    PrivateNote: extraNote ? `${carrier} | ${extraNote}` : carrier,
    source: "privateNote"
  };
}

/**
 * The refusal for a document QuickBooks would misstate: with multicurrency
 * off it ignores the currency and books every amount as home currency, so a
 * EUR invoice of 921.50 becomes 921.50 dollars. Null when the document can go,
 * or when the profile does not say.
 */
export function qboCurrencyRefusal(
  profile: LedgerProfile | null,
  args: { currencyCode: string | null | undefined; subject: string }
): JournalEntrySyncFailure | null {
  const home = profile?.homeCurrency;
  if (!home || profile.multiCurrency !== false) return null;
  const currency = args.currencyCode?.toUpperCase();
  if (!currency || currency === home.toUpperCase()) return null;
  return {
    errorCode: "PROVIDER_SETTING",
    warning: true,
    message: `Cannot sync ${args.subject} in ${currency}: multicurrency is off in QuickBooks Online, so it would book the ${currency} amounts as ${home}. Turn on multicurrency in QuickBooks Online (Settings, Advanced, Currency), then retry.`,
    metadata: { currencyCode: currency, homeCurrency: home }
  };
}

/**
 * The currency a new QuickBooks customer or vendor is created in. QuickBooks
 * fixes a party's currency when it is created and refuses a document in any
 * other ("You can only use one foreign currency per transaction"), so with
 * multicurrency on a foreign party is created in its own currency. Undefined
 * for a home-currency party, while multicurrency is off, or when the profile
 * does not say.
 */
export function qboPartyCurrencyRef(
  profile: LedgerProfile | null,
  currencyCode: string | null | undefined
): Qbo.Ref | undefined {
  const home = profile?.homeCurrency;
  if (!home || profile.multiCurrency !== true || !currencyCode) return;
  const currency = currencyCode.toUpperCase();
  return currency === home.toUpperCase() ? undefined : { value: currency };
}

/**
 * Whether a record in `currencyCode` waits for QuickBooks' Preferences, when
 * they could not be read. A stored profile decides as Preferences read now
 * would. With none stored, only a record in the company's base currency goes.
 */
export function qboCurrencyUndecided(
  stored: LedgerProfile | null,
  args: {
    currencyCode: string | null | undefined;
    baseCurrencyCode: string | null;
  }
): boolean {
  const currency = args.currencyCode?.toUpperCase();
  if (stored || !currency) return false;
  return currency !== args.baseCurrencyCode?.toUpperCase();
}

/** Where a sync reads the company's QuickBooks ledger profile. */
export type QboLedgerSource = {
  provider: QboProvider;
  database: Kysely<KyselyDatabase>;
  companyId: string;
};

/** How long a record whose currency cannot be checked waits before the drain retries it. */
const QBO_PREFERENCES_RETRY_SECONDS = 60;

/**
 * The company's QuickBooks ledger profile: Preferences read now, else the one
 * stored at connect or when sync was turned on.
 * @throws a RatelimitError, which the drain retries without failing the
 * record, when neither says whether QuickBooks keeps `currencyCode`
 */
async function loadQboLedgerProfile(
  source: QboLedgerSource,
  currencyCode: string | null | undefined
): Promise<LedgerProfile | null> {
  const live = await source.provider.getLedgerProfile();
  if (live) return live;
  const integration = await source.database
    .selectFrom("companyIntegration")
    .select("metadata")
    .where("id", "=", source.provider.id)
    .where("companyId", "=", source.companyId)
    .executeTakeFirst();
  const stored = storedLedgerProfile(integration?.metadata);
  const company = stored
    ? undefined
    : await source.database
        .selectFrom("company")
        .select("baseCurrencyCode")
        .where("id", "=", source.companyId)
        .executeTakeFirst();
  if (
    qboCurrencyUndecided(stored, {
      currencyCode,
      baseCurrencyCode: company?.baseCurrencyCode ?? null
    })
  ) {
    throw new RatelimitError(
      `QuickBooks Online preferences could not be read, so Carbon cannot tell whether QuickBooks keeps ${currencyCode}: retrying`,
      {
        retryAfterSeconds: QBO_PREFERENCES_RETRY_SECONDS,
        limitType: "preferences"
      }
    );
  }
  return stored;
}

/**
 * Refuse a document QuickBooks would misstate, before any dependency is written.
 * @throws the PROVIDER_SETTING refusal, or a retried RatelimitError when the
 * ledger profile cannot be read (`loadQboLedgerProfile`)
 */
export async function assertQboKeepsCurrency(
  source: QboLedgerSource,
  args: { currencyCode: string | null | undefined; subject: string }
): Promise<void> {
  const refusal = qboCurrencyRefusal(
    await loadQboLedgerProfile(source, args.currencyCode),
    args
  );
  if (refusal) throw new JournalEntrySyncError(refusal);
}

/**
 * The currency a customer or vendor is sent with (`qboPartyCurrencyRef`).
 * @throws a retried RatelimitError when the ledger profile cannot be read
 * (`loadQboLedgerProfile`): QuickBooks cannot change a party's currency later
 */
export async function qboPartyCurrency(
  source: QboLedgerSource,
  currencyCode: string | null | undefined
): Promise<Qbo.Ref | undefined> {
  return qboPartyCurrencyRef(
    await loadQboLedgerProfile(source, currencyCode),
    currencyCode
  );
}

/**
 * Structured NAME_TOO_LONG failure (Warning — user-fixable by shortening
 * the name in Carbon; no silent truncation).
 */
export function qboNameTooLongError(args: {
  entityLabel: string;
  name: string;
}): JournalEntrySyncError {
  return new JournalEntrySyncError({
    errorCode: "NAME_TOO_LONG",
    message: `The ${args.entityLabel} name is ${args.name.length} characters; QuickBooks Online caps names at ${QBO_NAME_MAX_LENGTH}. Shorten the name in Carbon, then retry.`,
    warning: true,
    metadata: {
      entityLabel: args.entityLabel,
      name: args.name,
      maxLength: QBO_NAME_MAX_LENGTH
    }
  });
}

/** How many of the matching Carbon records a warning names. */
const AMBIGUOUS_MATCHES_NAMED = 5;

/**
 * Structured PARTY_MATCH_AMBIGUOUS failure (Warning): a pulled customer or
 * vendor with no link matches several Carbon records, so none is linked and
 * none is created. User-fixable by leaving one record with the exact name (or
 * the email), then Retry.
 */
export function partyMatchAmbiguousError(args: {
  table: "customer" | "supplier";
  entityType: "customer" | "vendor";
  name: string;
  email?: string | null;
  by: "name" | "email";
  matches: { id: string; name: string }[];
}): JournalEntrySyncError {
  const named = args.matches
    .slice(0, AMBIGUOUS_MATCHES_NAMED)
    .map((match) => `"${match.name}"`)
    .join(", ");
  const more =
    args.matches.length > AMBIGUOUS_MATCHES_NAMED
      ? ` and ${args.matches.length - AMBIGUOUS_MATCHES_NAMED} more`
      : "";
  const fix =
    args.by === "name"
      ? `Give one of them the exact name "${args.name}"`
      : `Leave the email ${args.email?.trim()} on only one of them`;
  return new JournalEntrySyncError({
    errorCode: "PARTY_MATCH_AMBIGUOUS",
    message: `QuickBooks Online ${args.entityType} "${args.name}" matches ${args.matches.length} Carbon ${args.table === "customer" ? "customers" : "suppliers"} by ${args.by}: ${named}${more}. Nothing was linked or created. ${fix}, then retry.`,
    warning: true,
    metadata: {
      name: args.name,
      matchedBy: args.by,
      matchedIds: args.matches.map((match) => match.id)
    }
  });
}

/**
 * Convert QBO's Duplicate Name Exists fault (Intuit code 6240 — QBO
 * customers, vendors and employees share one name namespace) into the
 * structured NAME_EXISTS Warning. Returns null for any other error.
 */
export function toQboNameExistsError(
  error: unknown,
  args: { entityLabel: string; name: string }
): JournalEntrySyncError | null {
  if (!isQboDuplicateNameError(error)) return null;

  return new JournalEntrySyncError({
    errorCode: "NAME_EXISTS",
    message: `QuickBooks Online already has an entity named "${args.name}" — QBO customers, vendors and employees share one name namespace. Rename the ${args.entityLabel} in Carbon or the conflicting entity in QuickBooks Online, then retry.`,
    warning: true,
    metadata: {
      entityLabel: args.entityLabel,
      name: args.name,
      qboFaultCode: QBO_FAULT_CODES.DUPLICATE_NAME_EXISTS
    }
  });
}

/**
 * Read-modify-write with QBO's optimistic concurrency: fetch the current
 * SyncToken, send the update, and on a Stale Object fault (5010) refetch
 * the token and retry EXACTLY once — a second stale fault propagates (the
 * operation lands Failed).
 *
 * @throws the REMOTE_NOT_FOUND failure when QuickBooks returns no record
 */
export async function updateWithSyncTokenRetry<
  T,
  TCurrent extends { SyncToken: string } = { SyncToken: string }
>(args: {
  entityLabel: string;
  remoteId: string;
  fetchCurrent: () => Promise<TCurrent | null>;
  /** Takes the record `fetchCurrent` read, for an update built from it. */
  update: (syncToken: string, current: TCurrent) => Promise<T>;
  isStaleTokenError?: (error: unknown) => boolean;
}): Promise<T> {
  const isStale = args.isStaleTokenError ?? isQboStaleObjectError;

  const current = await args.fetchCurrent();
  if (!current) {
    throw new JournalEntrySyncError({
      errorCode: "REMOTE_NOT_FOUND",
      warning: false,
      message: `Cannot update ${args.entityLabel} ${args.remoteId}: entity not found in QuickBooks Online`
    });
  }

  try {
    return await args.update(current.SyncToken, current);
  } catch (error) {
    if (!isStale(error)) throw error;

    const refetched = await args.fetchCurrent();
    if (!refetched) throw error;

    return args.update(refetched.SyncToken, refetched);
  }
}

/**
 * Carbon account.id → QBO AccountRef from the account-mapping rows
 * (entityType "account", integration "quickbooks"). QBO refs point at the
 * account Id, so the mapping's externalId is the ref value; the stored
 * externalName is display-only. Same resolution path the journal syncer
 * uses — QBO just needs the id where Xero needs the code.
 */
export async function loadQboAccountRefsById(
  database: Kysely<KyselyDatabase>,
  args: { companyId: string; integration: string }
): Promise<Map<string, Qbo.Ref>> {
  const mappings = await getAccountMappings(database, {
    companyId: args.companyId,
    integration: args.integration
  });

  if (mappings.error) {
    throw new Error(`Failed to load account mappings: ${mappings.error}`);
  }

  const refsById = new Map<string, Qbo.Ref>();
  for (const mapping of mappings.data ?? []) {
    if (mapping.externalId) {
      refsById.set(mapping.accountId, {
        value: mapping.externalId,
        name: mapping.externalName ?? undefined
      });
    }
  }
  return refsById;
}

/**
 * A Carbon account's name and number, read only from the company's own group:
 * account ids alone do not say which company an account belongs to.
 */
export function findCompanyAccount(
  database: Kysely<KyselyDatabase>,
  args: { companyId: string; accountId: string }
) {
  return database
    .selectFrom("account")
    .innerJoin("company", "company.companyGroupId", "account.companyGroupId")
    .select(["account.name", "account.number"])
    .where("account.id", "=", args.accountId)
    .where("company.id", "=", args.companyId)
    .executeTakeFirst();
}

/** Line input shared by Bill and PurchaseOrder expense-line building. */
export type QboExpenseLineInput = {
  itemId?: string | null;
  accountId?: string | null;
  description?: string | null;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
};

/**
 * Build QBO expense-style lines (Bill / PurchaseOrder): item lines carry
 * ItemBasedExpenseLineDetail (ItemRef = the item's QBO id, resolved via
 * ensureDependencySynced before mapping), non-item lines carry
 * AccountBasedExpenseLineDetail with the mapped account. Pure — exported
 * for tests. Throws a plain Error (Failed, not Warning) when a non-item
 * line has no account or the account has no QBO mapping.
 */
export function buildQboExpenseLines(args: {
  lines: readonly QboExpenseLineInput[];
  itemRemoteIds: ReadonlyMap<string, string>;
  accountRefsById: ReadonlyMap<string, Qbo.Ref>;
  documentLabel: string;
}): Array<Omit<Qbo.ExpenseLine, "Id">> {
  return args.lines.map((line) => {
    const base = {
      Description: line.description ?? undefined,
      Amount: roundCurrency(line.totalAmount)
    };

    if (line.itemId) {
      const remoteItemId = args.itemRemoteIds.get(line.itemId);
      if (!remoteItemId) {
        throw new Error(
          `Cannot sync ${args.documentLabel}: item ${line.itemId} has not been synced to QuickBooks Online`
        );
      }
      return {
        ...base,
        DetailType: "ItemBasedExpenseLineDetail",
        ItemBasedExpenseLineDetail: {
          ItemRef: { value: remoteItemId },
          Qty: line.quantity,
          UnitPrice: line.unitPrice
        }
      };
    }

    if (!line.accountId) {
      throw new Error(
        `Cannot sync ${args.documentLabel}: a line has neither an item nor a G/L account`
      );
    }

    const accountRef = args.accountRefsById.get(line.accountId);
    if (!accountRef) {
      throw new Error(
        `Cannot sync ${args.documentLabel}: account ${line.accountId} has no QuickBooks Online account mapping. Map it on the integration settings page, then retry.`
      );
    }

    return {
      ...base,
      DetailType: "AccountBasedExpenseLineDetail",
      AccountBasedExpenseLineDetail: { AccountRef: accountRef }
    };
  });
}

/** Put a tax code on an expense-style line, whichever detail it carries. */
export function withQboExpenseTaxCode(
  line: Omit<Qbo.ExpenseLine, "Id">,
  taxCodeRef: Qbo.Ref
): Omit<Qbo.ExpenseLine, "Id"> {
  if (line.ItemBasedExpenseLineDetail) {
    return {
      ...line,
      ItemBasedExpenseLineDetail: {
        ...line.ItemBasedExpenseLineDetail,
        TaxCodeRef: taxCodeRef
      }
    };
  }
  if (line.AccountBasedExpenseLineDetail) {
    return {
      ...line,
      AccountBasedExpenseLineDetail: {
        ...line.AccountBasedExpenseLineDetail,
        TaxCodeRef: taxCodeRef
      }
    };
  }
  return line;
}

/**
 * Base class for the QBO master-data syncers (customer, vendor, item).
 *
 * Reimplements the push workflow with the SAME behavior as
 * BaseEntitySyncer.pushToAccounting (mapping check, shouldSync gate,
 * lastSyncedAt fast bailout, map → upsert → link) so that a thrown
 * JournalEntrySyncError reaches the caller as the structured failure object
 * on `SyncResult.error` — the base catch flattens every throw to a string,
 * which would lose errorCode/warning/metadata. The jobs drain detects the
 * envelope generically (isJournalEntrySyncFailure) and records Warning
 * operations for NAME_EXISTS / NAME_TOO_LONG. Everything that is not a
 * structured failure behaves exactly like the base workflow.
 *
 * Also centralizes the Xero-pattern mapping bookkeeping: `Id` is the
 * externalId, `SyncToken` goes into mapping metadata, and
 * `MetaData.LastUpdatedTime` fills `remoteUpdatedAt`.
 */
export abstract class QboEntitySyncer<
  TLocal,
  TRemote extends QboEntityFields
> extends BaseEntitySyncer<TLocal, TRemote, QboWriteOmit> {
  /**
   * SyncToken/LastUpdatedTime observed per remote id (from reads and write
   * responses), flushed into the mapping row by linkEntities. Bounded by
   * the drain's claim size — a syncer instance is short-lived.
   */
  private seenRemoteMeta = new Map<
    string,
    { syncToken?: string; lastUpdatedTime?: string }
  >();

  protected get qboProvider(): QboProvider {
    return this.provider as QboProvider;
  }

  /** Record a remote entity's concurrency metadata for the next linkEntities. */
  protected rememberRemoteEntity(
    remote: QboEntityFields | null | undefined
  ): void {
    if (!remote?.Id) return;
    this.seenRemoteMeta.set(remote.Id, {
      syncToken: remote.SyncToken,
      lastUpdatedTime: remote.MetaData?.LastUpdatedTime
    });
  }

  private postingSyncSettings?: Promise<PostingSyncSettings>;

  /** Inside a transaction, read on it: the pool may have no other connection. */
  private getPostingSyncSettings(
    db: Kysely<KyselyDatabase> | KyselyTx
  ): Promise<PostingSyncSettings> {
    this.postingSyncSettings ??= db
      .selectFrom("companyIntegration")
      .select("metadata")
      .where("id", "=", this.provider.id)
      .where("companyId", "=", this.companyId)
      .executeTakeFirst()
      .then((row) => resolvePostingSyncSettings(row?.metadata));
    return this.postingSyncSettings;
  }

  /**
   * The Carbon customer or supplier a pulled record with no link stands for:
   * by name, then, where the company chose it, by email. Null when none does.
   *
   * @throws the PARTY_MATCH_AMBIGUOUS Warning when several do: a new record
   * would be a near-duplicate of each.
   */
  protected async findUnlinkedParty(
    tx: KyselyTx,
    party: {
      table: "customer" | "supplier";
      entityType: "customer" | "vendor";
      name: string;
      email?: string | null;
    }
  ): Promise<string | null> {
    const search = {
      table: party.table,
      entityType: party.entityType,
      integration: this.provider.id,
      companyId: this.companyId
    };
    const byName = await findUnlinkedPartiesByName(tx, {
      ...search,
      name: party.name
    });
    if (byName.length > 0) {
      const picked = pickPartyByName(party.name, byName);
      if (picked) return picked;
      throw partyMatchAmbiguousError({ ...party, by: "name", matches: byName });
    }
    if (!party.email?.trim()) return null;
    if (!(await this.getPostingSyncSettings(tx)).matchPartiesByEmail)
      return null;
    const byEmail = await findUnlinkedPartiesByEmail(tx, {
      ...search,
      email: party.email
    });
    if (byEmail.length > 1) {
      throw partyMatchAmbiguousError({
        ...party,
        by: "email",
        matches: byEmail
      });
    }
    return byEmail[0]?.id ?? null;
  }

  /**
   * The update to send, with QuickBooks' own name where the company keeps it
   * (`keepPartyNames`) and only capitals or spaces differ.
   */
  protected async withPartyName<T extends { DisplayName?: string }>(
    payload: T,
    current: { DisplayName?: string } | null
  ): Promise<T> {
    if (
      !current?.DisplayName ||
      current.DisplayName === payload.DisplayName ||
      normalizePartyName(current.DisplayName) !==
        normalizePartyName(payload.DisplayName ?? "")
    ) {
      return payload;
    }
    return (await this.getPostingSyncSettings(this.database)).keepPartyNames
      ? { ...payload, DisplayName: current.DisplayName }
      : payload;
  }

  protected getRemoteUpdatedAt(remote: TRemote): Date | null {
    return parseQboDate(remote.MetaData?.LastUpdatedTime);
  }

  protected override async linkEntities(
    tx: KyselyTx,
    localId: string,
    remoteId: string,
    remoteUpdatedAt?: Date,
    lastSyncedAt?: string
  ): Promise<void> {
    const seen = this.seenRemoteMeta.get(remoteId);
    const effectiveUpdatedAt =
      remoteUpdatedAt ?? parseQboDate(seen?.lastUpdatedTime) ?? undefined;

    const txMappingService = createMappingService(tx, this.companyId);
    await txMappingService.link(
      this.entityType,
      localId,
      this.provider.id,
      remoteId,
      {
        remoteUpdatedAt: effectiveUpdatedAt,
        lastSyncedAt,
        ...(seen?.syncToken !== undefined
          ? { metadata: { syncToken: seen.syncToken } }
          : {})
      }
    );
  }

  /**
   * QBO has no bulk upsert endpoint for these entities — batch writes are
   * sequential single upserts (same per-entity SyncToken handling).
   */
  protected async upsertRemoteBatch(
    data: Array<{ localId: string; payload: Omit<TRemote, QboWriteOmit> }>
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    for (const { localId, payload } of data) {
      result.set(localId, await this.upsertRemote(payload, localId));
    }
    return result;
  }

  /**
   * Base push workflow, verbatim in behavior, plus: a thrown
   * JournalEntrySyncError returns its structured failure on
   * `SyncResult.error` instead of a flattened string.
   */
  override async pushToAccounting(entityId: string): Promise<SyncResult> {
    if (!this.config.enabled) {
      return {
        status: "skipped",
        action: "none",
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
          localId: entityId,
          error: `Entity ${entityId} not found in Carbon`
        };
      }

      // 3. Optional business-logic gate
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

      // 4. Fast bailout: already synced and local unchanged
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
      const remoteId = await this.upsertRemote(remotePayload, entityId);

      // 6. Update mapping
      await withTriggersDisabled(this.database, async (tx) => {
        await this.linkEntities(
          tx,
          entityId,
          remoteId,
          undefined,
          getPushedVersion(localEntity)
        );
      });

      logger.info("Sync push succeeded", {
        direction: "PUSH",
        entity: this.entityType,
        localId: entityId,
        remoteId,
        status: "success"
      });

      return {
        status: "success",
        action: existingMapping ? "updated" : "created",
        localId: entityId,
        remoteId
      };
    } catch (err) {
      if (stopsBatch(err)) throw err;
      if (err instanceof JournalEntrySyncError) {
        logger.error("Structured push failure", {
          syncer: this.constructor.name,
          entityId,
          ...err.failure
        });
        return {
          status: "error",
          action: "none",
          localId: entityId,
          error: err.failure
        };
      }

      // Throttled: the drain retries it later instead of failing it.
      if (stopsBatch(err)) throw err;
      logger.error("Push failed", {
        syncer: this.constructor.name,
        entityId,
        error: err
      });
      return {
        status: "error",
        action: "none",
        localId: entityId,
        error: toSyncResultError(err)
      };
    }
  }

  /**
   * Batch push composes the overridden single push so the structured
   * failures survive the drain's batch path too (the base batch loop
   * flattens errors to strings). Master-data operations arrive in
   * claim-sized batches, so a sequential loop costs nothing — and QBO has
   * no bulk endpoint to lose.
   */
  override async pushBatchToAccounting(
    entityIds: string[]
  ): Promise<BatchSyncResult> {
    return this.pushEach(entityIds);
  }
}

/** A document's total in its own currency, and that currency's decimal places. */
export type QboDocumentTotal = { amount: number; decimalPlaces: number };

/**
 * The QuickBooks document Carbon should write to under the number it sends.
 * One for the same party and total is the same document (booked by hand
 * before go-live, or made by a push whose response was lost): Carbon links
 * and updates it. The same party at another total, or several matches, is
 * ambiguous and refuses: linking could overwrite an unrelated document and
 * creating could book it twice. The number used only by other parties is
 * normal overlap between two numbering schemes: create. `total` is in the
 * document's currency, as QuickBooks' `TotalAmt` is, and both are compared at
 * that currency's `decimalPlaces`.
 */
export function pickDocumentCounterpart(args: {
  label: "invoice" | "bill";
  docNumber: string;
  partyRemoteId: string;
  total: number;
  decimalPlaces: number;
  candidates: Array<{
    Id: string;
    TotalAmt?: number;
    CustomerRef?: { value: string };
    VendorRef?: { value: string };
  }>;
}): { link: string } | { conflict: JournalEntrySyncError } | null {
  const sameParty = args.candidates.filter(
    (candidate) =>
      (candidate.CustomerRef ?? candidate.VendorRef)?.value ===
      args.partyRemoteId
  );
  if (sameParty.length === 0) return null;
  const sameTotal = sameParty.filter(
    (candidate) =>
      round(candidate.TotalAmt ?? Number.NaN, args.decimalPlaces) ===
      round(args.total, args.decimalPlaces)
  );
  if (sameParty.length === 1 && sameTotal.length === 1) {
    return { link: sameTotal[0]!.Id };
  }
  return {
    conflict: new JournalEntrySyncError({
      errorCode: "DOCUMENT_NUMBER_CONFLICT",
      warning: true,
      message:
        sameParty.length > 1
          ? `QuickBooks Online has ${sameParty.length} ${args.label}s numbered ${args.docNumber} for this party: remove the extra ones there, then retry`
          : `QuickBooks Online already has ${args.label} ${args.docNumber} for this party at ${sameParty[0]!.TotalAmt}, not ${args.total}: if it is this ${args.label}, correct it there; if not, renumber one of them; then retry`,
      metadata: {
        docNumber: args.docNumber,
        remoteIds: sameParty.map((candidate) => candidate.Id)
      }
    })
  };
}

/**
 * Why a posted invoice or bill is not sent: without lines it books nothing.
 * Null when it has lines.
 */
export function emptyDocumentSkip(args: {
  label: "invoice" | "bill";
  number: string;
  lineCount: number;
}): string | null {
  return args.lineCount === 0
    ? `The ${args.label} ${args.number} has no lines, so there is nothing to send`
    : null;
}
