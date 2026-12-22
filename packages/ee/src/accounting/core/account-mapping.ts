// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase, KyselyTx } from "@carbon/database/client";
import { sql } from "kysely";
import type z from "zod";
import type { EffectivePostingSyncSettings } from "../../sync/delegation";
import { createMappingService } from "./external-mapping";
import type { PostingSyncFamily } from "./go-live-hold";
import {
  JOURNAL_ENTRY_SOURCE_TYPES,
  type JournalEntrySourceType,
  POSTING_POLICY,
  type ProviderChartAccountSchema,
  type UpsertAccountMappingSchema
} from "./models";

/**
 * Account-mapping service: thin wrappers over
 * ExternalIntegrationMappingService with entityType = "account", linking
 * Carbon GL accounts to the provider's chart of accounts.
 *
 * The Carbon side of a mapping is always account.id — never the account
 * number. account.number is only ever compared against the provider-side
 * code in matchAccountsByCode (external-code matching is the documented
 * legitimate use of numbers).
 */

export const ACCOUNT_MAPPING_ENTITY_TYPE = "account";

export type ProviderChartAccount = z.infer<typeof ProviderChartAccountSchema>;
export type UpsertAccountMappingInput = z.infer<
  typeof UpsertAccountMappingSchema
>;

type Db = Kysely<KyselyDatabase> | KyselyTx;

/**
 * An account mapping row joined with the Carbon account for display.
 * accountNumber/accountName are null when the mapped account no longer
 * exists (or has no number).
 */
export interface AccountMapping {
  id: string;
  accountId: string;
  accountNumber: string | null;
  accountName: string | null;
  externalId: string | null;
  externalCode: string | null;
  externalName: string | null;
  lastSyncedAt: string | null;
  metadata: Record<string, unknown> | null;
}

/**
 * A Carbon account sync needs (`loadRequiredMappingAccountIds`) that has no
 * mapping for the integration yet.
 */
export interface UnmappedPostingAccount {
  id: string;
  number: string | null;
  name: string;
}

/**
 * A leaf Carbon account offered for mapping in the full chart-of-accounts
 * view — every postable account, not just the accountDefault (required) set,
 * so a user can map an arbitrary account (e.g. an Expense account charged on a
 * PO G/L-account line) before or after it blocks a sync. class/accountType are
 * carried for grouping the list in the UI.
 */
export interface MappableChartAccount {
  id: string;
  number: string | null;
  name: string;
  class: string | null;
  accountType: string | null;
}

/**
 * A proposed (not written) match between a Carbon account and a provider
 * account. The UI confirms proposals and calls upsertAccountMappings.
 */
export interface AccountMatchProposal {
  accountId: string;
  accountNumber: string | null;
  accountName: string;
  externalId: string;
  externalCode: string;
  externalName: string | null;
}

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function getCompanyGroupId(
  db: Db,
  companyId: string
): Promise<string | null> {
  const company = await db
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", companyId)
    .executeTakeFirst();

  return company?.companyGroupId ?? null;
}

/**
 * Compile-time totality guard for collectAccountDefaultAccountIds: every
 * column of the generated accountDefault Row type except the two
 * non-account columns must match the /Account(Id)?$/ suffix the collector
 * relies on. A future default-account column named differently fails
 * typecheck here instead of silently escaping the required mapping set.
 * (Spec Appendix: .ai/specs/2026-08-02-accounting-sync-engine-v3.md.)
 */
type AccountDefaultRow = Database["public"]["Tables"]["accountDefault"]["Row"];
type AccountDefaultNonAccountColumns = "companyId" | "updatedBy";
type AccountDefaultAccountColumns = Exclude<
  keyof AccountDefaultRow,
  AccountDefaultNonAccountColumns
>;
type AssertAccountSuffix<T extends `${string}Account` | `${string}AccountId`> =
  T;
type _accountDefaultColumnsAllMatchCollectorPattern =
  AssertAccountSuffix<AccountDefaultAccountColumns>;

