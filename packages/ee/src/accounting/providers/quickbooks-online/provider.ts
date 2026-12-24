// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import { z } from "zod";
import type {
  CounterpartSearchKeys,
  ExternalIdentityKind,
  RemoteCandidate
} from "../../core/counterpart-types";
import {
  type RemoteCreateKey,
  remoteCreateKey,
  replacementCreateKey
} from "../../core/create-key";
import { ProviderID } from "../../core/models";
import type { LedgerProfile } from "../../core/organization-change";
import { JournalEntrySyncError } from "../../core/posting";
import type { TaxDirection, TaxRateOption } from "../../core/tax-mapping";
import {
  parseQboTrialBalance,
  type QboTrialBalanceResponse,
  type RemoteTrialBalanceRow
} from "../../core/trial-balance";
import type {
  AccountingEntityType,
  DimensionTarget,
  GlobalSyncConfig,
  ListChangesResult,
  ProviderCapabilities,
  ProviderChange,
  ProviderConfig,
  ProviderCredentials
} from "../../core/types";
import { BaseProvider } from "../../core/types";
import {
  AccountingApiError,
  type ApiErrorDetails,
  createOAuthClient,
  HTTPClient,
  type HttpResponse
} from "../../core/utils";
import {
  loadQboInvoiceTaxCatalog,
  qboTaxDirections,
  qboTaxOptions
} from "./entities/invoice-tax";
import {
  buildQboPaymentSyncChange,
  getQboPaymentLinkedDocuments
} from "./entities/payment";
import {
  parseQboDate,
  Qbo,
  type QboCreatePayload,
  type QboUpdatePayload
} from "./models";
import { escapeQboQueryValue } from "./query";

const logger = getLogger("ee", "accounting", "quickbooks");

const QBO_PRODUCTION_HOST = "https://quickbooks.api.intuit.com";
const QBO_SANDBOX_HOST = "https://sandbox-quickbooks.api.intuit.com";

/**
 * Intuit's OAuth2 bearer endpoint handles both the authorization-code
 * exchange and the refresh_token grant. It requires
 * `Authorization: Basic base64(clientId:clientSecret)` — which is exactly
 * what `createOAuthClient` sends.
 */
const QBO_TOKEN_URL =
  "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const QBO_AUTHORIZE_URL = "https://appcenter.intuit.com/connect/oauth2";

/** Pinned QBO API minor version — bump deliberately, in one place. */
export const QBO_MINOR_VERSION = "75";

/** QBO's hard upper bound for MAXRESULTS on /query. */
export const QBO_QUERY_MAX_RESULTS = 1000;

/**
 * QBO caps the `requestid` idempotency token at 50 characters. Intuit replays
 * a write's ORIGINAL response for the same `requestid`, which is what makes a
 * retried create safe after a lost response.
 * https://blogs.a.intuit.com/2018/09/10/quickbooks-online-api-best-practices/
 */
export const QBO_REQUEST_ID_MAX_LENGTH = 50;

/**
 * The create key behind a deterministic `?requestid=`: keyed by the CARBON id
 * (never the payload) so a retry after a crash between the remote create and
 * the local mapping write replays the original response instead of minting a
 * second document — the same contract as Rillet's `buildRilletIdempotencyKey`.
 */
export function buildQboRequestId(
  companyId: string,
  operation: string,
  localId: string
): RemoteCreateKey {
  return remoteCreateKey({ companyId, operation, localId });
}

/**
 * How a create behaves on a retried attempt (an earlier attempt of the same
 * record may have reached QuickBooks). `attemptKey` is this attempt's own
 * key; `refresh` sends the current payload over what the create answered
 * with, for a record a person can edit between attempts.
 */
export type QboCreateRetry = { attemptKey: RemoteCreateKey; refresh: boolean };

/** The retry a syncer's create sends: none on a first attempt (`attemptKey` undefined). */
export function qboCreateRetry(
  attemptKey: RemoteCreateKey | undefined,
  { refresh }: { refresh: boolean }
): QboCreateRetry | undefined {
  return attemptKey ? { attemptKey, refresh } : undefined;
}

/** The `requestid` a create key sends: its first 40 hex digits, inside QBO's 50-character cap. */
export function toQboRequestId(key: RemoteCreateKey): string {
  return key.slice(0, 40);
}

/**
 * QBO quotes `ExchangeRate` as HOME currency units per ONE unit of the
 * document currency. Carbon's `exchangeRate` is the INVERSE — document units
 * per base unit (`.claude/rules/numeric-precision.md`). Invert at this
 * boundary and nowhere else.
 */
export function toQboExchangeRate(carbonExchangeRate: number): number {
  if (!Number.isFinite(carbonExchangeRate) || carbonExchangeRate <= 0) {
    throw new Error(
      `Cannot convert exchange rate ${carbonExchangeRate} to QuickBooks Online's home-per-foreign convention: it must be finite and positive`
    );
  }
  return 1 / carbonExchangeRate;
}

/**
 * Dimension slot target ids (stored on
 * settings.postingSync.dimensionSlots[].target): a slotted Carbon
 * dimension maps to the journal line's ClassRef or DepartmentRef.
 */
export const QBO_DIMENSION_TARGET_CLASS = "class";
export const QBO_DIMENSION_TARGET_DEPARTMENT = "department";

export type QboEnvironment = "sandbox" | "production";

// /********************************************************\
// *               QBO fault parsing                        *
// \********************************************************/

/**
 * Intuit fault codes the syncers branch on. Codes arrive as strings in the
 * Fault body (`Fault.Error[].code`).
 */
export const QBO_FAULT_CODES = {
  /** "Duplicate Name Exists Error" — QBO's shared name namespace (customers, vendors, employees, items). */
  DUPLICATE_NAME_EXISTS: "6240",
  /** "Stale Object Error" — the SyncToken sent is no longer current. */
  STALE_OBJECT: "5010",
  /** "Account Period Closed" — books are closed for the transaction date. */
  ACCOUNT_PERIOD_CLOSED: "6210",
  /**
   * The same refusal under the code a create answers with (seen on a
   * sandbox with "Close the books" on).
   */
  ACCOUNT_PERIOD_CLOSED_ON_CREATE: "6200",
  /** "Object Not Found" — a read of a transaction deleted in QuickBooks. */
  OBJECT_NOT_FOUND: "610"
} as const;

type QboFaultError = {
  Message?: string;
  Detail?: string;
  code?: string;
  element?: string;
};

type QboFaultBody = {
  Fault?: {
    Error?: QboFaultError[];
    type?: string;
  };
};

/**
 * Parse a QBO error response into structured ApiErrorDetails. QBO returns
 * `{ Fault: { Error: [{ Message, Detail, code, element }], type } }`;
 * OAuth-shaped errors and plain strings fall through with a best-effort
 * message.
 */
export function extractQboErrorDetails(
  statusCode: number,
  statusText: string,
  responseData: unknown
): ApiErrorDetails {
  const details: ApiErrorDetails = {
    statusCode,
    statusText,
    rawResponse: responseData
  };

  let data: unknown = responseData;
  if (typeof responseData === "string") {
    try {
      data = JSON.parse(responseData);
    } catch {
      if (responseData.length < 500) {
        details.providerMessage = responseData;
      }
      return details;
    }
  }

  if (typeof data !== "object" || data === null) {
    return details;
  }

  const fault = (data as QboFaultBody).Fault;
  if (fault) {
    if (typeof fault.type === "string") {
      details.providerErrorType = fault.type;
    }

    const errors = Array.isArray(fault.Error) ? fault.Error : [];
    const first = errors[0];
    if (first?.code !== undefined) {
      details.providerErrorCode = first.code;
    }
    if (first?.Message || first?.Detail) {
      details.providerMessage = first.Detail ?? first.Message;
    }

    const validationErrors = errors
      .filter((error) => error.Message || error.Detail)
      .map((error) => ({
        field: error.element || undefined,
        message: error.Detail ?? error.Message ?? ""
      }));
    if (validationErrors.length > 0) {
      details.validationErrors = validationErrors;
    }

    return details;
  }

  // OAuth-style error body
  const obj = data as Record<string, unknown>;
  if (typeof obj.error_description === "string") {
    details.providerMessage = obj.error_description;
    details.providerErrorType = obj.error as string;
  } else if (typeof obj.message === "string") {
    details.providerMessage = obj.message;
  }

  return details;
}

/**
 * Throws an AccountingApiError from a failed QBO response (parallel to
 * throwXeroApiError). The caller that handles it logs it.
 */
export function throwQboApiError(
  operation: string,
  response: { error: boolean; message: string; code: number; data: unknown }
): never {
  const details = extractQboErrorDetails(
    response.code,
    response.message,
    response.data
  );

  throw new AccountingApiError("quickbooks", operation, details);
}

/** The Intuit fault code carried by a thrown AccountingApiError, if any. */
export function getQboFaultCode(error: unknown): string | null {
  if (!(error instanceof AccountingApiError)) return null;
  const code = error.details.providerErrorCode;
  return code === undefined ? null : String(code);
}

/**
 * True for a fault QuickBooks answers a write with when it refuses it (HTTP
 * 400): the write made nothing. A timeout, 5xx or auth failure is not one.
 */
export function isQboValidationFault(
  error: unknown
): error is AccountingApiError {
  return (
    error instanceof AccountingApiError && error.details.statusCode === 400
  );
}

