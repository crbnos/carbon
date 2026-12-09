// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { getLogger } from "@carbon/logger";
import type {
  CounterpartSearchKeys,
  ExternalIdentityKind,
  RemoteCandidate
} from "../../core/counterpart-types";
import type { RemoteCreateKey } from "../../core/create-key";
import { ProviderID } from "../../core/models";
import {
  TAX_DIRECTIONS,
  type TaxDirection,
  type TaxRateOption
} from "../../core/tax-mapping";
import {
  type AccountingEntityType,
  BaseProvider,
  type GlobalSyncConfig,
  type ListChangesResult,
  type ProviderCapabilities,
  type ProviderChange,
  type ProviderConfig,
  type ProviderCredentials,
  type SupportsIncrementalPull
} from "../../core/types";
import {
  AccountingApiError,
  type ApiErrorDetails,
  createOAuthClient,
  HTTPClient,
  type HttpResponse
} from "../../core/utils";
import {
  getSageBillPaymentSyncEntityId,
  getSagePaymentSyncEntityId,
  type Sage,
  toSageTaxRateOptions
} from "./models";

const logger = getLogger("ee", "accounting", "sage");

export const SAGE_API_BASE_URL = "https://api.accounting.sage.com/v3.1";
export const SAGE_AUTHORIZE_URL =
  "https://www.sageone.com/oauth2/auth/central?filter=apiv3.1";
export const SAGE_TOKEN_URL = "https://oauth.accounting.sage.com/token";

const SAGE_PAGE_SIZE = 200;
const SAGE_MAX_PAGES = 100;

// /********************************************************\
// *              Error Parsing                             *
// \********************************************************/

/**
 * Parse Sage v3.1 error payloads into `ApiErrorDetails`.
 * Sage returns either a JSON array of `{ $severity, $dataCode, $message, $source }`
 * objects or a standard OAuth `{ error, error_description }` object.
 */
export function extractSageErrorDetails(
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

  if (Array.isArray(data)) {
    const validationErrors: Array<{ field?: string; message: string }> = [];
    for (const entry of data) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      const msg =
        typeof item.$message === "string"
          ? item.$message
          : typeof item.message === "string"
            ? item.message
            : null;
      if (msg) {
        validationErrors.push({
          ...(typeof item.$source === "string" ? { field: item.$source } : {}),
          message: msg
        });
      }
      if (!details.providerErrorCode && typeof item.$dataCode === "string") {
        details.providerErrorCode = item.$dataCode;
      }
      if (!details.providerErrorType && typeof item.$severity === "string") {
        details.providerErrorType = item.$severity;
      }
    }
    if (validationErrors.length > 0) {
      details.validationErrors = validationErrors;
      details.providerMessage = validationErrors[0]!.message;
    }
    return details;
  }

  if (data && typeof data === "object") {
    const obj = data as Record<string, unknown>;
    if (typeof obj.error_description === "string") {
      details.providerMessage = obj.error_description;
      if (typeof obj.error === "string") details.providerErrorType = obj.error;
    } else if (typeof obj.$message === "string") {
      details.providerMessage = obj.$message;
    } else if (typeof obj.message === "string") {
      details.providerMessage = obj.message;
    }
  }

  return details;
}

export function throwSageApiError(
  operation: string,
  response: { error: boolean; message: string; code: number; data: unknown }
): never {
  throw new AccountingApiError(
    "sage",
    operation,
    extractSageErrorDetails(response.code, response.message, response.data)
  );
}

// /********************************************************\
// *              Sync-config constraints                   *
// \********************************************************/