/** What sends an account to the provider: a document family or a journal type. */
export type PostingUse = PostingSyncFamily | JournalEntrySourceType;

/**
 * The document families and journal types an integration sends. A family
 * another system posts still counts while its documents send the difference.
 */
export function enabledPostingUses(
  settings: EffectivePostingSyncSettings
): ReadonlySet<PostingUse> {
  const families = Object.entries(settings.families) as [
    PostingSyncFamily,
    string
  ][];
  return new Set<PostingUse>([
    ...families
      .filter(
        ([family, mode]) =>
          mode !== "none" || settings.adjustedFamilies?.includes(family)
      )
      .map(([family]) => family),
    ...JOURNAL_ENTRY_SOURCE_TYPES.filter((sourceType) => {
      const policy = POSTING_POLICY[sourceType];
      return (
        policy.representation === "journal" &&
        policy.syncable !== false &&
        (policy.defaultEnabled || settings.sourceTypes[sourceType].enabled)
      );
    })
  ]);
}

const CUSTOMER_DOCUMENTS = ["ar", "creditMemo"] as const;
const SUPPLIER_DOCUMENTS = ["ap", "supplierCredit"] as const;
const LEASE_JOURNALS = ["Lease", "Lease Run"] as const;

/**
 * The default accounts only some families or journal types post to. An account
 * not listed is always required, so a new default is asked for until somebody
 * decides who posts it; one posted by a type left out here parks that type's
 * first journal, which names it. Empty: no synced journal posts it.
 */
const DEFAULT_ACCOUNT_USES: Partial<
  Record<AccountDefaultAccountColumns, readonly PostingUse[]>
> = {
  receivablesAccount: CUSTOMER_DOCUMENTS,
  intercompanyReceivablesAccount: CUSTOMER_DOCUMENTS,
  prepaymentAccount: CUSTOMER_DOCUMENTS,
  taxReceivedAccount: CUSTOMER_DOCUMENTS,
  salesDiscountAccount: CUSTOMER_DOCUMENTS,
  salesReturnsAccount: CUSTOMER_DOCUMENTS,
  salesShippingRevenueAccount: CUSTOMER_DOCUMENTS,
  customerPaymentDiscountAccount: CUSTOMER_DOCUMENTS,
  customerWriteOffAccount: CUSTOMER_DOCUMENTS,
  // The processor fee withheld from a customer's card payment.
  serviceChargeAccount: CUSTOMER_DOCUMENTS,
  deferredRevenueAccount: [...CUSTOMER_DOCUMENTS, "Revenue Recognition"],
  contractAssetAccount: [...CUSTOMER_DOCUMENTS, "Revenue Recognition"],
  serviceRevenueAccount: [...CUSTOMER_DOCUMENTS, "Revenue Recognition"],
  rentalIncomeAccount: [...CUSTOMER_DOCUMENTS, "Revenue Recognition"],
  netInvestmentInLeasesAccount: [
    ...CUSTOMER_DOCUMENTS,
    ...LEASE_JOURNALS,
    "Revenue Recognition"
  ],
  leaseRevenueAccount: [...CUSTOMER_DOCUMENTS, ...LEASE_JOURNALS],
  leaseInterestIncomeAccount: [...LEASE_JOURNALS, "Revenue Recognition"],
  contractLossProvisionAccount: ["Revenue Recognition"],

  payablesAccount: [...SUPPLIER_DOCUMENTS, "Project Expense"],
  employeeReimbursementsPayableAccount: [
    ...SUPPLIER_DOCUMENTS,
    "Project Expense"
  ],
  intercompanyPayablesAccount: SUPPLIER_DOCUMENTS,
  supplierPrepaymentAccount: SUPPLIER_DOCUMENTS,
  taxPaidAccount: SUPPLIER_DOCUMENTS,
  reverseChargeSalesTaxPayableAccount: SUPPLIER_DOCUMENTS,
  purchaseVarianceAccount: SUPPLIER_DOCUMENTS,
  supplierPaymentDiscountAccount: SUPPLIER_DOCUMENTS,
  supplierWriteOffAccount: SUPPLIER_DOCUMENTS,
  leaseLiabilityAccount: [...SUPPLIER_DOCUMENTS, ...LEASE_JOURNALS],
  operatingLeaseExpenseAccount: [...SUPPLIER_DOCUMENTS, ...LEASE_JOURNALS],
  variableLeaseExpenseAccount: [...SUPPLIER_DOCUMENTS, ...LEASE_JOURNALS],
  rightOfUseAssetAccount: LEASE_JOURNALS,
  accumulatedRightOfUseAmortizationAccount: LEASE_JOURNALS,
  rightOfUseAmortizationExpenseAccount: LEASE_JOURNALS,
  leaseInterestExpenseAccount: LEASE_JOURNALS,

  bankForeignCurrencyAccount: [],
  bankLocalCurrencyAccount: [],
  currencyTranslationAccount: [],
  interestAccount: [],
  laborAndMachineVarianceAccount: [],
  lotSizeVarianceAccount: [],
  migrationClearingAccount: [],
  overheadVarianceAccount: [],
  subcontractingVarianceAccount: []
};