/** How long a create waits before each replay of a requestid still in flight. */
const QBO_IN_FLIGHT_RETRY_DELAYS_MS = [1000, 3000];

/** True when QuickBooks answers 425: a create with this requestid is still in flight. */
export function isQboRequestInFlight(error: unknown): boolean {
  return (
    error instanceof AccountingApiError && error.details.statusCode === 425
  );
}

/** True for QBO's Duplicate Name Exists fault (Intuit code 6240). */
export function isQboDuplicateNameError(error: unknown): boolean {
  return getQboFaultCode(error) === QBO_FAULT_CODES.DUPLICATE_NAME_EXISTS;
}

/** True for QBO's Stale Object fault (Intuit code 5010 — stale SyncToken). */
export function isQboStaleObjectError(error: unknown): boolean {
  return getQboFaultCode(error) === QBO_FAULT_CODES.STALE_OBJECT;
}

const QBO_PERIOD_CLOSED_CODES: ReadonlySet<string> = new Set([
  QBO_FAULT_CODES.ACCOUNT_PERIOD_CLOSED,
  QBO_FAULT_CODES.ACCOUNT_PERIOD_CLOSED_ON_CREATE
]);

/**
 * True for QBO's Account Period Closed fault (Intuit code 6200 or 6210 —
 * the books are closed for the transaction date).
 */
export function isQboAccountPeriodClosedError(error: unknown): boolean {
  const code = getQboFaultCode(error);
  return code !== null && QBO_PERIOD_CLOSED_CODES.has(code);
}

/**
 * The PERIOD_LOCKED Warning for a write QuickBooks refused because its books
 * are closed for the transaction's date. Documents and journals both get it,
 * so the refusal parks for a person and holds period close instead of
 * failing with Intuit's text.
 */
export function toQboPeriodLockedError(
  operation: string,
  payload: unknown,
  error: AccountingApiError
): JournalEntrySyncError {
  const body = (payload ?? {}) as { DocNumber?: unknown; TxnDate?: unknown };
  const docNumber = typeof body.DocNumber === "string" ? body.DocNumber : null;
  const txnDate = typeof body.TxnDate === "string" ? body.TxnDate : null;
  const faultCode = getQboFaultCode(error);
  return new JournalEntrySyncError({
    errorCode: "PERIOD_LOCKED",
    warning: true,
    message: `QuickBooks Online refused to ${operation}${
      docNumber ? ` ${docNumber}` : ""
    }${txnDate ? ` dated ${txnDate}` : ""}: its books are closed for that date (Intuit fault ${faultCode}). Reopen the period in QuickBooks Online, or for a journal set the "Books lock date" in the posting sync settings, then retry.`,
    metadata: {
      ...(txnDate ? { txnDate } : {}),
      qboFaultCode: faultCode
    }
  });
}

/**
 * The ledger profile a company's Preferences describe. Automated Sales Tax
 * (`PartnerTaxEnabled`) means QuickBooks computes US sales tax itself.
 */
export function qboLedgerProfile(
  preferences: Qbo.Preferences,
  checkedAt: string
): LedgerProfile {
  const currency = preferences.CurrencyPrefs;
  const tax = preferences.TaxPrefs;
  return {
    homeCurrency: currency?.HomeCurrency?.value ?? null,
    multiCurrency: currency?.MultiCurrencyEnabled ?? null,
    salesTax: tax?.PartnerTaxEnabled
      ? "automated"
      : tax?.UsingSalesTax
        ? "classic"
        : null,
    tracksInventory:
      preferences.ProductAndServicesPrefs?.QuantityOnHand ?? null,
    checkedAt
  };
}

/** The fields a document match compares. */
export type QboNumberedTransaction = {
  Id: string;
  DocNumber?: string;
  TotalAmt?: number;
  CustomerRef?: Qbo.Ref;
  VendorRef?: Qbo.Ref;
};

/** The transactions Carbon removes from QuickBooks when it voids them. */
export type QboRemovableTransaction =
  | "invoice"
  | "creditmemo"
  | "vendorcredit"
  | "payment"
  | "billpayment"
  | "journalentry"
  | "bill";

const QBO_REMOVAL: Record<
  QboRemovableTransaction,
  { envelopeKey: string; mode: "void" | "delete" }
> = {
  invoice: { envelopeKey: "Invoice", mode: "void" },
  creditmemo: { envelopeKey: "CreditMemo", mode: "delete" },
  vendorcredit: { envelopeKey: "VendorCredit", mode: "delete" },
  payment: { envelopeKey: "Payment", mode: "void" },
  billpayment: { envelopeKey: "BillPayment", mode: "void" },
  journalentry: { envelopeKey: "JournalEntry", mode: "delete" },
  // QuickBooks has no bill void; a deleted bill reads as Object Not Found.
  bill: { envelopeKey: "Bill", mode: "delete" }
};

/** The resource and envelope of each record Carbon updates by its link. */
const QBO_LINKED_RECORDS = {
  customer: ["customer", "Customer"],
  vendor: ["vendor", "Vendor"],
  item: ["item", "Item"],
  invoice: ["invoice", "Invoice"],
  bill: ["bill", "Bill"],
  purchaseOrder: ["purchaseorder", "PurchaseOrder"],
  charge: ["purchase", "Purchase"]
} as const satisfies Partial<
  Record<AccountingEntityType, readonly [resource: string, envelope: string]>
>;

function isQboLinkedRecord(
  entityType: string
): entityType is keyof typeof QBO_LINKED_RECORDS {
  return Object.hasOwn(QBO_LINKED_RECORDS, entityType);
}

/**
 * Whether a create's answer names a record made earlier: Intuit replayed the
 * answer of a create sent before. Minutes, so that two clocks may differ.
 */
function isQboReplay(created: unknown): boolean {
  const madeAt = parseQboDate(
    (created as { MetaData?: { CreateTime?: string } }).MetaData?.CreateTime
  );
  const justNow = datetime.now("UTC").subtract({ minutes: 5 }).toDate();
  return madeAt !== null && madeAt < justNow;
}

/**
 * Whether a failed read says QuickBooks has no such record: "Object Not
 * Found", its answer for a transaction deleted there.
 */
function isQboNotFound(response: {
  code: number;
  message: string;
  data: unknown;
}): boolean {
  const { providerErrorCode } = extractQboErrorDetails(
    response.code,
    response.message,
    response.data
  );
  return String(providerErrorCode) === QBO_FAULT_CODES.OBJECT_NOT_FOUND;
}

/**
 * Envelope returned by GET /query. The page rows live under the entity
 * name (e.g. `QueryResponse.Customer`).
 */
export type QboQueryResponse = {
  QueryResponse?: {
    startPosition?: number;
    maxResults?: number;
    totalCount?: number;
  } & Record<string, unknown>;
  time?: string;
};

function getOAuth2Credentials(
  credentials: ProviderCredentials
): Extract<ProviderCredentials, { type: "oauth2" }> {
  if (credentials.type !== "oauth2") {
    throw new Error(
      `QuickBooks Online requires oauth2 credentials, received "${credentials.type}"`
    );
  }
  return credentials;
}

/**
 * QBO stores its company id under `providerMetadata.realmId` (captured from
 * the OAuth callback query params). Throws when it is missing — every QBO
 * API path embeds the realm, and a descriptive error beats an opaque 401.
 */
function getQboRealmId(
  credentials: ProviderCredentials,
  fallbackRealmId?: string
): string {
  const { providerMetadata } = getOAuth2Credentials(credentials);
  const metadataRealmId = providerMetadata?.realmId;
  const realmId =
    typeof metadataRealmId === "string" && metadataRealmId.length > 0
      ? metadataRealmId
      : fallbackRealmId;

  if (!realmId) {
    throw new Error(
      "QuickBooks Online credentials are missing realmId (providerMetadata.realmId). Reconnect the QuickBooks Online integration to select a company."
    );
  }

  return realmId;
}

/**
 * Every QBO endpoint lives under /v3/company/{realmId} and carries the
 * pinned minorversion query param.
 */
function buildCompanyPath(realmId: string, url: string): string {
  const separator = url.includes("?") ? "&" : "?";
  return `/v3/company/${realmId}${url}${separator}minorversion=${QBO_MINOR_VERSION}`;
}

type QboProviderConfig = ProviderConfig<{
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
  realmId?: string;
  /** Selects the Intuit host; production unless explicitly "sandbox". */
  environment?: QboEnvironment;
}> & {
  id: ProviderID.QUICKBOOKS;
  accessToken?: string;
  refreshToken?: string;
};

/**
 * Entities QBO syncs TWO-WAY: `payment`. Inbound (pull) — QBO Payment/BillPayment
 * settlements flow back onto Carbon sales/purchase invoices (Phase F). Outbound
 * (push) — Carbon-born Posted payments are written to QBO as Payment/BillPayment
 * documents so the settled invoice/bill closes (Phase G). Which direction fires
 * per record is decided by origin: a payment already carrying a `payment`
 * mapping is provider-known and skips push; a mapping-less Carbon payment is
 * pushed. Forced two-way AND enabled — both halves must work as soon as the
 * integration is connected (there is no per-company toggle for it; the
 * documents-mode families gate governs whether it actually runs). Mirrors
 * Rillet's RILLET_TWO_WAY_ENTITIES.
 */
export const QBO_TWO_WAY_ENTITIES = [
  "payment"
] as const satisfies readonly AccountingEntityType[];