export const SAGE_CARBON_OWNED_ENTITIES = [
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

export const SAGE_TWO_WAY_ENTITIES = [
  "payment"
] as const satisfies readonly AccountingEntityType[];

/** Not implemented on Sage Accounting v3.1 (matches Rillet). */
export const SAGE_UNSUPPORTED_ENTITIES = [
  "purchaseOrder",
  "salesOrder",
  "inventoryAdjustment",
  "employee"
] as const satisfies readonly AccountingEntityType[];

export function buildSageSyncConfig(
  resolved: GlobalSyncConfig
): GlobalSyncConfig {
  const entities = Object.fromEntries(
    Object.entries(resolved.entities).map(([entityType, entityConfig]) => [
      entityType,
      { ...entityConfig }
    ])
  ) as GlobalSyncConfig["entities"];

  for (const entityType of SAGE_CARBON_OWNED_ENTITIES) {
    entities[entityType] = {
      ...entities[entityType],
      direction: "push-to-accounting",
      owner: "carbon"
    };
  }

  for (const entityType of SAGE_TWO_WAY_ENTITIES) {
    entities[entityType] = {
      ...entities[entityType],
      direction: "two-way",
      owner: "accounting",
      enabled: true
    };
  }

  for (const entityType of SAGE_UNSUPPORTED_ENTITIES) {
    entities[entityType] = {
      ...entities[entityType],
      enabled: false
    };
  }

  entities.journalEntry = { ...entities.journalEntry, enabled: true };

  return { entities };
}

// /********************************************************\
// *                      Provider                          *
// \********************************************************/

function getOAuth2Credentials(
  credentials: ProviderCredentials
): Extract<ProviderCredentials, { type: "oauth2" }> {
  if (credentials.type !== "oauth2") {
    throw new Error(
      `Sage Accounting requires oauth2 credentials, received "${credentials.type}"`
    );
  }
  return credentials;
}

function getSageBusinessId(
  credentials: ProviderCredentials,
  fallbackTenantId?: string
): string | undefined {
  const { providerMetadata } = getOAuth2Credentials(credentials);
  const metadataTenantId = providerMetadata?.tenantId;
  if (typeof metadataTenantId === "string" && metadataTenantId.length > 0) {
    return metadataTenantId;
  }
  return fallbackTenantId || undefined;
}

type SageProviderConfig = ProviderConfig<{
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
  tenantId?: string;
}> & {
  id: ProviderID.SAGE;
  accessToken?: string;
  refreshToken?: string;
};

export type SageRequestOptions = RequestInit & {
  /** Override `X-Business` for this request (e.g. during OAuth connect). */
  businessId?: string;
  /** Omit `X-Business` (required for `GET /businesses`). */
  skipBusinessHeader?: boolean;
  /** Optional `Idempotency-Key` header (supported on `POST /journals`). */
  idempotencyKey?: string;
};

export class SageAccountingProvider
  extends BaseProvider
  implements SupportsIncrementalPull
{
  static override id = ProviderID.SAGE;

  override readonly capabilities: ProviderCapabilities = {
    role: "accounting",
    transport: "rest",
    supportsWebhooks: false,
    supportsJournalPush: true,
    // Sage addresses ledger accounts by UUID (`ledger_account_id`), not code.
    externalAddressing: { account: "id" },
    searchableCounterparts: ["customer", "vendor"],
    importableEntities: ["customer", "vendor"]
  };

  readonly pullLookbackDays?: number;

  http: HTTPClient;

  private readonly syncConfig: GlobalSyncConfig;

  constructor(public config: Omit<SageProviderConfig, "id">) {
    super();
    this.syncConfig = buildSageSyncConfig(config.syncConfig);
    this.http = new HTTPClient(SAGE_API_BASE_URL);
    this.auth = createOAuthClient({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      accessToken: config.accessToken,
      refreshToken: config.refreshToken,
      redirectUri: config.redirectUri,
      tokenUrl: SAGE_TOKEN_URL,
      clientAuth: "body",
      onTokenRefresh: config.onTokenRefresh,
      beforeRefresh: config.beforeRefresh,
      getAuthUrl(scopes: string[], redirectURL: string): string {
        const url = new URL(SAGE_AUTHORIZE_URL);
        url.searchParams.set("response_type", "code");
        url.searchParams.set("client_id", config.clientId);
        url.searchParams.set("redirect_uri", redirectURL);
        url.searchParams.set("scope", scopes.join(" "));
        url.searchParams.set("state", crypto.randomUUID());
        return url.toString();
      }
    });
  }

  get id(): ProviderID.SAGE {
    return ProviderID.SAGE;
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

  /**
   * Perform an authenticated Sage v3.1 request with `X-Business` scoping.
   * Refreshes once on 401 (5-minute access token TTL) and replays the request.
   */
  async request<T>(
    method: string,
    path: string,
    options?: SageRequestOptions
  ): Promise<HttpResponse<T>> {
    const credentials = this.auth.getCredentials();
    const { accessToken } = getOAuth2Credentials(credentials);
    const {
      businessId: overrideBusinessId,
      skipBusinessHeader,
      idempotencyKey,
      ...init
    } = options ?? {};

    const businessId =
      overrideBusinessId ??
      getSageBusinessId(credentials, this.config.tenantId);

    const buildHeaders = (token: string): Record<string, string> => ({
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(!skipBusinessHeader && businessId
        ? { "X-Business": businessId }
        : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      ...((init.headers ?? {}) as Record<string, string>)
    });

    const response = await this.http.request<T>(method, path, {
      ...init,
      headers: buildHeaders(accessToken)
    });

    if (response.code === 401) {
      await this.auth.refresh();
      const { accessToken: refreshedToken } = getOAuth2Credentials(
        this.auth.getCredentials()
      );
      return this.http.request<T>(method, path, {
        ...init,
        headers: buildHeaders(refreshedToken)
      });
    }

    return response;
  }

  /**
   * Drain a Sage paginated list endpoint (`$items`, `$next`), defaulting to
   * `attributes=all` and `items_per_page=200`.
   */
  async listPaginated<T>(
    path: string,
    params?: Record<string, string | number | boolean | undefined>,
    options?: Pick<SageRequestOptions, "businessId" | "skipBusinessHeader">
  ): Promise<T[]> {
    const rows: T[] = [];
    const base = new URL(path, "https://sage.local");
    if (!base.searchParams.has("attributes")) {
      base.searchParams.set("attributes", "all");
    }
    if (!base.searchParams.has("items_per_page")) {
      base.searchParams.set("items_per_page", String(SAGE_PAGE_SIZE));
    }
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value !== undefined) base.searchParams.set(key, String(value));
    }

    let page = 1;
    while (page <= SAGE_MAX_PAGES) {
      base.searchParams.set("page", String(page));
      const url = `${base.pathname}${base.search}`;
      const response = await this.request<Sage.ListEnvelope<T>>(
        "GET",
        url,
        options
      );
      if (response.error) {
        throwSageApiError(`list ${path}`, response);
      }

      const items = response.data?.$items ?? [];
      rows.push(...items);

      if (!response.data?.$next || items.length < SAGE_PAGE_SIZE) break;
      page += 1;
    }

    return rows;
  }

  // =================================================================
  // Healthcheck, Business Discovery & Reference Data
  // =================================================================

  async validate(): Promise<boolean> {
    try {
      const businesses = await this.listBusinesses();
      return businesses.length > 0;
    } catch (error) {
      logger.error("Sage Accounting validate error", { error });
      return false;
    }
  }

  /** `GET /businesses` — lists all businesses the OAuth user can access. */
  async listBusinesses(): Promise<Sage.Business[]> {
    const response = await this.request<Sage.ListEnvelope<Sage.Business>>(
      "GET",
      "/businesses",
      { skipBusinessHeader: true }
    );
    if (response.error) {
      throwSageApiError("list businesses", response);
    }
    return response.data?.$items ?? [];
  }

  /** `GET /financial_settings` — returns the business's base currency & FX flags. */
  async getFinancialSettings(
    businessId?: string
  ): Promise<Sage.FinancialSettings | null> {
    const response = await this.request<Sage.FinancialSettings>(
      "GET",
      "/financial_settings",
      { businessId }
    );
    if (response.error) {
      throwSageApiError("get financial settings", response);
    }
    return response.data ?? null;
  }

  /** Raw Sage ledger accounts (`GET /ledger_accounts?attributes=all`). */
  async listLedgerAccounts(params?: {
    visibleIn?: string;
    showIncludedInChart?: boolean;
  }): Promise<Sage.LedgerAccount[]> {
    return this.listPaginated<Sage.LedgerAccount>("/ledger_accounts", {
      visible_in: params?.visibleIn,
      show_included_in_chart: params?.showIncludedInChart
    });
  }

  /**
   * Normalized active chart of accounts (`{ id, code, name }`) for the ERP
   * Account Mapping tab. Returns `[]` on error, mirroring Xero/QBO/Rillet.
   */
  async listChartOfAccounts(): Promise<
    Array<{ id: string; code: string; name: string }>
  > {
    try {
      const accounts = await this.listLedgerAccounts({
        showIncludedInChart: true
      });
      return accounts
        .filter((account) => account.included_in_chart !== false)
        .map((account) => ({
          id: account.id,
          code:
            account.nominal_code != null
              ? String(account.nominal_code)
              : account.id,
          name:
            account.display_name ||
            account.name ||
            account.displayed_as ||
            account.id
        }));
    } catch (error) {
      logger.error("Failed to fetch Sage Accounting accounts", { error });
      return [];
    }
  }

  /** Raw Sage tax rates (`GET /tax_rates?attributes=all[&usage=sales|purchase]`). */
  async listTaxRates(usage?: TaxDirection): Promise<Sage.TaxRate[]> {
    return this.listPaginated<Sage.TaxRate>("/tax_rates", {
      usage
    });
  }

  /**
   * Normalized tax-rate mapping options for the settings Tax Rates tab and
   * syncers. Matches `QboProvider.listTaxRateOptions()`.
   */
  async listTaxRateOptions(): Promise<{
    options: TaxRateOption[];
    directions: readonly TaxDirection[];
  }> {
    const [sales, purchase] = await Promise.all([
      this.listTaxRates("sales"),
      this.listTaxRates("purchase")
    ]);
    return {
      options: toSageTaxRateOptions({ sales, purchase }),
      directions: TAX_DIRECTIONS
    };
  }

  async listTaxDirections(): Promise<readonly TaxDirection[]> {
    return TAX_DIRECTIONS;
  }

  async listBankAccounts(): Promise<Sage.BankAccount[]> {
    return this.listPaginated<Sage.BankAccount>("/bank_accounts");
  }

  async listPaymentMethods(): Promise<Sage.PaymentMethod[]> {
    return this.listPaginated<Sage.PaymentMethod>("/payment_methods");
  }

  async listProductSalesPriceTypes(): Promise<Sage.SalesPriceType[]> {
    return this.listPaginated<Sage.SalesPriceType>(
      "/product_sales_price_types"
    );
  }

  // =================================================================
  // Counterpart Search & Master-Data Import
  // =================================================================

  override async findRemoteCandidates(
    kind: ExternalIdentityKind,
    keys: CounterpartSearchKeys
  ): Promise<RemoteCandidate[]> {
    const contactTypeId: Sage.ContactTypeId | null =
      kind === "customer" ? "CUSTOMER" : kind === "vendor" ? "VENDOR" : null;
    if (!contactTypeId) return [];

    const search = keys.name?.trim();
    if (!search) return [];

    const contacts = await this.listContacts(contactTypeId, { search });
    return contacts.map((contact) => ({
      remoteId: contact.id,
      name: contact.name ?? contact.displayed_as ?? null,
      email: contact.main_contact_person?.email ?? null,
      taxId: contact.tax_number ?? null
    }));
  }

  override async listRemoteEntityIds(
    kind: ExternalIdentityKind
  ): Promise<string[]> {
    const contactTypeId: Sage.ContactTypeId | null =
      kind === "customer" ? "CUSTOMER" : kind === "vendor" ? "VENDOR" : null;
    if (!contactTypeId) return [];

    const contacts = await this.listContacts(contactTypeId);
    return contacts.map((contact) => contact.id);
  }

  // =================================================================
  // Incremental Pull (Payments)
  // =================================================================

  async listChanges(args: { since: string }): Promise<ListChangesResult> {
    const paymentConfig = this.getSyncConfig("payment");
    if (
      !paymentConfig.enabled ||
      paymentConfig.direction === "push-to-accounting"
    ) {
      return { changes: [] };
    }

    const payments = await this.listContactPayments({
      updatedOrCreatedSince: args.since
    });

    const changes: ProviderChange[] = [];
    for (const payment of payments) {
      const txType = payment.transaction_type?.id;
      const isAr =
        txType === "CUSTOMER_RECEIPT" || txType === "CUSTOMER_REFUND";
      const isAp = txType === "VENDOR_PAYMENT" || txType === "VENDOR_REFUND";
      if (!isAr && !isAp) continue;

      for (const allocation of payment.allocated_artefacts ?? []) {
        const artefactId = allocation.artefact?.id;
        if (!artefactId) continue;
        changes.push({
          entityType: "payment",
          remoteId: isAr
            ? getSagePaymentSyncEntityId(artefactId, payment.id)
            : getSageBillPaymentSyncEntityId(artefactId, payment.id),
          updatedAt: payment.updated_at ?? payment.created_at ?? null,
          dependsOnMapping: {
            entityType: isAr ? "invoice" : "bill",
            remoteId: artefactId
          }
        });
      }
    }

    return { changes };
  }

  // =================================================================
  // Generic & Typed Entity CRUD
  // =================================================================

  async getEntity<T>(resource: string, id: string): Promise<T | null> {
    const response = await this.request<T>(
      "GET",
      `/${resource}/${encodeURIComponent(id)}`
    );
    if (response.error) {
      if (response.code === 404) return null;
      throwSageApiError(`get ${resource} ${id}`, response);
    }
    return response.data ?? null;
  }

  async createEntity<T>(
    resource: string,
    rootKey: string,
    payload: unknown,
    opts?: { idempotencyKey?: RemoteCreateKey | string }
  ): Promise<T> {
    const response = await this.request<T>("POST", `/${resource}`, {
      body: JSON.stringify({ [rootKey]: payload }),
      idempotencyKey: opts?.idempotencyKey
    });
    if (response.error || !response.data) {
      throwSageApiError(`create ${resource}`, response);
    }
    return response.data;
  }

  async updateEntity<T>(
    resource: string,
    id: string,
    rootKey: string,
    payload: unknown
  ): Promise<T> {
    const response = await this.request<T>(
      "PUT",
      `/${resource}/${encodeURIComponent(id)}`,
      { body: JSON.stringify({ [rootKey]: payload }) }
    );
    if (response.error || !response.data) {
      throwSageApiError(`update ${resource} ${id}`, response);
    }
    return response.data;
  }

  async deleteEntity(
    resource: string,
    id: string,
    body?: unknown
  ): Promise<void> {
    const response = await this.request<unknown>(
      "DELETE",
      `/${resource}/${encodeURIComponent(id)}`,
      body !== undefined ? { body: JSON.stringify(body) } : undefined
    );
    if (response.error && response.code !== 404) {
      throwSageApiError(`delete ${resource} ${id}`, response);
    }
  }

  // Contacts
  listContacts(
    contactTypeId: Sage.ContactTypeId,
    params?: { search?: string; updatedOrCreatedSince?: string }
  ): Promise<Sage.Contact[]> {
    return this.listPaginated<Sage.Contact>("/contacts", {
      contact_type_id: contactTypeId,
      search: params?.search,
      updated_or_created_since: params?.updatedOrCreatedSince
    });
  }
  getContact(id: string): Promise<Sage.Contact | null> {
    return this.getEntity<Sage.Contact>("contacts", id);
  }
  createContact(payload: Sage.ContactPayload): Promise<Sage.Contact> {
    return this.createEntity<Sage.Contact>("contacts", "contact", payload);
  }
  updateContact(
    id: string,
    payload: Partial<Sage.ContactPayload>
  ): Promise<Sage.Contact> {
    return this.updateEntity<Sage.Contact>("contacts", id, "contact", payload);
  }

  // Products (non-stock items — Carbon owns inventory valuation)
  listProducts(params?: { search?: string }): Promise<Sage.Product[]> {
    return this.listPaginated<Sage.Product>("/products", {
      search: params?.search
    });
  }
  getProduct(id: string): Promise<Sage.Product | null> {
    return this.getEntity<Sage.Product>("products", id);
  }
  createProduct(payload: Sage.ProductPayload): Promise<Sage.Product> {
    return this.createEntity<Sage.Product>("products", "product", payload);
  }
  updateProduct(
    id: string,
    payload: Partial<Sage.ProductPayload>
  ): Promise<Sage.Product> {
    return this.updateEntity<Sage.Product>("products", id, "product", payload);
  }

  // Sales Invoices
  listSalesInvoices(params?: {
    search?: string;
    contactId?: string;
    updatedOrCreatedSince?: string;
  }): Promise<Sage.SalesInvoice[]> {
    return this.listPaginated<Sage.SalesInvoice>("/sales_invoices", {
      search: params?.search,
      contact_id: params?.contactId,
      updated_or_created_since: params?.updatedOrCreatedSince
    });
  }
  getSalesInvoice(id: string): Promise<Sage.SalesInvoice | null> {
    return this.getEntity<Sage.SalesInvoice>("sales_invoices", id);
  }
  createSalesInvoice(
    payload: Sage.SalesInvoicePayload,
    idempotencyKey?: RemoteCreateKey
  ): Promise<Sage.SalesInvoice> {
    return this.createEntity<Sage.SalesInvoice>(
      "sales_invoices",
      "sales_invoice",
      payload,
      { idempotencyKey }
    );
  }
  updateSalesInvoice(
    id: string,
    payload: Partial<Sage.SalesInvoicePayload>
  ): Promise<Sage.SalesInvoice> {
    return this.updateEntity<Sage.SalesInvoice>(
      "sales_invoices",
      id,
      "sales_invoice",
      payload
    );
  }
  voidSalesInvoice(id: string, voidReason = "Voided in Carbon"): Promise<void> {
    return this.deleteEntity("sales_invoices", id, { void_reason: voidReason });
  }

  // Purchase Invoices (Bills)
  listPurchaseInvoices(params?: {
    search?: string;
    contactId?: string;
    updatedOrCreatedSince?: string;
  }): Promise<Sage.PurchaseInvoice[]> {
    return this.listPaginated<Sage.PurchaseInvoice>("/purchase_invoices", {
      search: params?.search,
      contact_id: params?.contactId,
      updated_or_created_since: params?.updatedOrCreatedSince
    });
  }
  getPurchaseInvoice(id: string): Promise<Sage.PurchaseInvoice | null> {
    return this.getEntity<Sage.PurchaseInvoice>("purchase_invoices", id);
  }
  createPurchaseInvoice(
    payload: Sage.PurchaseInvoicePayload,
    idempotencyKey?: RemoteCreateKey
  ): Promise<Sage.PurchaseInvoice> {
    return this.createEntity<Sage.PurchaseInvoice>(
      "purchase_invoices",
      "purchase_invoice",
      payload,
      { idempotencyKey }
    );
  }
  updatePurchaseInvoice(
    id: string,
    payload: Partial<Sage.PurchaseInvoicePayload>
  ): Promise<Sage.PurchaseInvoice> {
    return this.updateEntity<Sage.PurchaseInvoice>(
      "purchase_invoices",
      id,
      "purchase_invoice",
      payload
    );
  }
  voidPurchaseInvoice(
    id: string,
    voidReason = "Voided in Carbon"
  ): Promise<void> {
    return this.deleteEntity("purchase_invoices", id, {
      void_reason: voidReason
    });
  }

  // Journals
  listJournals(params?: {
    fromDate?: string;
    toDate?: string;
    updatedOrCreatedSince?: string;
  }): Promise<Sage.Journal[]> {
    return this.listPaginated<Sage.Journal>("/journals", {
      from_date: params?.fromDate,
      to_date: params?.toDate,
      updated_or_created_since: params?.updatedOrCreatedSince
    });
  }
  getJournal(id: string): Promise<Sage.Journal | null> {
    return this.getEntity<Sage.Journal>("journals", id);
  }
  createJournal(
    payload: Sage.JournalPayload,
    idempotencyKey?: RemoteCreateKey
  ): Promise<Sage.Journal> {
    return this.createEntity<Sage.Journal>("journals", "journal", payload, {
      idempotencyKey
    });
  }
  deleteJournal(id: string): Promise<void> {
    return this.deleteEntity("journals", id);
  }

  // Contact Payments
  listContactPayments(params?: {
    contactId?: string;
    updatedOrCreatedSince?: string;
  }): Promise<Sage.ContactPayment[]> {
    return this.listPaginated<Sage.ContactPayment>("/contact_payments", {
      contact_id: params?.contactId,
      updated_or_created_since: params?.updatedOrCreatedSince
    });
  }
  getContactPayment(id: string): Promise<Sage.ContactPayment | null> {
    return this.getEntity<Sage.ContactPayment>("contact_payments", id);
  }
  createContactPayment(
    payload: Sage.ContactPaymentPayload,
    idempotencyKey?: RemoteCreateKey
  ): Promise<Sage.ContactPayment> {
    return this.createEntity<Sage.ContactPayment>(
      "contact_payments",
      "contact_payment",
      payload,
      { idempotencyKey }
    );
  }
  deleteContactPayment(id: string): Promise<void> {
    return this.deleteEntity("contact_payments", id);
  }

  // Sales Credit Notes (Credit Memos)
  listSalesCreditNotes(params?: {
    contactId?: string;
    updatedOrCreatedSince?: string;
  }): Promise<Sage.SalesCreditNote[]> {
    return this.listPaginated<Sage.SalesCreditNote>("/sales_credit_notes", {
      contact_id: params?.contactId,
      updated_or_created_since: params?.updatedOrCreatedSince
    });
  }
  getSalesCreditNote(id: string): Promise<Sage.SalesCreditNote | null> {
    return this.getEntity<Sage.SalesCreditNote>("sales_credit_notes", id);
  }
  createSalesCreditNote(
    payload: Sage.SalesCreditNotePayload,
    idempotencyKey?: RemoteCreateKey
  ): Promise<Sage.SalesCreditNote> {
    return this.createEntity<Sage.SalesCreditNote>(
      "sales_credit_notes",
      "sales_credit_note",
      payload,
      { idempotencyKey }
    );
  }
  voidSalesCreditNote(
    id: string,
    voidReason = "Voided in Carbon"
  ): Promise<void> {
    return this.deleteEntity("sales_credit_notes", id, {
      void_reason: voidReason
    });
  }

  // Purchase Credit Notes (Supplier Credits)
  listPurchaseCreditNotes(params?: {
    contactId?: string;
    updatedOrCreatedSince?: string;
  }): Promise<Sage.PurchaseCreditNote[]> {
    return this.listPaginated<Sage.PurchaseCreditNote>(
      "/purchase_credit_notes",
      {
        contact_id: params?.contactId,
        updated_or_created_since: params?.updatedOrCreatedSince
      }
    );
  }
  getPurchaseCreditNote(id: string): Promise<Sage.PurchaseCreditNote | null> {
    return this.getEntity<Sage.PurchaseCreditNote>("purchase_credit_notes", id);
  }
  createPurchaseCreditNote(
    payload: Sage.PurchaseCreditNotePayload,
    idempotencyKey?: RemoteCreateKey
  ): Promise<Sage.PurchaseCreditNote> {
    return this.createEntity<Sage.PurchaseCreditNote>(
      "purchase_credit_notes",
      "purchase_credit_note",
      payload,
      { idempotencyKey }
    );
  }
  voidPurchaseCreditNote(
    id: string,
    voidReason = "Voided in Carbon"
  ): Promise<void> {
    return this.deleteEntity("purchase_credit_notes", id, {
      void_reason: voidReason
    });
  }

  // Other Payments / Receipts (Card Charges & Refunds)
  listOtherPayments(params?: {
    transactionTypeId?: Sage.OtherPaymentTransactionTypeId;
    contactId?: string;
    updatedOrCreatedSince?: string;
  }): Promise<Sage.OtherPayment[]> {
    return this.listPaginated<Sage.OtherPayment>("/other_payments", {
      transaction_type_id: params?.transactionTypeId,
      contact_id: params?.contactId,
      updated_or_created_since: params?.updatedOrCreatedSince
    });
  }
  getOtherPayment(id: string): Promise<Sage.OtherPayment | null> {
    return this.getEntity<Sage.OtherPayment>("other_payments", id);
  }
  createOtherPayment(
    payload: Sage.OtherPaymentPayload,
    idempotencyKey?: RemoteCreateKey
  ): Promise<Sage.OtherPayment> {
    return this.createEntity<Sage.OtherPayment>(
      "other_payments",
      "other_payment",
      payload,
      { idempotencyKey }
    );
  }
  deleteOtherPayment(id: string): Promise<void> {
    return this.deleteEntity("other_payments", id);
  }
}