/**
 * The distinct accounts of an accountDefault row that `uses` can post to
 * (`DEFAULT_ACCOUNT_USES`). Every account reference lives in a column ending
 * in "Account" (or "AccountId" for the deferred-tax pair) and stores an
 * account.id.
 */
export function collectAccountDefaultAccountIds(
  row: Record<string, unknown> | null | undefined,
  uses: ReadonlySet<PostingUse>
): string[] {
  if (!row) return [];

  const ids = new Set<string>();
  for (const [column, value] of Object.entries(row)) {
    if (!/Account(Id)?$/.test(column)) continue;
    const postedBy =
      DEFAULT_ACCOUNT_USES[column as AccountDefaultAccountColumns];
    if (postedBy && !postedBy.some((use) => uses.has(use))) continue;
    if (typeof value === "string" && value.length > 0) ids.add(value);
  }

  return [...ids];
}

/**
 * Shape the display-only provider fields into mapping metadata. Returns
 * undefined when neither field is provided so the mapping stores null.
 */
export function buildAccountMappingMetadata(args: {
  externalCode?: string;
  externalName?: string;
}): Record<string, unknown> | undefined {
  const metadata: Record<string, unknown> = {};
  if (args.externalCode) metadata.externalCode = args.externalCode;
  if (args.externalName) metadata.externalName = args.externalName;

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

/**
 * Safely read the display fields back out of stored mapping metadata.
 */
export function getAccountMappingDisplayMetadata(metadata: unknown): {
  externalCode: string | null;
  externalName: string | null;
} {
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    Array.isArray(metadata)
  ) {
    return { externalCode: null, externalName: null };
  }

  const { externalCode, externalName } = metadata as Record<string, unknown>;
  return {
    externalCode: typeof externalCode === "string" ? externalCode : null,
    externalName: typeof externalName === "string" ? externalName : null
  };
}

/**
 * Propose matches where Carbon account.number equals the provider account
 * code exactly (no trimming, no case folding). Ambiguous candidates are
 * skipped: duplicate Carbon numbers, duplicate provider codes, accounts
 * already mapped, and provider accounts already used by a mapping.
 */