/**
 * Master + document entities for which Carbon is the system of record:
 * customers, vendors, items, sales invoices, and bills. Forced
 * `push-to-accounting` / `owner: "carbon"` so QBO is a downstream mirror —
 * Carbon's edits always win, and an inbound QBO change to a linked record is
 * skipped by BaseEntitySyncer's owner guard. This is the standardized "Carbon
 * owns everything" stance that replaced the per-entity Source of Truth setting;
 * it mirrors Rillet's RILLET_PUSH_ONLY_ENTITIES. Their per-company `enabled`
 * flag survives — this constrains ownership, not whether they sync. `payment`
 * is deliberately excluded: the accounting system owns payments (see
 * QBO_TWO_WAY_ENTITIES).
 */
export const QBO_CARBON_OWNED_ENTITIES = [
  "customer",
  "vendor",
  "item",
  "invoice",
  "bill",
  "charge",
  "creditMemo",
  "supplierCredit",
  "reimbursement"
] as const satisfies readonly AccountingEntityType[];

/**
 * Overlay QBO's capability + ownership forcing on a resolved sync config:
 * customers/vendors/items/invoices/bills forced push-only + owner "carbon"
 * (Carbon owns them); `payment` forced two-way + enabled (the accounting system
 * owns it; Carbon-born payments push back out — Phase G). Every other entity
 * keeps its resolved config.
 */
export function buildQboSyncConfig(
  resolved: GlobalSyncConfig
): GlobalSyncConfig {
  const entities = Object.fromEntries(
    Object.entries(resolved.entities).map(([entityType, entityConfig]) => [
      entityType,
      { ...entityConfig }
    ])
  ) as GlobalSyncConfig["entities"];

  for (const entityType of QBO_CARBON_OWNED_ENTITIES) {
    entities[entityType] = {
      ...entities[entityType],
      direction: "push-to-accounting",
      owner: "carbon"
    };
  }

  for (const entityType of QBO_TWO_WAY_ENTITIES) {
    entities[entityType] = {
      ...entities[entityType],
      direction: "two-way",
      owner: "accounting",
      enabled: true
    };
  }

  // Always-on: automated postings sync whenever the integration is connected.
  // Forced here (defense-in-depth over the DEFAULT_SYNC_CONFIG default) so a
  // stale stored `enabled: false` override can't silently turn journals off.
  entities.journalEntry = { ...entities.journalEntry, enabled: true };

  return { entities };
}

export class QboProvider extends BaseProvider {
  static override id = ProviderID.QUICKBOOKS;

  override readonly capabilities: ProviderCapabilities = {
    role: "accounting",
    transport: "rest",
    supportsWebhooks: false,
    supportsJournalPush: true,
    // One ClassRef + one DepartmentRef per journal line — 2 fixed slots
    maxJournalDimensionSlots: 2,
    searchableCounterparts: ["customer", "vendor"],
    importableEntities: ["customer", "vendor"]
  };

  http: HTTPClient;

  private readonly syncConfig!: GlobalSyncConfig;

  constructor(public config: Omit<QboProviderConfig, "id">) {
    super();
    // `payment` is forced two-way + enabled (see buildQboSyncConfig).
    this.syncConfig = buildQboSyncConfig(config.syncConfig);
    this.http = new HTTPClient(
      config.environment === "sandbox" ? QBO_SANDBOX_HOST : QBO_PRODUCTION_HOST
    );
    this.auth = createOAuthClient({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      accessToken: config.accessToken,
      refreshToken: config.refreshToken,
      redirectUri: config.redirectUri,
      tokenUrl: QBO_TOKEN_URL,
      onTokenRefresh: config.onTokenRefresh,
      beforeRefresh: config.beforeRefresh,
      getAuthUrl(scopes: string[], redirectURL: string): string {
        const params = new URLSearchParams({
          response_type: "code",
          client_id: config.clientId,
          redirect_uri: redirectURL,
          scope: scopes.join(" "),
          state: crypto.randomUUID()
        });

        return `${QBO_AUTHORIZE_URL}?${params.toString()}`;
      }
    });
  }

  get id(): ProviderID.QUICKBOOKS {
    return ProviderID.QUICKBOOKS;
  }

  getSyncConfig(entity: AccountingEntityType) {
    return this.syncConfig.entities[entity];
  }

  authenticate(
    code: string,
    redirectUri: string
  ): Promise<ProviderCredentials> {
    return this.auth.exchangeCode(code, redirectUri);
  }

  async request<T>(
    method: string,
    url: string,
    options?: RequestInit
  ): Promise<HttpResponse<T>> {
    const credentials = this.auth.getCredentials();
    const { accessToken } = getOAuth2Credentials(credentials);
    const realmId = getQboRealmId(credentials, this.config.realmId);

    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      ...((options?.headers ?? {}) as Record<string, string>)
    };

    const path = buildCompanyPath(realmId, url);

    const response = await this.http.request<T>(method, path, {
      ...options,
      headers
    });

    if (response.code === 401) {
      // Single retry: refresh via Intuit's refresh_token grant (Basic auth,
      // handled by createOAuthClient which persists the new tokens through
      // the onTokenRefresh callback), then replay the request once.
      await this.auth.refresh();

      const { accessToken: refreshedAccessToken } = getOAuth2Credentials(
        this.auth.getCredentials()
      );

      const retryHeaders: Record<string, string> = {
        ...headers,
        Authorization: `Bearer ${refreshedAccessToken}`
      };

      return this.http.request<T>(method, path, {
        ...options,
        headers: retryHeaders
      });
    }

