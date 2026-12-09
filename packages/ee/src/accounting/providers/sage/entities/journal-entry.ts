// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyTx } from "@carbon/database/client";
import { resolveMemoJournalPartyFromDatabase } from "../../../core/memo-party";
import {
  getPostingSyncSourceTypeSkipReason,
  getZeroJournalSkipReason,
  JournalEntrySyncError,
  type PostingSyncSettings,
  parseJournalEntrySyncEntityId,
  roundCurrency,
  runJournalEntryPreflight,
  toDebitSignedAmount,
  toPostingDateString
} from "../../../core/posting";
import type { Accounting, ShouldSyncContext } from "../../../core/types";
import { parseSageTimestamp, type Sage } from "../models";
import { SageTransactionSyncer } from "./shared";

type SageJournalWire = {
  remote?: Sage.Journal;
  payload?: Sage.JournalPayload;
};

export function getSageLockDate(settings: PostingSyncSettings): string | null {
  return settings.lockDate ? settings.lockDate.slice(0, 10) : null;
}

/**
 * Pure mapper from a Carbon posted journal entry -> Sage `/journals` payload.
 * Balanced unsigned `debit` / `credit` lines addressed by `ledger_account_id`.
 */
export function mapJournalEntryToSageJournal(args: {
  journal: Accounting.JournalEntry;
  accountIdsById: ReadonlyMap<string, string>;
  pushDate: string;
  redatedFromDate?: string;
}): Sage.JournalPayload {
  const { journal } = args;
  const sign = journal.reversal ? -1 : 1;

  const journalLines: Sage.JournalLinePayload[] = journal.lines.map((line) => {
    const ledgerAccountId = line.accountId
      ? args.accountIdsById.get(line.accountId)
      : undefined;
    if (!ledgerAccountId) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        warning: true,
        message: `No Sage ledger account mapped for account ${
          line.accountId ?? "(none)"
        } on journal ${journal.journalEntryId}`,
        metadata: {
          unmappedAccountIds: line.accountId ? [line.accountId] : []
        }
      });
    }

    const signed = sign * line.amount;
    const magnitude = roundCurrency(Math.abs(signed));
    return {
      ledger_account_id: ledgerAccountId,
      debit: signed > 0 ? magnitude : 0,
      credit: signed < 0 ? magnitude : 0,
      details: (
        line.description ??
        journal.description ??
        journal.journalEntryId
      ).slice(0, 255)
    };
  });

  const baseDesc =
    journal.description?.trim() || `Carbon ${journal.journalEntryId}`;
  let description = journal.reversal ? `Reversal of ${baseDesc}` : baseDesc;
  if (args.redatedFromDate) {
    description += ` | original date ${args.redatedFromDate}`;
  }

  return {
    date: args.pushDate,
    reference: journal.reversal
      ? `REV-${journal.journalEntryId}`
      : journal.journalEntryId,
    description: description.slice(0, 255),
    journal_lines: journalLines
  };
}

export class SageJournalEntrySyncer extends SageTransactionSyncer<
  Accounting.JournalEntry,
  SageJournalWire