export function proposeAccountMatchesByCode(args: {
  accounts: Array<{ id: string; number: string | null; name: string }>;
  providerAccounts: ProviderChartAccount[];
  mappedAccountIds?: Iterable<string>;
  mappedExternalIds?: Iterable<string>;
}): AccountMatchProposal[] {
  const mappedAccountIds = new Set(args.mappedAccountIds ?? []);
  const mappedExternalIds = new Set(args.mappedExternalIds ?? []);

  const providerByCode = new Map<string, ProviderChartAccount>();
  const ambiguousCodes = new Set<string>();
  for (const providerAccount of args.providerAccounts) {
    const code = providerAccount.code;
    if (!code) continue;
    if (providerByCode.has(code)) {
      ambiguousCodes.add(code);
      continue;
    }
    providerByCode.set(code, providerAccount);
  }

  const numberCounts = new Map<string, number>();
  for (const account of args.accounts) {
    if (!account.number) continue;
    numberCounts.set(
      account.number,
      (numberCounts.get(account.number) ?? 0) + 1
    );
  }

  const proposals: AccountMatchProposal[] = [];
  for (const account of args.accounts) {
    if (!account.number) continue;
    if (mappedAccountIds.has(account.id)) continue;
    if ((numberCounts.get(account.number) ?? 0) > 1) continue;
    if (ambiguousCodes.has(account.number)) continue;

    const providerAccount = providerByCode.get(account.number);
    if (!providerAccount) continue;
    if (mappedExternalIds.has(providerAccount.id)) continue;

    proposals.push({
      accountId: account.id,
      accountNumber: account.number,
      accountName: account.name,
      externalId: providerAccount.id,
      externalCode: providerAccount.code ?? account.number,
      externalName: providerAccount.name ?? null
    });
  }

  return proposals;
}

/**
 * The account types where a provider's only account of the type is where the
 * money belongs. A lone "Other Current Asset" or "Fixed Asset" account says
 * nothing: those types hold unrelated balances.
 */
const TYPES_WITH_ONE_PLACE: ReadonlySet<string> = new Set([
  "Bank",
  "Credit Card",
  "Accounts Receivable",
  "Accounts Payable",
  "Income",
  "Cost of Goods Sold",
  "Expense",
  "Other Income",
  "Other Expense"
]);

/**
 * Propose the provider's account for each Carbon account whose type only one
 * provider account has. Several Carbon accounts may share that one account.
 * A provider whose chart carries no types proposes nothing. The UI confirms
 * each proposal; nothing is written here.
 */
export function proposeAccountMatchesByType(args: {
  accounts: Pick<
    MappableChartAccount,
    "id" | "number" | "name" | "accountType"
  >[];
  providerAccounts: ProviderChartAccount[];
}): AccountMatchProposal[] {
  const onlyAccountOfType = new Map<string, ProviderChartAccount | null>();
  for (const account of args.providerAccounts) {
    if (!account.accountType) continue;
    onlyAccountOfType.set(
      account.accountType,
      onlyAccountOfType.has(account.accountType) ? null : account
    );
  }

  return args.accounts.flatMap((account) => {
    const type = account.accountType;
    if (!type || !TYPES_WITH_ONE_PLACE.has(type)) return [];
    const match = onlyAccountOfType.get(type);
    if (!match) return [];
    return [
      {
        accountId: account.id,
        accountNumber: account.number,
        accountName: account.name,
        externalId: match.id,
        externalCode: match.code ?? "",
        externalName: match.name ?? null
      }
    ];
  });
}

/**
 * Get all account mappings for an integration, joined with the Carbon
 * account (id, number, name) for display, ordered by account number.
 */
export async function getAccountMappings(
  db: Db,
  args: { companyId: string; integration: string }
): Promise<{ data: AccountMapping[] | null; error: string | null }> {
  try {
    const rows = await db
      .selectFrom("externalIntegrationMapping as m")
      .leftJoin("account as a", "a.id", "m.entityId")
      .select([
        "m.id",
        "m.entityId as accountId",
        "m.externalId",
        "m.metadata",
        "m.lastSyncedAt",
        "a.number as accountNumber",
        "a.name as accountName"
      ])
      .where("m.entityType", "=", ACCOUNT_MAPPING_ENTITY_TYPE)
      .where("m.integration", "=", args.integration)
      .where("m.companyId", "=", args.companyId)
      .orderBy("accountNumber", "asc")
      .execute();

    const data = rows.map((row) => {
      const display = getAccountMappingDisplayMetadata(row.metadata);
      return {
        id: row.id,
        accountId: row.accountId,
        accountNumber: row.accountNumber ?? null,
        accountName: row.accountName ?? null,
        externalId: row.externalId ?? null,
        externalCode: display.externalCode,
        externalName: display.externalName,
        lastSyncedAt: (row.lastSyncedAt as string | null) ?? null,
        metadata: (row.metadata as Record<string, unknown> | null) ?? null
      };
    });

    return { data, error: null };
  } catch (err) {
    return { data: null, error: toErrorMessage(err) };
  }
}