    return response;
  }

  /**
   * Candidates for the counterpart ladder (`core/counterpart.ts`).
   *
   * QBO has a real search endpoint, so this queries by `DisplayName` instead of
   * listing the company the way Rillet must. That makes **name the only rung it
   * can answer**: the candidate set is already filtered to one name, so
   * populating an email or tax id on these candidates could never change the
   * outcome. Widening the ladder for QBO means widening this WHERE clause, not
   * adding fields below.
   *
   * Throws on a failed query rather than returning `[]` — "the search failed"
   * must not read as "no match exists", which would create a duplicate vendor
   * in the customer's master data. `query` throws, so this is the default.
   */
  override async findRemoteCandidates(
    kind: ExternalIdentityKind,
    keys: CounterpartSearchKeys
  ): Promise<RemoteCandidate[]> {
    const entity =
      kind === "customer" ? "Customer" : kind === "vendor" ? "Vendor" : null;
    if (!entity) return [];

    const name = keys.name?.trim();
    if (!name) return [];

    const rows = await this.query<Qbo.Customer | Qbo.Vendor>(
      entity,
      `DisplayName = '${escapeQboQueryValue(name)}'`
    );

    return rows
      .filter((row) => Boolean(row.Id))
      .map((row) => ({ remoteId: row.Id, name: row.DisplayName ?? null }));
  }

  /**
   * Every remote id of a master-data kind, for the one-shot import. `query`
   * pages internally, so an unfiltered SELECT drains the whole list.
   */
  override async listRemoteEntityIds(
    kind: ExternalIdentityKind
  ): Promise<string[]> {
    const entity =
      kind === "customer" ? "Customer" : kind === "vendor" ? "Vendor" : null;
    if (!entity) return [];

    const rows = await this.query<Qbo.Customer | Qbo.Vendor>(entity);
    return rows.flatMap((row) => (row.Id ? [row.Id] : []));
  }

  /**
   * Run a QBO query (`SELECT * FROM <entity> [WHERE ...]`) and page through
   * the results with STARTPOSITION/MAXRESULTS until a short page signals
   * the end. `maxResults` is the page size, capped at QBO's limit of 1000.
   */
  async query<T>(
    entity: string,
    where?: string,
    startPosition = 1,
    maxResults = QBO_QUERY_MAX_RESULTS
  ): Promise<T[]> {
    const pageSize = Math.max(1, Math.min(maxResults, QBO_QUERY_MAX_RESULTS));
    const rows: T[] = [];
    let position = startPosition;

    while (true) {
      const statement = `SELECT * FROM ${entity}${
        where ? ` WHERE ${where}` : ""
      } STARTPOSITION ${position} MAXRESULTS ${pageSize}`;

      const response = await this.request<QboQueryResponse>(
        "GET",
        `/query?query=${encodeURIComponent(statement)}`
      );

      if (response.error) {
        throw new AccountingApiError("quickbooks", `query ${entity}`, {
          statusCode: response.code,
          statusText: response.message,
          rawResponse: response.data
        });
      }

      const page =
        (response.data?.QueryResponse?.[entity] as T[] | undefined) ?? [];
      rows.push(...page);

      if (page.length < pageSize) break;
      position += pageSize;
    }

    return rows;
  }

  async validate(): Promise<boolean> {
    try {
      const companyInfo = await this.getCompanyInfo();
      return companyInfo !== null;
    } catch (error) {
      logger.error("QuickBooks Online validate error", { error });
      return false;
    }
  }

  private ledgerProfileRead?: Promise<LedgerProfile | null>;

  /**
   * The company's home currency, multicurrency switch and sales-tax mode
   * from Preferences, read once per provider so a drain's pre-flights cost
   * one request. Null when Preferences cannot be read; a failed read is not
   * kept, so the next ask reads again.
   */
  override getLedgerProfile(): Promise<LedgerProfile | null> {
    this.ledgerProfileRead ??= this.readLedgerProfile().then((profile) => {
      if (!profile) this.ledgerProfileRead = undefined;
      return profile;
    });
    return this.ledgerProfileRead;
  }

  private async readLedgerProfile(): Promise<LedgerProfile | null> {
    let response: Awaited<
      ReturnType<typeof this.request<{ Preferences?: unknown }>>
    >;
    try {
      response = await this.request<{ Preferences?: unknown }>(
        "GET",
        "/preferences"
      );
    } catch (error) {
      // A thrown read reports the profile unknown, as a refused one does: each
      // caller decides what an unknown profile allows.
      logger.warning("Failed to read QuickBooks Online preferences", {
        companyId: this.config.companyId,
        error
      });
      return null;
    }
    const parsed = Qbo.PreferencesSchema.safeParse(response.data?.Preferences);
    if (response.error || !parsed.success) {
      logger.warning("Failed to read QuickBooks Online preferences", {
        companyId: this.config.companyId,
        status: response.code
      });
      return null;
    }
    return qboLedgerProfile(parsed.data, datetime.timestamp());
  }

  /**
   * Fetch the QBO company profile (GET /companyinfo/{realmId}).
   * Returns null when the request fails.
   */
  async getCompanyInfo(): Promise<Qbo.CompanyInfo | null> {
    const realmId = getQboRealmId(
      this.auth.getCredentials(),
      this.config.realmId
    );

    const response = await this.request<{ CompanyInfo: Qbo.CompanyInfo }>(
      "GET",
      `/companyinfo/${realmId}`
    );

    if (response.error || !response.data?.CompanyInfo) {
      return null;
    }

    return response.data.CompanyInfo;
  }

  // =================================================================
  // Chart of accounts
  // =================================================================

  /**
   * Fetch the active QBO chart of accounts, normalized to the
   * `{ id, code, name }` shape the settings loader / account-mapping UI
   * consumes (the same shape it builds from XeroProvider's raw list), plus
   * the account type, whose QBO names Carbon's chart shares, and the class
   * (`Classification`: asset, liability, equity, revenue, expense).
   * QBO account numbers (`AcctNum`) are optional, and `code` is null
   * without one: the `Id` is QBO's internal key, and read as a number it
   * would match unrelated Carbon account numbers. The name is the full
   * name, so two sub-accounts of one name under different parents differ.
   * Returns [] on failure, mirroring Xero's forgiving contract.
   */
  async listChartOfAccounts(): Promise<
    Array<{
      id: string;
      code: string | null;
      name: string;
      accountType: string;
      accountClass: string | null;
    }>
  > {
    try {
      const accounts = await this.query<Qbo.Account>(
        "Account",
        "Active = true"
      );
      return accounts.map((account) => ({
        id: account.Id,
        code: account.AcctNum ?? null,
        name: account.FullyQualifiedName ?? account.Name,
        accountType: account.AccountType,
        accountClass: account.Classification ?? null
      }));
    } catch (error) {
      logger.error("Failed to fetch QuickBooks Online accounts", { error });
      return [];
    }
  }

  // =================================================================
  // Entity reads/writes (create = POST /{entity}; update = the same POST
  // echoing Id + the current SyncToken, sent sparse so unspecified fields
  // are preserved — the intent Xero's full-payload POST updates carry)
  // =================================================================

  /**
   * GET one record by id. Null only when QuickBooks has no such record
   * (`isQboNotFound`).
   * @throws QuickBooks' fault for any other failed read, so the sync fails and
   * is retried instead of acting on a record it reads as missing
   */
  private async readEntity<T>(
    resource: string,
    envelopeKey: string,
    id: string
  ): Promise<T | null> {
    const response = await this.request<Record<string, T>>(
      "GET",
      `/${resource}/${id}`
    );
    if (response.error) {
      if (isQboNotFound(response)) return null;
      throwQboApiError(`read ${resource}`, response);
    }
    return response.data?.[envelopeKey] ?? null;
  }

  /**
   * POST a create under its key: Intuit replays the original response for a
   * repeated `requestid`, so a retry of a lost create returns the document
   * the first attempt made instead of making another.
   *
   * A retried attempt (`retry`) handles what that replay cannot:
   * - the replay is the document as the earlier attempt sent it, so `refresh`
   *   sends this attempt's payload over it as a sparse update;
   * - a validation fault means nothing was created under the key (Intuit may
   *   be replaying an earlier attempt's fault), so the create runs once more
   *   under this attempt's own key. Any other failure is thrown: that create
   *   may have landed;
   * - the replay may name a record since deleted in QuickBooks, so the answer
   *   is read back, and a deleted one is created again under a key naming it.
   *   That answer may be a replay too, when the replacement was also deleted.
   */
  private async createEntity<T>(
    resource: string,
    envelopeKey: string,
    operation: string,
    payload: unknown,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<T> {
    const create = async (createKey: RemoteCreateKey): Promise<T> => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.writeEntity<T>(
            `${resource}?requestid=${encodeURIComponent(toQboRequestId(createKey))}`,
            envelopeKey,
            operation,
            payload
          );
        } catch (error) {
          // 425: the same requestid is still in flight (two documents
          // creating one new customer at once). Waiting replays the first
          // create's answer instead of failing the second document.
          const delay = QBO_IN_FLIGHT_RETRY_DELAYS_MS[attempt];
          if (delay === undefined || !isQboRequestInFlight(error)) throw error;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    };
    if (!retry) return create(key);

    let created: T;
    try {
      created = await create(key);
    } catch (error) {
      // A refusal QuickBooks may replay for the stable key: closed books
      // reopened since, or a fixed validation fault. This attempt's own key
      // asks again.
      const closedBooks =
        error instanceof JournalEntrySyncError &&
        error.failure.errorCode === "PERIOD_LOCKED";
      if (!isQboValidationFault(error) && !closedBooks) throw error;
      return create(retry.attemptKey);
    }
    let { Id } = created as { Id?: string };
    if (!Id) return created;
    let current = await this.readCurrentVersion(resource, envelopeKey, Id);
    let createKey = key;
    while (current.deleted) {
      createKey = replacementCreateKey(createKey, Id);
      created = await create(createKey);
      // Only a replay is read back. A record made just now is not deleted, and
      // a read that does not see it yet would make another.
      if (!isQboReplay(created)) return created;
      ({ Id } = created as { Id: string });
      current = await this.readCurrentVersion(resource, envelopeKey, Id);
    }
    if (!retry.refresh) return created;
    // The replay carries the SyncToken of the original create. QuickBooks may
    // have changed the record since (automated sales tax recalculates right
    // after a create), so the update sends the token just read.
    const SyncToken =
      current.syncToken ?? (created as { SyncToken?: string }).SyncToken;
    if (SyncToken === undefined) return created;
    return this.writeEntity<T>(
      resource,
      envelopeKey,
      operation.replace(/^create /, "update "),
      { ...(payload as object), Id, SyncToken, sparse: true }
    );
  }

  /**
   * Read `id` back: deleted when QuickBooks answers "Object Not Found", its
   * answer for a transaction deleted there, else the record's current
   * SyncToken. Any other failed read is thrown: reading it as deleted would
   * create the record a second time.
   */
  private async readCurrentVersion(
    resource: string,
    envelopeKey: string,
    id: string
  ): Promise<{ deleted: true } | { deleted: false; syncToken?: string }> {
    const response = await this.request<
      Record<string, { SyncToken?: string } | undefined>
    >("GET", `/${resource}/${id}`);
    if (!response.error) {
      return {
        deleted: false,
        syncToken: response.data?.[envelopeKey]?.SyncToken
      };
    }
    if (isQboNotFound(response)) return { deleted: true };
    throwQboApiError(`read ${resource}`, response);
  }

  /**
   * Whether the record Carbon linked was deleted in QuickBooks, by the rule of
   * `readCurrentVersion`. An inactive or voided record is still there.
   *
   * @throws when QuickBooks cannot answer, or Carbon never updates
   * `entityType` by its link
   */
  async isDeleted(entityType: string, id: string): Promise<boolean> {
    if (!isQboLinkedRecord(entityType)) {
      throw new Error(`QuickBooks Online has no record for ${entityType}`);
    }
    const [resource, envelopeKey] = QBO_LINKED_RECORDS[entityType];
    return (await this.readCurrentVersion(resource, envelopeKey, id)).deleted;
  }

  /** POST an update (sparse, SyncToken-guarded); creates go through createEntity. */
  private async writeEntity<T>(
    resource: string,
    envelopeKey: string,
    operation: string,
    payload: unknown
  ): Promise<T> {
    const response = await this.request<Record<string, T>>(
      "POST",
      `/${resource}`,
      { body: JSON.stringify(payload) }
    );

    if (response.error) {
      const error = new AccountingApiError(
        "quickbooks",
        operation,
        extractQboErrorDetails(response.code, response.message, response.data)
      );
      if (isQboAccountPeriodClosedError(error)) {
        throw toQboPeriodLockedError(operation, payload, error);
      }
      throw error;
    }

    const entity = response.data?.[envelopeKey];
    if (!entity) {
      throw new Error(
        `QuickBooks Online returned success but no ${envelopeKey} was returned for ${operation}`
      );
    }

    return entity;
  }

  private updateBody<T extends { Id: string; SyncToken: string }>(
    payload: T
  ): T & { sparse: true } {
    return { ...payload, sparse: true };
  }

  async getCustomer(id: string): Promise<Qbo.Customer | null> {
    return this.readEntity<Qbo.Customer>("customer", "Customer", id);
  }

  async createCustomer(
    customer: QboCreatePayload<Qbo.Customer>,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<Qbo.Customer> {
    return this.createEntity(
      "customer",
      "Customer",
      "create customer",
      customer,
      key,
      retry
    );
  }

  async updateCustomer(
    customer: QboUpdatePayload<Qbo.Customer>
  ): Promise<Qbo.Customer> {
    return this.writeEntity(
      "customer",
      "Customer",
      "update customer",
      this.updateBody(customer)
    );
  }

  async getVendor(id: string): Promise<Qbo.Vendor | null> {
    return this.readEntity<Qbo.Vendor>("vendor", "Vendor", id);
  }

  async createVendor(
    vendor: QboCreatePayload<Qbo.Vendor>,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<Qbo.Vendor> {
    return this.createEntity(
      "vendor",
      "Vendor",
      "create vendor",
      vendor,
      key,
      retry
    );
  }

  async updateVendor(
    vendor: QboUpdatePayload<Qbo.Vendor>
  ): Promise<Qbo.Vendor> {
    return this.writeEntity(
      "vendor",
      "Vendor",
      "update vendor",
      this.updateBody(vendor)
    );
  }

  async getItem(id: string): Promise<Qbo.Item | null> {
    return this.readEntity<Qbo.Item>("item", "Item", id);
  }

  async createItem(
    item: QboCreatePayload<Qbo.Item>,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<Qbo.Item> {
    return this.createEntity("item", "Item", "create item", item, key, retry);
  }

  async updateItem(item: QboUpdatePayload<Qbo.Item>): Promise<Qbo.Item> {
    return this.writeEntity(
      "item",
      "Item",
      "update item",
      this.updateBody(item)
    );
  }

  async getInvoice(id: string): Promise<Qbo.Invoice | null> {
    return this.readEntity<Qbo.Invoice>("invoice", "Invoice", id);
  }

  async createInvoice(
    invoice: QboCreatePayload<Qbo.Invoice>,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<Qbo.Invoice> {
    return this.createEntity(
      "invoice",
      "Invoice",
      "create invoice",
      invoice,
      key,
      retry
    );
  }

  async updateInvoice(
    invoice: QboUpdatePayload<Qbo.Invoice>
  ): Promise<Qbo.Invoice> {
    return this.writeEntity(
      "invoice",
      "Invoice",
      "update invoice",
      this.updateBody(invoice)
    );
  }

  async getBill(id: string): Promise<Qbo.Bill | null> {
    return this.readEntity<Qbo.Bill>("bill", "Bill", id);
  }

  async createBill(
    bill: QboCreatePayload<Qbo.Bill>,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<Qbo.Bill> {
    return this.createEntity("bill", "Bill", "create bill", bill, key, retry);
  }

  async updateBill(bill: QboUpdatePayload<Qbo.Bill>): Promise<Qbo.Bill> {
    return this.writeEntity(
      "bill",
      "Bill",
      "update bill",
      this.updateBody(bill)
    );
  }

  async getPurchaseOrder(id: string): Promise<Qbo.PurchaseOrder | null> {
    return this.readEntity<Qbo.PurchaseOrder>(
      "purchaseorder",
      "PurchaseOrder",
      id
    );
  }

  async createPurchaseOrder(
    purchaseOrder: QboCreatePayload<Qbo.PurchaseOrder>,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<Qbo.PurchaseOrder> {
    return this.createEntity(
      "purchaseorder",
      "PurchaseOrder",
      "create purchase order",
      purchaseOrder,
      key,
      retry
    );
  }

  async updatePurchaseOrder(
    purchaseOrder: QboUpdatePayload<Qbo.PurchaseOrder>
  ): Promise<Qbo.PurchaseOrder> {
    return this.writeEntity(
      "purchaseorder",
      "PurchaseOrder",
      "update purchase order",
      this.updateBody(purchaseOrder)
    );
  }

  // =================================================================
  // Purchases (card charges) — POST /purchase, GET /purchase/{id}
  // =================================================================

  async getPurchase(id: string): Promise<Qbo.Purchase | null> {
    return this.readEntity<Qbo.Purchase>("purchase", "Purchase", id);
  }

  /**
   * Create a QBO Purchase (POST /purchase). Carbon writes card charges as
   * `PaymentType: "CreditCard"` purchases (see QboChargeSyncer).
   * VERIFY (QBO sandbox): no sandbox was available when this shipped — the
   * payload follows Intuit's Purchase reference but is unverified against a
   * live QBO company.
   */
  async createPurchase(
    purchase: QboCreatePayload<Qbo.Purchase>,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<Qbo.Purchase> {
    return this.createEntity(
      "purchase",
      "Purchase",
      "create purchase",
      purchase,
      key,
      retry
    );
  }

  /** Intuit's Purchase-Delete contract uses POST with Id + current SyncToken.
   * https://www.postman.com/intuit-developer/intuit-developer-quickbooks-online-accounting-api/request/4884662-823fd98f-4f9c-4f4e-9c9b-8667c474a851
   * Do not use forgiving getPurchase here: a failed read is not proof of deletion. */
  async deletePurchase(id: string): Promise<void> {
    const current = await this.request<{
      Purchase: Qbo.Purchase & { status?: string };
    }>("GET", `/purchase/${encodeURIComponent(id)}`);
    if (current.error) throwQboApiError("read purchase before delete", current);
    const purchase = current.data?.Purchase;
    if (purchase?.Id === id && purchase.status === "Deleted") return;
    if (purchase?.Id !== id || !purchase.SyncToken)
      throw new Error(
        "QuickBooks purchase read returned no current SyncToken; deletion was not attempted"
      );
    const deleted = await this.request<{
      Purchase: { Id: string; status?: string };
    }>("POST", "/purchase?operation=delete", {
      body: JSON.stringify({ Id: id, SyncToken: purchase.SyncToken })
    });
    if (deleted.error) throwQboApiError("delete purchase", deleted);
    if (
      deleted.data?.Purchase?.Id !== id ||
      deleted.data.Purchase.status !== "Deleted"
    )
      throw new Error("QuickBooks did not confirm the purchase was deleted");
  }

  /**
   * Delete a Bill. QBO has no DELETE verb: `POST /bill?operation=delete`
   * carrying the current `SyncToken` is the delete, exactly as for a Purchase
   * (`deletePurchase` above, from which this is cloned). Refuses to claim
   * success unless QBO echoes `status: "Deleted"` for the same id.
   *
   * VERIFY (QBO sandbox): the operation=delete contract is Intuit's documented
   * pattern for transaction entities, but Carbon has not exercised it for
   * `bill` against a live company.
   */
  async deleteBill(id: string): Promise<void> {
    const current = await this.request<{
      Bill: Qbo.Bill & { status?: string };
    }>("GET", `/bill/${encodeURIComponent(id)}`);
    if (current.error) throwQboApiError("read bill before delete", current);
    const bill = current.data?.Bill;
    if (bill?.Id === id && bill.status === "Deleted") return;
    if (bill?.Id !== id || !bill.SyncToken)
      throw new Error(
        "QuickBooks bill read returned no current SyncToken; deletion was not attempted"
      );
    const deleted = await this.request<{
      Bill: { Id: string; status?: string };
    }>("POST", "/bill?operation=delete", {
      body: JSON.stringify({ Id: id, SyncToken: bill.SyncToken })
    });
    if (deleted.error) throwQboApiError("delete bill", deleted);
    if (deleted.data?.Bill?.Id !== id || deleted.data.Bill.status !== "Deleted")
      throw new Error("QuickBooks did not confirm the bill was deleted");
  }

  async updatePurchase(
    purchase: QboUpdatePayload<Qbo.Purchase>
  ): Promise<Qbo.Purchase> {
    return this.writeEntity(
      "purchase",
      "Purchase",
      "update purchase",
      this.updateBody(purchase)
    );
  }

  // =================================================================
  // Credit documents — CreditMemo (AR) / VendorCredit (AP), and the
  // provider-side Service item an AR credit line must reference
  // =================================================================

  /** GET /creditmemo/{id}. */
  async getCreditMemo(id: string): Promise<Qbo.CreditMemo | null> {
    return this.readEntity<Qbo.CreditMemo>("creditmemo", "CreditMemo", id);
  }

  /**
   * Create a QBO CreditMemo (POST /creditmemo) — a CUSTOMER credit.
   *
   * Every line MUST carry `SalesItemLineDetail.ItemRef`: QBO accepts only
   * `SalesItemLine`/`GroupLine` here, and an item-less line's `Amount` is
   * SILENTLY IGNORED (no fault — you get a zero-total credit memo). The
   * credit-memo syncer resolves that item from the memo's reason account.
   *
   * VERIFY (QBO sandbox): no sandbox was available when this shipped — the
   * payload follows Intuit's CreditMemo reference but is unverified against a
   * live QBO company, like the QBO payment push.
   */
  async createCreditMemo(
    creditMemo: QboCreatePayload<Qbo.CreditMemo>,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<Qbo.CreditMemo> {
    return this.createEntity(
      "creditmemo",
      "CreditMemo",
      "create credit memo",
      creditMemo,
      key,
      retry
    );
  }

  /** GET /vendorcredit/{id}. */
  async getVendorCredit(id: string): Promise<Qbo.VendorCredit | null> {
    return this.readEntity<Qbo.VendorCredit>(
      "vendorcredit",
      "VendorCredit",
      id
    );
  }

  /**
   * Create a QBO VendorCredit (POST /vendorcredit) — a SUPPLIER credit.
   * Account-coded through `AccountBasedExpenseLineDetail.AccountRef`, so
   * unlike CreditMemo it needs no provider-side item.
   *
   * VERIFY (QBO sandbox): unverified against a live QBO company.
   */
  async createVendorCredit(
    vendorCredit: QboCreatePayload<Qbo.VendorCredit>,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<Qbo.VendorCredit> {
    return this.createEntity(
      "vendorcredit",
      "VendorCredit",
      "create vendor credit",
      vendorCredit,
      key,
      retry
    );
  }

  /**
   * Create a `Service` Item whose `IncomeAccountRef` is the mapped credit
   * reason account — the GL binding a QBO CreditMemo line needs
   * (`ItemAccountRef` is invoice-only). This is the `createItem` callback the
   * shared `resolveCreditReasonItem` injects on QBO; the Item is a
   * PROVIDER-SIDE ARTIFACT and never becomes a Carbon `item` row.
   *
   * QBO's name namespace is shared and unique, so a name collision (fault
   * 6240) is recovered by adopting the existing Item rather than failing the
   * memo forever — the reason account's name is exactly the sort of label a
   * customer already has in Products & Services.
   */
  async createServiceItem(args: {
    name: string;
    incomeAccountRef: Qbo.Ref;
    description?: string;
    key: RemoteCreateKey;
  }): Promise<Qbo.Item> {
    const payload: QboCreatePayload<Qbo.Item> = {
      Name: args.name,
      Type: "Service",
      IncomeAccountRef: args.incomeAccountRef,
      ...(args.description ? { Description: args.description } : {})
    };

    try {
      return await this.createEntity<Qbo.Item>(
        "item",
        "Item",
        "create service item",
        payload,
        args.key
      );
    } catch (error) {
      if (!isQboDuplicateNameError(error)) throw error;

      const existing = await this.query<Qbo.Item>(
        "Item",
        `Name = '${args.name.replace(/'/g, "\\'")}'`
      );
      const match = existing.find((item) => item.Name === args.name);
      if (!match) throw error;
      return match;
    }
  }

  /**
   * Apply a CreditMemo to an Invoice: a ZERO-cash QBO `Payment` whose lines
   * link both transactions (`LinkedTxn` TxnType `Invoice` and `CreditMemo`).
   * QBO has no dedicated allocation endpoint — the zero-total Payment IS the
   * allocation. Returns the created Payment id.
   *
   * VERIFY (QBO sandbox): unverified against a live QBO company.
   */
  async applyCreditMemo(
    payload: QboCreditMemoApplicationPayload,
    key: RemoteCreateKey
  ): Promise<string> {
    const created = await this.createEntity<Qbo.Payment>(
      "payment",
      "Payment",
      "apply credit memo",
      payload,
      key
    );
    return created.Id;
  }

  /**
   * Apply a VendorCredit to a Bill: a ZERO-cash QBO `BillPayment` whose lines
   * link both transactions (`LinkedTxn` TxnType `Bill` and `VendorCredit`).
   *
   * `BillPayment` requires a `PayType` AND a bank account even when no cash
   * moves, which is why the caller must resolve the company's configured bank
   * account first. Returns the created BillPayment id.
   *
   * VERIFY (QBO sandbox): unverified against a live QBO company.
   */
  async applyVendorCredit(
    payload: QboVendorCreditApplicationPayload,
    key: RemoteCreateKey
  ): Promise<string> {
    const created = await this.createEntity<Qbo.BillPayment>(
      "billpayment",
      "BillPayment",
      "apply vendor credit",
      payload,
      key
    );
    return created.Id;
  }

  // =================================================================
  // Payments (two-way) — directly addressable by id
  // =================================================================

  /**
   * Void or delete a transaction Carbon voided, with its current SyncToken.
   * An invoice is voided (`operation=void`), a payment or bill payment voided
   * as a sparse update (`operation=update&include=void`), and a credit memo,
   * vendor credit, journal entry or bill deleted (QuickBooks cannot void
   * them). A record already deleted in QuickBooks is done.
   * @throws the PERIOD_LOCKED Warning when its books are closed, else
   * QuickBooks' fault when it refuses, for example while a payment is applied
   */
  async removeTransaction(
    resource: QboRemovableTransaction,
    id: string
  ): Promise<void> {
    const { envelopeKey, mode } = QBO_REMOVAL[resource];
    const current = await this.readCurrentVersion(resource, envelopeKey, id);
    if (current.deleted) return;
    if (current.syncToken === undefined) {
      throw new Error(
        `QuickBooks ${resource} ${id} returned no current SyncToken; it was not ${mode === "delete" ? "deleted" : "voided"}`
      );
    }
    const query =
      mode === "delete"
        ? "operation=delete"
        : resource === "invoice"
          ? "operation=void"
          : "operation=update&include=void";
    const response = await this.request<unknown>(
      "POST",
      `/${resource}?${query}`,
      {
        body: JSON.stringify({
          Id: id,
          SyncToken: current.syncToken,
          ...(mode === "void" && resource !== "invoice" ? { sparse: true } : {})
        })
      }
    );
    if (response.error) {
      const operation = `${mode} ${resource}`;
      const error = new AccountingApiError(
        "quickbooks",
        operation,
        extractQboErrorDetails(response.code, response.message, response.data)
      );
      if (isQboAccountPeriodClosedError(error)) {
        throw toQboPeriodLockedError(`${operation} ${id}`, null, error);
      }
      throw error;
    }
  }

  /**
   * Invoices or bills carrying `docNumber`, for linking one QuickBooks
   * already has instead of creating it again.
   */
  async findTransactionsByDocNumber(
    entity: "Invoice" | "Bill",
    docNumber: string
  ): Promise<QboNumberedTransaction[]> {
    return this.query<QboNumberedTransaction>(
      entity,
      `DocNumber = '${escapeQboQueryValue(docNumber)}'`
    );
  }

  /** GET /payment/{id} — a QBO Payment (Accounts Receivable). */
  async getPayment(id: string): Promise<Qbo.Payment | null> {
    return this.readEntity<Qbo.Payment>("payment", "Payment", id);
  }

  /** GET /billpayment/{id} — a QBO BillPayment (Accounts Payable). */
  async getBillPayment(id: string): Promise<Qbo.BillPayment | null> {
    return this.readEntity<Qbo.BillPayment>("billpayment", "BillPayment", id);
  }

  /**
   * Create a QBO Payment (POST /payment) — a customer payment applied to
   * Invoice(s) via `Line[].LinkedTxn{TxnType:"Invoice"}` (Phase G AR
   * write-back). The write payload carries CustomerRef + DepositToAccountRef,
   * which the read schema omits; writeEntity sends it as-is and QBO echoes back
   * the created Payment. Returns the created payment Id.
   */
  async createPayment(
    payload: QboPaymentCreatePayload,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<string> {
    const created = await this.createEntity<Qbo.Payment>(
      "payment",
      "Payment",
      "create payment",
      payload,
      key,
      retry
    );
    return created.Id;
  }

  /**
   * Create a QBO BillPayment (POST /billpayment) — a vendor payment applied to
   * Bill(s) via `Line[].LinkedTxn{TxnType:"Bill"}` (Phase G AP write-back). The
   * write payload carries VendorRef + PayType/CheckPayment, which the read
   * schema omits; writeEntity sends it as-is and QBO echoes back the created
   * BillPayment. Returns the created bill-payment Id.
   */
  async createBillPayment(
    payload: QboBillPaymentCreatePayload,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<string> {
    const created = await this.createEntity<Qbo.BillPayment>(
      "billpayment",
      "BillPayment",
      "create bill payment",
      payload,
      key,
      retry
    );
    return created.Id;
  }

  async getJournalEntry(id: string): Promise<Qbo.JournalEntry | null> {
    return this.readEntity<Qbo.JournalEntry>(
      "journalentry",
      "JournalEntry",
      id
    );
  }

  /**
   * The trial balance as at `date` (YYYY-MM-DD), accrual basis, one row per
   * account (GET /reports/TrialBalance). Only `end_date` is sent: balance
   * sheet accounts are cumulative to it and profit and loss accounts run
   * from the start of its fiscal year, prior years sitting in Retained
   * Earnings. A refused token is thrown as an AccountingApiError carrying
   * the 401/403.
   */
  async getTrialBalance(date: string): Promise<RemoteTrialBalanceRow[]> {
    const params = new URLSearchParams({
      end_date: date,
      accounting_method: "Accrual"
    });
    const response = await this.request<QboTrialBalanceResponse>(
      "GET",
      `/reports/TrialBalance?${params.toString()}`
    );

    if (response.error || !response.data) {
      throwQboApiError("read trial balance", response);
    }

    return parseQboTrialBalance(response.data);
  }

  /**
   * Create a QBO journal entry. No update counterpart: pushed journals are
   * immutable (the journal syncer hard-skips already-mapped ids), so the
   * SyncToken echo path never applies.
   */
  async createJournalEntry(
    journalEntry: QboCreatePayload<Qbo.JournalEntry>,
    key: RemoteCreateKey,
    retry?: QboCreateRetry
  ): Promise<Qbo.JournalEntry> {
    return this.createEntity(
      "journalentry",
      "JournalEntry",
      "create journal entry",
      journalEntry,
      key,
      retry
    );
  }

  // =================================================================
  // Dimensions (Class / Department)
  // =================================================================

  /**
   * Active QBO Classes. Class tracking is feature-gated by the Intuit
   * plan — a query failure means the org doesn't have the feature, so
   * this returns [] instead of hard-failing (the settings UI then offers
   * no "class" target).
   */
  async listClasses(): Promise<Qbo.Class[]> {
    try {
      return await this.query<Qbo.Class>("Class", "Active = true");
    } catch (error) {
      logger.warning(
        "Failed to fetch QuickBooks Online classes (class tracking likely unavailable on this plan)",
        { error }
      );
      return [];
    }
  }

  /**
   * Active QBO Departments (a.k.a. Locations). Same forgiving contract
   * as listClasses — [] when the feature is off.
   */
  async listDepartments(): Promise<Qbo.Department[]> {
    try {
      return await this.query<Qbo.Department>("Department", "Active = true");
    } catch (error) {
      logger.warning(
        "Failed to fetch QuickBooks Online departments (location tracking likely unavailable on this plan)",
        { error }
      );
      return [];
    }
  }

  /**
   * The tax-rate mapping tab's options (`qboTaxOptions`) and the directions
   * the company maps (`qboTaxDirections`: sales only in the US). Throws when
   * a catalog read fails or the company has no country, so the settings
   * drawer can say the read failed rather than show an empty list.
   */
  async listTaxRateOptions(): Promise<{
    options: TaxRateOption[];
    directions: readonly TaxDirection[];
  }> {
    const catalog = await loadQboInvoiceTaxCatalog(this);
    const directions = qboTaxDirections(catalog.country);
    return {
      options: directions.flatMap((direction) =>
        qboTaxOptions(catalog, direction)
      ),
      directions
    };
  }

  /**
   * The directions the company maps tax codes in (`qboTaxDirections`), from
   * the company's country. Throws when the company profile cannot be read.
   */
  async listTaxDirections(): Promise<readonly TaxDirection[]> {
    const company = await this.getCompanyInfo();
    if (!company?.Country) {
      throw new Error(
        "Cannot resolve QuickBooks tax jurisdiction: company country is missing"
      );
    }
    return qboTaxDirections(company.Country);
  }

  /**
   * Create a QBO Class by name (dimension autoCreate). Throws on failure.
   * `replacing` keys a new create when the key's answer is a class since
   * deleted in QuickBooks (`createListEntity`).
   */
  async createClass(
    payload: QboCreatePayload<Qbo.Class>,
    key: RemoteCreateKey,
    replacing: (deletedId: string) => RemoteCreateKey
  ): Promise<Qbo.Class> {
    return this.createListEntity(
      "class",
      "Class",
      "create class",
      payload,
      key,
      replacing
    );
  }

  /** Create a QBO Department by name (dimension autoCreate), as `createClass`. */
  async createDepartment(
    payload: QboCreatePayload<Qbo.Department>,
    key: RemoteCreateKey,
    replacing: (deletedId: string) => RemoteCreateKey
  ): Promise<Qbo.Department> {
    return this.createListEntity(
      "department",
      "Department",
      "create department",
      payload,
      key,
      replacing
    );
  }

  /**
   * A list entry keyed by its name: Intuit answers a repeated key with the
   * first create's stored response, even after that entry was deleted
   * (made inactive) in QuickBooks, so the answer is read back. An inactive
   * one is created again under a key that names it.
   */
  private async createListEntity<T extends { Id: string; Active?: boolean }>(
    resource: string,
    envelopeKey: "Class" | "Department",
    operation: string,
    payload: { Name: string },
    key: RemoteCreateKey,
    replacing: (deletedId: string) => RemoteCreateKey
  ): Promise<T> {
    const create = async (createKey: RemoteCreateKey): Promise<T> => {
      try {
        return await this.createEntity<T>(
          resource,
          envelopeKey,
          operation,
          payload,
          createKey
        );
      } catch (error) {
        // Any validation fault: QuickBooks refuses a name it already has
        // without always saying that is why.
        if (!isQboValidationFault(error)) throw error;
        const existing = await this.findListEntityByName<T>(
          envelopeKey,
          payload.Name
        );
        if (!existing) throw error;
        return existing;
      }
    };
    const created = await create(key);
    const current = await this.readEntity<T>(resource, envelopeKey, created.Id);
    if (current?.Active !== false) return created;
    return create(replacing(created.Id));
  }

  /**
   * The active top-level entry of that name, or null when QuickBooks has none.
   * @throws the NAME_EXISTS Warning when the only one is inactive or sits
   * under another entry
   */
  private async findListEntityByName<T>(
    envelopeKey: "Class" | "Department",
    name: string
  ): Promise<T | null> {
    const matches = await this.query<Qbo.Class | Qbo.Department>(
      envelopeKey,
      `Name = '${escapeQboQueryValue(name)}' AND Active IN (true, false)`
    );
    const adoptable = matches.find(
      (match) =>
        match.Active !== false &&
        (match.FullyQualifiedName ?? match.Name) === match.Name
    );
    if (adoptable) return adoptable as T;
    const conflict = matches[0];
    if (!conflict) return null;
    const label = envelopeKey === "Department" ? "Location" : "Class";
    const path = conflict.FullyQualifiedName ?? conflict.Name;
    throw new JournalEntrySyncError({
      errorCode: "NAME_EXISTS",
      warning: true,
      message:
        conflict.Active === false
          ? `QuickBooks Online already has the ${label} "${path}", and it is inactive: reactivate it there, or map the dimension value to another ${label} in Carbon, then retry`
          : `QuickBooks Online already has the ${label} "${path}" under another ${label}: map the dimension value to it in Carbon, then retry`,
      metadata: { name, remoteId: conflict.Id, entityLabel: label }
    });
  }

  /**
   * The journal dimension targets this org actually supports: `class`
   * and/or `department`, each verified by a probe query so orgs without
   * the Intuit feature see an empty (or reduced) target list instead of a
   * push-time failure. A feature that is on but has no values yet still
   * yields its target.
   */
  override async journalDimensionTargets(): Promise<DimensionTarget[]> {
    const targets: DimensionTarget[] = [];

    try {
      await this.query<Qbo.Class>("Class", "Active = true", 1, 1);
      targets.push({ id: QBO_DIMENSION_TARGET_CLASS, label: "Class" });
    } catch (error) {
      logger.warning("QBO class tracking unavailable; omitting target", {
        error
      });
    }

    try {
      await this.query<Qbo.Department>("Department", "Active = true", 1, 1);
      targets.push({
        id: QBO_DIMENSION_TARGET_DEPARTMENT,
        label: "Department"
      });
    } catch (error) {
      logger.warning("QBO department tracking unavailable; omitting target", {
        error
      });
    }

    return targets;
  }

  // =================================================================
  // Change Data Capture
  // =================================================================

  /**
   * QBO Change Data Capture (GET /cdc): every entity of the requested
   * types changed since `changedSince` (ISO 8601; QBO reaches back at
   * most 30 days). The response nests one QueryResponse per entity type
   * under CDCResponse, mixing full objects with `status: "Deleted"`
   * tombstone stubs. Only identity fields are parsed — the pull syncers
   * refetch full objects by id — so each change normalizes to
   * `{ entityName, id, deleted, lastUpdatedTime }`. Records failing even
   * the minimal parse are logged and skipped.
   */
  async changeDataCapture(
    entities: string[],
    changedSince: string
  ): Promise<QboChangeDataCaptureEntry[]> {
    const response = await this.request<QboCdcResponse>(
      "GET",
      `/cdc?entities=${encodeURIComponent(
        entities.join(",")
      )}&changedSince=${encodeURIComponent(changedSince)}`
    );

    if (response.error) {
      throwQboApiError("change data capture", response);
    }

    const changes: QboChangeDataCaptureEntry[] = [];

    for (const cdcResponse of response.data?.CDCResponse ?? []) {
      for (const queryResponse of cdcResponse?.QueryResponse ?? []) {
        if (!queryResponse || typeof queryResponse !== "object") continue;

        for (const entityName of entities) {
          const records = (queryResponse as Record<string, unknown>)[
            entityName
          ];
          if (!Array.isArray(records)) continue;

          for (const record of records) {
            const parsed = CdcRecordSchema.safeParse(record);
            if (!parsed.success) {
              logger.warning("Skipping unparseable QBO CDC record", {
                entityName,
                issues: parsed.error.issues
              });
              continue;
            }

            changes.push({
              entityName,
              id: parsed.data.Id,
              deleted: parsed.data.status === "Deleted",
              lastUpdatedTime: parsed.data.MetaData?.LastUpdatedTime ?? null
            });
          }
        }
      }
    }

    return changes;
  }

  /**
   * QBO's CDC endpoint reaches back at most 30 days; clamped to 29 to
   * keep a margin for clock skew and call latency.
   */
  readonly pullLookbackDays = 29;

  /**
   * SupportsIncrementalPull: CDC changes for every entity whose RESOLVED
   * sync config direction includes pull, normalized for the generic
   * accounting-pull-sweep cron. Push-only entities (item and
   * purchaseOrder under the defaults) never flow QBO → Carbon and are not
   * fetched. Unknown entity names are logged and dropped.
   */
  async listChanges(args: { since: string }): Promise<ListChangesResult> {
    const entityNames = (
      Object.keys(QBO_CDC_ENTITY_TYPES) as QboCdcEntityName[]
    ).filter((entityName) => {
      const entityConfig = this.getSyncConfig(QBO_CDC_ENTITY_TYPES[entityName]);
      return (
        entityConfig.enabled &&
        (entityConfig.direction === "pull-from-accounting" ||
          entityConfig.direction === "two-way")
      );
    });

    if (entityNames.length === 0) {
      return { changes: [] };
    }

    const entries = await this.changeDataCapture(entityNames, args.since);

    const changes: ProviderChange[] = [];
    for (const entry of entries) {
      const entityType =
        (QBO_CDC_ENTITY_TYPES as Record<string, AccountingEntityType>)[
          entry.entityName
        ] ?? null;
      if (!entityType) {
        logger.warning("Ignoring QBO CDC change for unmapped entity", {
          entityName: entry.entityName
        });
        continue;
      }

      // Payments (Payment / BillPayment) need the settled document to build the
      // composite entity id + dependency; CDC only carries the payment id, so
      // refetch the object.
      if (entityType === "payment") {
        const change = await this.buildPaymentChange(entry);
        if (change) changes.push(change);
        continue;
      }

      changes.push({
        entityType,
        remoteId: entry.id,
        updatedAt: entry.lastUpdatedTime,
        deleted: entry.deleted
      });
    }

    return { changes };
  }

  /**
   * Turn a CDC Payment/BillPayment entry into a `payment` ProviderChange with
   * the canonical composite id (`<invoiceId>:<paymentId>` /
   * `bill:<billId>:<paymentId>`) + a `dependsOnMapping` on the primary settled
   * document. Refetches the payment (CDC carries only the id) — the SAME
   * composite the notification-only webhook builds, so webhook + CDC dedupe on
   * the one `payment` mapping. A hard-deleted stub (`entry.deleted`) is emitted
   * as a bare-id deleted-flagged change WITHOUT refetching (the sweep turns it
   * into a void); returns null (logged) only for a live payment that settles no
   * Bill/Invoice.
   */
  private async buildPaymentChange(
    entry: QboChangeDataCaptureEntry
  ): Promise<ProviderChange | null> {
    if (entry.deleted) {
      // A hard-deleted Payment/BillPayment CDC stub carries only its bare id
      // (no lines, and a refetch would 404), so the composite entity id can't
      // be rebuilt here. Emit a deleted-flagged change carrying the BARE
      // payment id; the pull sweep resolves the composite(s) from the existing
      // payment mapping (suffix match) and enqueues the reversing void pull.
      // No dependsOnMapping — the settled document is unknown from a tombstone.
      return {
        entityType: "payment",
        remoteId: entry.id,
        updatedAt: entry.lastUpdatedTime,
        deleted: true
      };
    }

    const family = entry.entityName === "BillPayment" ? "ap" : "ar";
    const remote =
      family === "ap"
        ? await this.getBillPayment(entry.id)
        : await this.getPayment(entry.id);
    if (!remote) {
      logger.warning("QBO payment not found on refetch; skipping", {
        entityName: entry.entityName,
        id: entry.id
      });
      return null;
    }

    const built = buildQboPaymentSyncChange(remote, family);
    if (!built) {
      logger.warning("QBO payment settles no bill or invoice; skipping", {
        entityName: entry.entityName,
        id: entry.id,
        expected: family === "ap" ? "Bill" : "Invoice"
      });
      return null;
    }

    const alsoRemoteIds = getQboPaymentLinkedDocuments(
      remote,
      family === "ap" ? "Bill" : "Invoice"
    )
      .map((doc) => doc.remoteId)
      .filter((id) => id !== built.documentRemoteId);
    return {
      entityType: "payment",
      remoteId: built.entityId,
      updatedAt:
        parseQboDate(remote.MetaData?.LastUpdatedTime)?.toISOString() ??
        entry.lastUpdatedTime,
      dependsOnMapping: {
        entityType: family === "ap" ? "bill" : "invoice",
        remoteId: built.documentRemoteId,
        ...(alsoRemoteIds.length > 0 ? { alsoRemoteIds } : {})
      }
    };
  }
}

/**
 * QBO CDC entity names → Carbon entity types. `Payment` (AR) and `BillPayment`
 * (AP) both map to the single `payment` entity type — the payment syncer
 * discriminates family from the composite id / object shape.
 *
 * VERIFY(sandbox): confirm QBO CDC actually returns `BillPayment` deltas (and
 * `Payment` deltas) within the 29-day window; research says yes, but Intuit's
 * CDC-supported-entity list has historically shifted.
 */
export const QBO_CDC_ENTITY_TYPES = {
  Customer: "customer",
  Vendor: "vendor",
  Item: "item",
  Invoice: "invoice",
  Bill: "bill",
  PurchaseOrder: "purchaseOrder",
  Payment: "payment",
  BillPayment: "payment"
} as const satisfies Record<string, AccountingEntityType>;

export type QboCdcEntityName = keyof typeof QBO_CDC_ENTITY_TYPES;

/**
 * Write payload for POST /payment (Phase G AR outbound write-back). QBO
 * requires CustomerRef (the payer) and a DepositToAccountRef (the bank the
 * receipt lands in); each `Line` applies its `Amount` to an Invoice via
 * LinkedTxn. Deliberately structural (not QboCreatePayload<Qbo.Payment>) — the
 * read schema omits these write-only refs.
 */
export type QboPaymentCreatePayload = {
  CustomerRef: Qbo.Ref;
  TotalAmt: number;
  TxnDate: string;
  DepositToAccountRef: Qbo.Ref;
  /** The check or reference number, 21 characters at most. */
  PaymentRefNum?: string;
  Line: Qbo.PaymentLine[];
  /** "Carbon payment <id>": how a pull recognises a payment Carbon made. */
  PrivateNote?: string;
};

/**
 * Write payload for POST /billpayment (Phase G AP outbound write-back). QBO
 * requires VendorRef (the payee) and a PayType with the matching detail; a
 * "Check" payment carries CheckPayment.BankAccountRef (the bank the
 * disbursement clears through). Each `Line` applies its `Amount` to a Bill via
 * LinkedTxn.
 */
export type QboBillPaymentCreatePayload = {
  VendorRef: Qbo.Ref;
  TotalAmt: number;
  TxnDate: string;
  PayType: "Check";
  CheckPayment: { BankAccountRef: Qbo.Ref };
  /** The check or reference number, 21 characters at most. */
  DocNumber?: string;
  Line: Qbo.PaymentLine[];
  PrivateNote?: string;
};

/**
 * Write payload for the zero-cash `Payment` that APPLIES a CreditMemo to an
 * Invoice. QBO has no allocation endpoint: the application IS a Payment whose
 * `TotalAmt` is 0 and whose lines link the Invoice and the CreditMemo through
 * `LinkedTxn`. `CustomerRef` is required (QBO cannot infer the party from the
 * links).
 */
export type QboCreditMemoApplicationPayload = {
  CustomerRef: Qbo.Ref;
  /** Always 0 — applying a credit moves no cash. */
  TotalAmt: 0;
  TxnDate: string;
  Line: Qbo.PaymentLine[];
  CurrencyRef?: Qbo.Ref;
  /** HOME per FOREIGN unit — see toQboExchangeRate. */
  ExchangeRate?: number;
};

/**
 * Write payload for the zero-cash `BillPayment` that APPLIES a VendorCredit to
 * a Bill. `PayType` and a bank account are required by QBO even at zero cash,
 * so the caller resolves the company's configured bank/cash account and fails
 * with a clear reason when it is unset or unmapped.
 */
export type QboVendorCreditApplicationPayload = {
  VendorRef: Qbo.Ref;
  /** Always 0 — applying a credit moves no cash. */
  TotalAmt: 0;
  TxnDate: string;
  PayType: "Check";
  CheckPayment: { BankAccountRef: Qbo.Ref };
  Line: Qbo.PaymentLine[];
  CurrencyRef?: Qbo.Ref;
  /** HOME per FOREIGN unit — see toQboExchangeRate. */
  ExchangeRate?: number;
};

/**
 * Envelope returned by GET /cdc. Each CDCResponse carries one
 * QueryResponse per changed entity type; entity rows live under the
 * entity name exactly like /query — full objects for live records,
 * `{ Id, status: "Deleted", MetaData }` tombstone stubs for deletes.
 */
type QboCdcResponse = {
  CDCResponse?: Array<{
    QueryResponse?: Array<Record<string, unknown> | null>;
  } | null>;
  time?: string;
};

/**
 * Minimal identity parse of one CDC record (the pull syncers refetch full
 * objects by id): `Id`, the Deleted-stub marker, and
 * `MetaData.LastUpdatedTime` for the CDC cron's cursor math.
 */
const CdcRecordSchema = z.object({
  Id: z.string(),
  status: z.string().optional(),
  MetaData: z.object({ LastUpdatedTime: z.string().optional() }).optional()
});

/** One normalized CDC change. */
export type QboChangeDataCaptureEntry = {
  /** QBO entity name as requested, e.g. "Customer". */
  entityName: string;
  /** QBO entity Id — the remote id Carbon maps against. */
  id: string;
  /** True for QBO's `status: "Deleted"` tombstone stubs. */
  deleted: boolean;
  /** MetaData.LastUpdatedTime (ISO 8601 with offset), when present. */
  lastUpdatedTime: string | null;
};