> {
  protected readonly entityLabel = "Journal entry";

  private controlAccountIdsPromise?: Promise<Set<string>>;

  private getControlAccountIds(): Promise<Set<string>> {
    this.controlAccountIdsPromise ??= this.database
      .selectFrom("accountDefault")
      .select(["receivablesAccount", "payablesAccount"])
      .where("companyId", "=", this.companyId)
      .executeTakeFirst()
      .then(
        (defaults) =>
          new Set(
            [defaults?.receivablesAccount, defaults?.payablesAccount].filter(
              (id): id is string => typeof id === "string" && id.length > 0
            )
          )
      );
    return this.controlAccountIdsPromise;
  }

  protected async fetchLocal(
    entityId: string
  ): Promise<Accounting.JournalEntry | null> {
    const { journalId, reversal } = parseJournalEntrySyncEntityId(entityId);

    const journal = await this.database
      .selectFrom("journal")
      .select([
        "id",
        "companyId",
        "journalEntryId",
        "description",
        "postingDate",
        "status",
        "sourceType",
        "reversalOfId",
        "reversedById",
        "postedAt",
        "createdAt",
        "updatedAt"
      ])
      .where("id", "=", journalId)
      .where("companyId", "=", this.companyId)
      .executeTakeFirst();

    if (!journal) return null;

    const lines = await this.database
      .selectFrom("journalLine")
      .leftJoin("account", "account.id", "journalLine.accountId")
      .select([
        "journalLine.id",
        "journalLine.accountId",
        "journalLine.amount",
        "journalLine.description",
        "account.class as accountClass"
      ])
      .where("journalId", "=", journalId)
      .where("companyId", "=", this.companyId)
      .orderBy("journalLineReference", "asc")
      .execute();

    return {
      id: journal.id,
      companyId: journal.companyId,
      journalEntryId: journal.journalEntryId,
      description: journal.description ?? null,
      postingDate: toPostingDateString(journal.postingDate),
      status: journal.status,
      sourceType: journal.sourceType ?? null,
      reversalOfId: journal.reversalOfId ?? null,
      reversedById: journal.reversedById ?? null,
      reversal,
      lines: lines.map((line) => ({
        id: line.id,
        accountId: line.accountId ?? null,
        amount: toDebitSignedAmount(
          line.accountClass,
          Number(line.amount) || 0
        ),
        description: line.description ?? null
      })),
      updatedAt: journal.updatedAt ?? journal.postedAt ?? journal.createdAt
    };
  }

  protected async fetchLocalBatch(
    ids: string[]
  ): Promise<Map<string, Accounting.JournalEntry>> {
    const result = new Map<string, Accounting.JournalEntry>();
    for (const id of ids) {
      const entry = await this.fetchLocal(id);
      if (entry) result.set(id, entry);
    }
    return result;
  }

  protected async fetchRemote(id: string): Promise<SageJournalWire | null> {
    const remote = await this.sageProvider.getJournal(id);
    return remote ? { remote } : null;
  }

  protected override async shouldSync(
    context: ShouldSyncContext<Accounting.JournalEntry, SageJournalWire>
  ): Promise<boolean | string> {
    if (context.direction === "pull") {
      return "Journal entries are push-only for Sage Accounting";
    }

    const local = context.localEntity;
    if (!local) return "Journal could not be loaded";
    if (!context.isFirstSync) {
      return "Journal already pushed to Sage Accounting (mapping exists)";
    }

    if (local.reversal) {
      if (local.status !== "Reversed") {
        return `Reversal push requires a Reversed journal (current status: ${local.status})`;
      }
      const originalRemoteId = await this.getRemoteId(local.id);
      if (!originalRemoteId) {
        return `Original journal ${local.journalEntryId} was never pushed to Sage; nothing to reverse`;
      }
    } else if (local.status !== "Posted") {
      return `Journal must be Posted before syncing (current status: ${local.status})`;
    }

    const settings = await this.getPostingSyncSettings();
    const memoParty =
      local.sourceType === "Credit Memo" || local.sourceType === "Debit Memo"
        ? await resolveMemoJournalPartyFromDatabase(this.database, {
            companyId: this.companyId,
            journalId: local.id
          })
        : null;

    const sourceTypeSkipReason = getPostingSyncSourceTypeSkipReason(
      local.sourceType,
      settings,
      {
        inventoryAdjustmentEntitySyncEnabled:
          this.provider.getSyncConfig("inventoryAdjustment")?.enabled ?? false,
        memoParty
      }
    );
    if (sourceTypeSkipReason) return sourceTypeSkipReason;

    const zeroSkip = getZeroJournalSkipReason(local);
    if (zeroSkip) return zeroSkip;

    return true;
  }

  protected async mapToRemote(
    local: Accounting.JournalEntry
  ): Promise<SageJournalWire> {
    const [settings, accountIdsById, controlAccountIds] = await Promise.all([
      this.getPostingSyncSettings(),
      this.getAccountIdsById(),
      this.getControlAccountIds()
    ]);

    const preflight = runJournalEntryPreflight({
      journal: local,
      accountCodesById: accountIdsById,
      controlAccountIds,
      lockDate: getSageLockDate(settings),
      settings
    });

    if (preflight.failure) {
      throw new JournalEntrySyncError(preflight.failure);
    }

    return {
      payload: mapJournalEntryToSageJournal({
        journal: local,
        accountIdsById,
        pushDate: preflight.pushDate,
        redatedFromDate: preflight.redatedFromDate
      })
    };
  }

  protected async mapToLocal(): Promise<Partial<Accounting.JournalEntry>> {
    throw new Error("Journal entries are push-only for Sage Accounting");
  }

  protected getRemoteUpdatedAt(wire: SageJournalWire): Date | null {
    return parseSageTimestamp(wire.remote?.updated_at);
  }

  protected async upsertLocal(
    _tx: KyselyTx,
    _data: Partial<Accounting.JournalEntry>,
    _remoteId: string
  ): Promise<string> {
    throw new Error("Journal entries are push-only for Sage Accounting");
  }

  protected async upsertRemote(
    wire: SageJournalWire,
    localId: string
  ): Promise<string> {
    const created = await this.sageProvider.createJournal(
      wire.payload!,
      this.createKey(localId)
    );
    return created.id;
  }
}