/**
 * Carbon account.id → provider account CODE from the account-mapping rows
 * (entityType "account"). Providers that address accounts by code (Xero
 * `AccountCode`, Rillet `account_code`) resolve through the mapping's stored
 * `externalCode`; mappings without a code count as unmapped and are omitted.
 * Shared by the Xero bill/invoice syncers (mirrors the journal syncer's
 * `getAccountCodesById` and Rillet's `loadRilletAccountCodesById`).
 */
export async function loadAccountCodesById(
  db: Db,
  args: { companyId: string; integration: string }
): Promise<Map<string, string>> {
  const mappings = await getAccountMappings(db, {
    companyId: args.companyId,
    integration: args.integration
  });

  if (mappings.error) {
    throw new Error(`Failed to load account mappings: ${mappings.error}`);
  }

  const codesById = new Map<string, string>();
  for (const mapping of mappings.data ?? []) {
    if (mapping.externalCode) {
      codesById.set(mapping.accountId, mapping.externalCode);
    }
  }
  return codesById;
}

/**
 * Upsert account mappings (Carbon account.id → provider account id), all or
 * none. externalCode/externalName go into the mapping metadata for display.
 * Consolidation is a legitimate many-to-one: several Carbon detail accounts
 * may map to a single provider account, so duplicate external ids are
 * allowed. Returns the number of mappings written.
 */
export async function upsertAccountMappings(
  db: Db,
  args: {
    companyId: string;
    integration: string;
    userId: string;
    mappings: Array<
      Pick<
        UpsertAccountMappingInput,
        "accountId" | "externalId" | "externalCode" | "externalName"
      >
    >;
  }
): Promise<{ data: number | null; error: string | null }> {
  if (args.mappings.length === 0) return { data: 0, error: null };

  try {
    // The account ids come from the caller (form fields on the mapping tab),
    // and this Kysely client bypasses RLS. Accounts are company-group scoped:
    // refuse any from outside the caller's group, whose number and name the
    // mapping list would otherwise display.
    const accountIds = [
      ...new Set(args.mappings.map((mapping) => mapping.accountId))
    ];
    const companyGroupId = await getCompanyGroupId(db, args.companyId);
    const accounts = companyGroupId
      ? await db
          .selectFrom("account")
          .select("id")
          .where("id", "in", accountIds)
          .where("companyGroupId", "=", companyGroupId)
          .execute()
      : [];
    const found = new Set(accounts.map((account) => account.id));
    const missing = accountIds.filter((id) => !found.has(id));
    if (missing.length > 0) {
      return { data: null, error: `Account ${missing.join(", ")} not found` };
    }

    await createMappingService(db, args.companyId).linkBatch(
      args.mappings.map((mapping) => ({
        entityType: ACCOUNT_MAPPING_ENTITY_TYPE,
        entityId: mapping.accountId,
        integration: args.integration,
        externalId: mapping.externalId,
        options: {
          metadata: buildAccountMappingMetadata(mapping),
          createdBy: args.userId,
          allowDuplicateExternalId: true
        }
      }))
    );

    return { data: args.mappings.length, error: null };
  } catch (err) {
    return { data: null, error: toErrorMessage(err) };
  }
}

/**
 * Remove an integration's mappings of these Carbon accounts, so they read as
 * unmapped: a record that posts to one stops with a warning until the account
 * is mapped and the record retried.
 *
 * @remarks
 * Each entry names the provider account the mapping was read as, and is
 * removed only while it still holds it. `changed` lists the accounts mapped
 * to another provider account since; an account in neither list was already
 * unmapped.
 */
export async function clearAccountMappings(
  db: Db,
  args: {
    companyId: string;
    integration: string;
    accounts: { accountId: string; externalId: string }[];
  }
): Promise<{
  data: { cleared: string[]; changed: string[] } | null;
  error: string | null;
}> {
  if (args.accounts.length === 0) {
    return { data: { cleared: [], changed: [] }, error: null };
  }

  try {
    const { removed, changed } = await createMappingService(
      db,
      args.companyId
    ).unlinkIfUnchanged(
      ACCOUNT_MAPPING_ENTITY_TYPE,
      args.accounts.map(({ accountId, externalId }) => ({
        entityId: accountId,
        externalId
      })),
      args.integration
    );
    return { data: { cleared: removed, changed }, error: null };
  } catch (err) {
    return { data: null, error: toErrorMessage(err) };
  }
}

/** The document lines that name an account directly, and what sends them.
 *  Purchase orders and card charges go out whatever the families say. */
const ACCOUNT_LINE_TABLES: readonly {
  table: string;
  sentBy?: PostingSyncFamily;
}[] = [
  { table: "purchaseOrderLine" },
  { table: "chargeLine" },
  { table: "purchaseInvoiceLine", sentBy: "ap" },
  { table: "reimbursementLine", sentBy: "ap" }
];

/**
 * The accounts a company must map before an accounting integration may sync:
 * the default accounts its enabled families and journal types post to, and the
 * Expense accounts its document lines already name. Any other account parks
 * the first document or journal that uses it, with a message that names it.
 * The Account Mapping tab badges exactly this set as Required.
 */
export async function loadRequiredMappingAccountIds(
  db: Db,
  args: { companyId: string; uses: ReadonlySet<PostingUse> }
): Promise<string[]> {
  const onLines = ACCOUNT_LINE_TABLES.filter(
    ({ sentBy }) => !sentBy || args.uses.has(sentBy)
  ).map(
    ({ table }) =>
      sql`EXISTS (SELECT 1 FROM ${sql.table(table)} l WHERE l."accountId" = "account"."id" AND l."companyId" = ${args.companyId})`
  );
  const [defaults, expenses] = await Promise.all([
    db
      .selectFrom("accountDefault")
      .selectAll()
      .where("companyId", "=", args.companyId)
      .executeTakeFirst(),
    db
      .selectFrom("account")
      .innerJoin("company", "company.companyGroupId", "account.companyGroupId")
      .select("account.id")
      .where("company.id", "=", args.companyId)
      .where("account.class", "=", "Expense")
      .where(sql<boolean>`(${sql.join(onLines, sql` OR `)})`)
      .execute()
  ]);

  return [
    ...new Set([
      ...collectAccountDefaultAccountIds(
        defaults ? { ...defaults } : null,
        args.uses
      ),
      ...expenses.map((account) => account.id)
    ])
  ];
}

/**
 * Every postable (leaf) Carbon account in the company's chart of accounts —
 * the full mappable set for the account-mapping UI's "All accounts" view: any
 * account a transaction can hit (e.g. an Expense account on a PO G/L-account
 * line) must be mappable. Group headers are excluded.
 */
export async function getFullChartMappableAccounts(
  db: Db,
  args: { companyId: string }
): Promise<{ data: MappableChartAccount[] | null; error: string | null }> {
  try {
    const companyGroupId = await getCompanyGroupId(db, args.companyId);
    if (!companyGroupId) {
      return {
        data: null,
        error: `No company group found for company ${args.companyId}`
      };
    }

    const accounts = await db
      .selectFrom("account")
      .select(["id", "number", "name", "class", "accountType"])
      .where("companyGroupId", "=", companyGroupId)
      .where("isGroup", "=", false)
      .where("active", "=", true)
      .orderBy("number", "asc")
      .execute();

    return {
      data: accounts.map((account) => ({
        id: account.id,
        number: account.number ?? null,
        name: account.name,
        class: (account.class as string | null) ?? null,
        accountType: (account.accountType as string | null) ?? null
      })),
      error: null
    };
  } catch (err) {
    return { data: null, error: toErrorMessage(err) };
  }
}

/**
 * Required accounts in the active chart that have no provider account yet.
 * Turning sync on is refused while any remain.
 */
export function selectUnmappedRequiredAccounts(args: {
  requiredAccountIds: readonly string[];
  chart: MappableChartAccount[];
  mappedAccountIds: Set<string>;
}): UnmappedPostingAccount[] {
  const required = new Set(args.requiredAccountIds);
  return args.chart
    .filter(
      (account) =>
        required.has(account.id) && !args.mappedAccountIds.has(account.id)
    )
    .map(({ id, number, name }) => ({ id, number, name }));
}

export async function getUnmappedRequiredAccounts(
  db: Db,
  args: {
    companyId: string;
    integration: string;
    uses: ReadonlySet<PostingUse>;
  }
): Promise<{ data: UnmappedPostingAccount[] | null; error: string | null }> {
  try {
    const [requiredAccountIds, chart, mappedRows] = await Promise.all([
      loadRequiredMappingAccountIds(db, args),
      getFullChartMappableAccounts(db, { companyId: args.companyId }),
      db
        .selectFrom("externalIntegrationMapping")
        .select("entityId")
        .where("entityType", "=", ACCOUNT_MAPPING_ENTITY_TYPE)
        .where("integration", "=", args.integration)
        .where("companyId", "=", args.companyId)
        .where("externalId", "is not", null)
        .execute()
    ]);
    if (chart.error || !chart.data) {
      return { data: null, error: chart.error ?? "Failed to load accounts" };
    }

    return {
      data: selectUnmappedRequiredAccounts({
        requiredAccountIds,
        chart: chart.data,
        mappedAccountIds: new Set(mappedRows.map((row) => row.entityId))
      }),
      error: null
    };
  } catch (err) {
    return { data: null, error: toErrorMessage(err) };
  }
}

/**
 * Propose (not write) exact matches between Carbon account numbers and the
 * provider's chart-of-accounts codes across the FULL chart of accounts — every
 * active, non-group, numbered account without an existing mapping (widened from
 * the accountDefault-only set so an arbitrary account can be matched too). The
 * proposer already excludes already-mapped Carbon ids and already-used external
 * ids; the UI confirms each proposal and calls upsertAccountMappings.
 */
export async function matchAccountsByCode(
  db: Db,
  args: {
    companyId: string;
    integration: string;
    providerAccounts: ProviderChartAccount[];
  }
): Promise<{ data: AccountMatchProposal[] | null; error: string | null }> {
  try {
    const companyGroupId = await getCompanyGroupId(db, args.companyId);
    if (!companyGroupId) {
      return {
        data: null,
        error: `No company group found for company ${args.companyId}`
      };
    }

    // The full chart of accounts is matchable by code, not just the
    // accountDefault set — so an arbitrary account can be proposed a match too.
    const accounts = await db
      .selectFrom("account")
      .select(["id", "number", "name"])
      .where("companyGroupId", "=", companyGroupId)
      .where("isGroup", "=", false)
      .where("active", "=", true)
      .where("number", "is not", null)
      .execute();

    const mappings = await db
      .selectFrom("externalIntegrationMapping")
      .select(["entityId", "externalId"])
      .where("entityType", "=", ACCOUNT_MAPPING_ENTITY_TYPE)
      .where("integration", "=", args.integration)
      .where("companyId", "=", args.companyId)
      .execute();

    const data = proposeAccountMatchesByCode({
      accounts,
      providerAccounts: args.providerAccounts,
      mappedAccountIds: mappings.map((mapping) => mapping.entityId),
      mappedExternalIds: mappings
        .map((mapping) => mapping.externalId)
        .filter((externalId): externalId is string => externalId !== null)
    });

    return { data, error: null };
  } catch (err) {
    return { data: null, error: toErrorMessage(err) };
  }
}
