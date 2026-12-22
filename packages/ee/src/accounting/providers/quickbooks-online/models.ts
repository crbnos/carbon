// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { z } from "zod";

/**
 * QuickBooks Online API entity schemas. Field sets are deliberately limited
 * to what the syncers map — QBO objects carry many more fields, and zod
 * strips unknown keys on parse. Reads (`query`, GET by id) return the full
 * shape including `Id`/`SyncToken`; create payloads omit them (`SyncToken`
 * is QBO's optimistic-concurrency token — every sparse update must echo the
 * latest value back).
 */
export namespace Qbo {
  /** Reference to another QBO entity, e.g. `{ value: "42", name: "Sales" }`. */
  export const RefSchema = z.object({
    value: z.string(),
    name: z.string().optional()
  });

  export type Ref = z.infer<typeof RefSchema>;

  export const MetaDataSchema = z.object({
    CreateTime: z.string().optional(),
    LastUpdatedTime: z.string()
  });

  export type MetaData = z.infer<typeof MetaDataSchema>;

  export const EmailAddressSchema = z.object({
    Address: z.string().optional()
  });

  export type EmailAddress = z.infer<typeof EmailAddressSchema>;

  export const TelephoneNumberSchema = z.object({
    FreeFormNumber: z.string().optional()
  });

  export type TelephoneNumber = z.infer<typeof TelephoneNumberSchema>;

  export const PhysicalAddressSchema = z.object({
    Id: z.string().optional(),
    Line1: z.string().optional(),
    Line2: z.string().optional(),
    City: z.string().optional(),
    /** State/province/region, e.g. "CA". */
    CountrySubDivisionCode: z.string().optional(),
    Country: z.string().optional(),
    PostalCode: z.string().optional()
  });

  export type PhysicalAddress = z.infer<typeof PhysicalAddressSchema>;

  /**
   * QBO Customer. `DisplayName` is unique across the shared name namespace
   * (customers, vendors and employees together).
   */
  export const CustomerSchema = z.object({
    Id: z.string(),
    SyncToken: z.string(),
    DisplayName: z.string(),
    PrimaryEmailAddr: EmailAddressSchema.optional(),
    PrimaryPhone: TelephoneNumberSchema.optional(),
    BillAddr: PhysicalAddressSchema.optional(),
    Active: z.boolean().optional(),
    // Fixed when the customer is created; only with multicurrency on.
    CurrencyRef: RefSchema.optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type Customer = z.infer<typeof CustomerSchema>;

  /** QBO Vendor — same field set as Customer (separate object in QBO). */
  export const VendorSchema = z.object({
    Id: z.string(),
    SyncToken: z.string(),
    DisplayName: z.string(),
    PrimaryEmailAddr: EmailAddressSchema.optional(),
    PrimaryPhone: TelephoneNumberSchema.optional(),
    BillAddr: PhysicalAddressSchema.optional(),
    Active: z.boolean().optional(),
    // Fixed when the vendor is created; only with multicurrency on.
    CurrencyRef: RefSchema.optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type Vendor = z.infer<typeof VendorSchema>;

  /**
   * QBO Item. Carbon only ever writes `Service` or `NonInventory` — never
   * `Inventory` (QBO item-level tracking stays off; double-COGS guard).
   */
  export const ItemSchema = z.object({
    Id: z.string(),
    SyncToken: z.string(),
    /** QBO caps item names at 100 characters. */
    Name: z.string().max(100),
    Description: z.string().optional(),
    Type: z.enum(["Service", "NonInventory"]),
    Active: z.boolean().optional(),
    UnitPrice: z.number().optional(),
    PurchaseCost: z.number().optional(),
    IncomeAccountRef: RefSchema.optional(),
    ExpenseAccountRef: RefSchema.optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type Item = z.infer<typeof ItemSchema>;

  export const TaxRateDetailSchema = z.object({
    TaxRateRef: RefSchema,
    TaxTypeApplicable: z.string().optional(),
    TaxOrder: z.number().optional(),
    TaxOnTaxOrder: z.number().optional()
  });
  export const TaxRateListSchema = z.object({
    TaxRateDetail: z.array(TaxRateDetailSchema)
  });
  export const TaxCodeSchema = z.object({
    Id: z.string(),
    Name: z.string().optional(),
    Active: z.boolean().optional(),
    Taxable: z.boolean().optional(),
    TaxGroup: z.boolean().optional(),
    SalesTaxRateList: TaxRateListSchema.optional(),
    PurchaseTaxRateList: TaxRateListSchema.optional()
  });
  export type TaxCode = z.infer<typeof TaxCodeSchema>;
  export const TaxRateSchema = z.object({
    Id: z.string(),
    Name: z.string().optional(),
    Active: z.boolean().optional(),
    RateValue: z.number().optional(),
    SpecialTaxType: z.string().optional(),
    EffectiveTaxRate: z
      .array(
        z
          .object({
            EffectiveDate: z.string().optional(),
            RateValue: z.number().optional()
          })
          .passthrough()
      )
      .optional()
  });
  export type TaxRate = z.infer<typeof TaxRateSchema>;
  export const TaxLineDetailSchema = z.object({
    TaxRateRef: RefSchema,
    NetAmountTaxable: z.number(),
    PercentBased: z.literal(true),
    TaxPercent: z.number()
  });
  export type TaxLineDetail = z.infer<typeof TaxLineDetailSchema>;
  export const TxnTaxDetailSchema = z.object({
    TxnTaxCodeRef: RefSchema.optional(),
    TotalTax: z.number(),
    TaxLine: z.array(
      z.object({
        Amount: z.number(),
        DetailType: z.literal("TaxLineDetail"),
        TaxLineDetail: TaxLineDetailSchema
      })
    )
  });
  export type TxnTaxDetail = z.infer<typeof TxnTaxDetailSchema>;

  /** Whether line amounts include tax. Outside the US Carbon sends
   *  `TaxExcluded`; a US company leaves it to QuickBooks' sales tax. */
  export const GlobalTaxCalculationSchema = z.enum([
    "TaxExcluded",
    "TaxInclusive",
    "NotApplicable"
  ]);

  export const SalesItemLineDetailSchema = z.object({
    TaxCodeRef: RefSchema.optional(),
    ItemRef: RefSchema.optional(),
    Qty: z.number().optional(),
    UnitPrice: z.number().optional()
  });

  export type SalesItemLineDetail = z.infer<typeof SalesItemLineDetailSchema>;

  /**
   * Invoice line. `DetailType` stays a plain string because pulled invoices
   * include lines Carbon never writes (e.g. `SubTotalLineDetail`).
   */
  export const InvoiceLineSchema = z.object({
    Id: z.string().optional(),
    LineNum: z.number().optional(),
    Description: z.string().optional(),
    Amount: z.number(),
    DetailType: z.string(),
    SalesItemLineDetail: SalesItemLineDetailSchema.optional()
  });

  export type InvoiceLine = z.infer<typeof InvoiceLineSchema>;

  export const InvoiceSchema = z.object({
    TxnTaxDetail: TxnTaxDetailSchema.optional(),
    CurrencyRef: RefSchema.optional(),
    ExchangeRate: z.number().optional(),
    GlobalTaxCalculation: GlobalTaxCalculationSchema.optional(),
    Id: z.string(),
    SyncToken: z.string(),
    /** QBO caps DocNumber at 21 characters. */
    DocNumber: z.string().optional(),
    TxnDate: z.string().optional(), // YYYY-MM-DD
    DueDate: z.string().optional(),
    CustomerRef: RefSchema,
    Line: z.array(InvoiceLineSchema),
    TotalAmt: z.number().optional(),
    Balance: z.number().optional(),
    PrivateNote: z.string().optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type Invoice = z.infer<typeof InvoiceSchema>;

  export const AccountBasedExpenseLineDetailSchema = z.object({
    AccountRef: RefSchema,
    /** The line's tax code (a TaxCode id; `TAX`/`NON` markers in the US). */
    TaxCodeRef: RefSchema.optional(),
    /** Dimension slot target "class" (QBO Class entity) — per line on
     * expense-style transactions; `DepartmentRef` is transaction-level there
     * (only JournalEntry carries it per line). */
    ClassRef: RefSchema.optional()
  });

  export type AccountBasedExpenseLineDetail = z.infer<
    typeof AccountBasedExpenseLineDetailSchema
  >;

  export const ItemBasedExpenseLineDetailSchema = z.object({
    ItemRef: RefSchema.optional(),
    /** The line's tax code (a TaxCode id; `TAX`/`NON` markers in the US). */
    TaxCodeRef: RefSchema.optional(),
    Qty: z.number().optional(),
    UnitPrice: z.number().optional()
  });

  export type ItemBasedExpenseLineDetail = z.infer<
    typeof ItemBasedExpenseLineDetailSchema
  >;

  /**
   * Expense-style line shared by Bill and PurchaseOrder: item lines carry
   * `ItemBasedExpenseLineDetail`, non-item lines carry
   * `AccountBasedExpenseLineDetail` with the mapped account.
   */
  export const ExpenseLineSchema = z.object({
    Id: z.string().optional(),
    LineNum: z.number().optional(),
    Description: z.string().optional(),
    Amount: z.number(),
    DetailType: z.string(),
    AccountBasedExpenseLineDetail:
      AccountBasedExpenseLineDetailSchema.optional(),
    ItemBasedExpenseLineDetail: ItemBasedExpenseLineDetailSchema.optional()
  });

  export type ExpenseLine = z.infer<typeof ExpenseLineSchema>;

  export const BillSchema = z.object({
    Id: z.string(),
    SyncToken: z.string(),
    DocNumber: z.string().optional(),
    TxnDate: z.string().optional(),
    DueDate: z.string().optional(),
    VendorRef: RefSchema,
    /**
     * Which A/P account the bill is CREDITED to. Optional — most companies
     * have one A/P account and QBO implies it — but Carbon sets it on an
     * employee reimbursement so the segregated employee-payable control
     * account survives the crossing.
     *
     * PRECONDITION (Intuit): the referenced account must be a Liability
     * account whose sub-type is Payables. A Carbon employee-payable account
     * mapped to anything else is rejected by QBO; the failure surfaces on the
     * operation with Intuit's own message. VERIFY on a QBO sandbox.
     */
    APAccountRef: RefSchema.optional(),
    Line: z.array(ExpenseLineSchema),
    TxnTaxDetail: TxnTaxDetailSchema.optional(),
    GlobalTaxCalculation: GlobalTaxCalculationSchema.optional(),
    /** ISO-4217 currency ref (`{ value: "EUR" }`) — set on FX bills. */
    CurrencyRef: RefSchema.optional(),
    /** Foreign→home exchange rate — set on FX bills (omitted at rate 1). */
    ExchangeRate: z.number().optional(),
    /**
     * Transaction-level location/department (QBO location tracking). Optional,
     * and only meaningful when `Preferences.AccountingInfoPrefs.TrackDepartments`
     * is on. Transaction-level on a Bill, exactly as on a Purchase — only
     * `ClassRef` is per line.
     */
    DepartmentRef: RefSchema.optional(),
    TotalAmt: z.number().optional(),
    Balance: z.number().optional(),
    PrivateNote: z.string().optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type Bill = z.infer<typeof BillSchema>;

  export const PurchaseOrderSchema = z.object({
    Id: z.string(),
    SyncToken: z.string(),
    DocNumber: z.string().optional(),
    TxnDate: z.string().optional(),
    VendorRef: RefSchema,
    /** Email address the PO is sent to (supplier's primary contact). */
    POEmail: EmailAddressSchema.optional(),
    Line: z.array(ExpenseLineSchema),
    TxnTaxDetail: TxnTaxDetailSchema.optional(),
    GlobalTaxCalculation: GlobalTaxCalculationSchema.optional(),
    POStatus: z.enum(["Open", "Closed"]).optional(),
    TotalAmt: z.number().optional(),
    PrivateNote: z.string().optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type PurchaseOrder = z.infer<typeof PurchaseOrderSchema>;

  /**
   * Reference to a transaction counterparty (`Purchase.EntityRef`): a plain
   * ref plus the entity kind, since a Purchase can be paid to a Vendor,
   * Customer or Employee.
   */
  export const EntityRefSchema = RefSchema.extend({
    type: z.enum(["Vendor", "Customer", "Employee"]).optional()
  });

  export type EntityRef = z.infer<typeof EntityRefSchema>;

  /**
   * QBO Purchase — a bank / credit-card expense transaction. Carbon writes
   * only `PaymentType: "CreditCard"` purchases (card charges, entityType
   * "charge"): `AccountRef` is the credit-card liability account, `EntityRef`
   * the vendor, and `Credit: true` marks a card REFUND (Intuit: "If Credit is
   * Null or False, it is considered as Charge. If true, the CreditCard
   * represents a Refund"). `DepartmentRef` is transaction-level here.
   */
  export const PurchaseSchema = z.object({
    Id: z.string(),
    SyncToken: z.string(),
    PaymentType: z.enum(["Cash", "Check", "CreditCard"]),
    /** The bank / credit-card account the purchase is paid from. */
    AccountRef: RefSchema,
    EntityRef: EntityRefSchema.optional(),
    /** Only meaningful for PaymentType "CreditCard": true = refund. */
    Credit: z.boolean().optional(),
    DocNumber: z.string().optional(),
    TxnDate: z.string().optional(),
    PrivateNote: z.string().optional(),
    /** Dimension slot target "department" (QBO Department / Location). */
    DepartmentRef: RefSchema.optional(),
    /** ISO-4217 currency ref (`{ value: "EUR" }`) — set on FX purchases. */
    CurrencyRef: RefSchema.optional(),
    /** Foreign→home exchange rate — set on FX purchases (omitted at rate 1). */
    ExchangeRate: z.number().optional(),
    Line: z.array(ExpenseLineSchema),
    TotalAmt: z.number().optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type Purchase = z.infer<typeof PurchaseSchema>;

  /**
   * QBO CreditMemo — a CUSTOMER credit (AR). Carbon writes one per posted
   * customer + Credit `memo`.
   *
   * **`Line` accepts ONLY `SalesItemLine` / `GroupLine`**, and a
   * `SalesItemLineDetail` line WITHOUT an `ItemRef` has its `Amount`
   * SILENTLY IGNORED (no fault, a zero-total credit memo). `ItemAccountRef`
   * is invoice-only, so the GL account comes from the item — which is why the
   * credit-memo syncer resolves a provider-side Service item bound to the
   * memo's reason account (`core/credit-reason-item.ts`) instead of coding the
   * line to an account the way a Bill can.
   *
   * `TotalAmt` is read-only / system-calculated on QBO: it is the sum of the
   * lines, never something Carbon may set (which is also why a
   * balance-INCREASING memo has no safe representation here in v1).
   */
  export const CreditMemoSchema = z.object({
    Id: z.string(),
    SyncToken: z.string(),
    /** QBO caps DocNumber at 21 characters. */
    DocNumber: z.string().optional(),
    TxnDate: z.string().optional(), // YYYY-MM-DD
    CustomerRef: RefSchema,
    Line: z.array(InvoiceLineSchema),
    TxnTaxDetail: TxnTaxDetailSchema.optional(),
    GlobalTaxCalculation: GlobalTaxCalculationSchema.optional(),
    /** ISO-4217 currency ref (`{ value: "EUR" }`) — set on FX credit memos. */
    CurrencyRef: RefSchema.optional(),
    /** HOME per FOREIGN unit — the inverse of Carbon's rate (toQboExchangeRate). */
    ExchangeRate: z.number().optional(),
    TotalAmt: z.number().optional(),
    /** Unapplied credit remaining. */
    Balance: z.number().optional(),
    PrivateNote: z.string().optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type CreditMemo = z.infer<typeof CreditMemoSchema>;

  /**
   * QBO VendorCredit — a SUPPLIER credit (AP). Carbon writes one per posted
   * supplier + Debit `memo`.
   *
   * Unlike CreditMemo this takes an account-coded line
   * (`AccountBasedExpenseLineDetail.AccountRef`), so the memo's reason account
   * maps straight through and no provider-side item is needed.
   * `APAccountRef` is set explicitly — Intuit recommends it to avoid errors
   * when the credit is later related to a BillPayment.
   */
  export const VendorCreditSchema = z.object({
    Id: z.string(),
    SyncToken: z.string(),
    DocNumber: z.string().optional(),
    TxnDate: z.string().optional(),
    VendorRef: RefSchema,
    /** The A/P control account the credit lands on; omitted → QBO's default. */
    APAccountRef: RefSchema.optional(),
    Line: z.array(ExpenseLineSchema),
    TxnTaxDetail: TxnTaxDetailSchema.optional(),
    GlobalTaxCalculation: GlobalTaxCalculationSchema.optional(),
    CurrencyRef: RefSchema.optional(),
    /** HOME per FOREIGN unit — the inverse of Carbon's rate (toQboExchangeRate). */
    ExchangeRate: z.number().optional(),
    TotalAmt: z.number().optional(),
    Balance: z.number().optional(),
    PrivateNote: z.string().optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type VendorCredit = z.infer<typeof VendorCreditSchema>;

  /**
   * A settled transaction referenced by a payment line. QBO BillPayment lines
   * carry `LinkedTxn[{ TxnId, TxnType:"Bill" }]`; Payment lines carry
   * `TxnType:"Invoice"`. Only the id + type are used (to resolve the Carbon
   * bill/invoice via the mapping table).
   */
  export const LinkedTxnSchema = z.object({
    TxnId: z.string(),
    TxnType: z.string(),
    TxnLineId: z.string().optional()
  });

  export type LinkedTxn = z.infer<typeof LinkedTxnSchema>;

  /**
   * A single application line on a Payment / BillPayment: `Amount` is the
   * amount applied to the linked document(s). `LinkedTxn` is normally a single
   * Bill/Invoice per line, but is modeled as an array (QBO's wire shape).
   */
  export const PaymentLineSchema = z.object({
    Amount: z.number().optional(),
    LinkedTxn: z.array(LinkedTxnSchema).optional()
  });

  export type PaymentLine = z.infer<typeof PaymentLineSchema>;

  /**
   * QBO Payment (Accounts Receivable): a customer payment applied to one or
   * more Invoices via `Line[].LinkedTxn{TxnType:"Invoice"}`. Lenient — only the
   * fields the payment syncer maps are modeled; QBO returns many more.
   */
  export const PaymentSchema = z.object({
    Id: z.string(),
    SyncToken: z.string().optional(),
    TxnDate: z.string().optional(), // YYYY-MM-DD
    TotalAmt: z.number().optional(),
    CurrencyRef: RefSchema.optional(),
    ExchangeRate: z.number().optional(),
    CustomerRef: RefSchema.optional(),
    /** The check or reference number typed on the payment. */
    PaymentRefNum: z.string().optional(),
    DepositToAccountRef: RefSchema.optional(),
    PrivateNote: z.string().optional(),
    Line: z.array(PaymentLineSchema).optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type Payment = z.infer<typeof PaymentSchema>;

  /**
   * QBO BillPayment (Accounts Payable): a vendor payment applied to one or more
   * Bills via `Line[].LinkedTxn{TxnType:"Bill"}`. Same lenient contract as
   * PaymentSchema.
   */
  export const BillPaymentSchema = z.object({
    Id: z.string(),
    SyncToken: z.string().optional(),
    TxnDate: z.string().optional(),
    TotalAmt: z.number().optional(),
    CurrencyRef: RefSchema.optional(),
    ExchangeRate: z.number().optional(),
    VendorRef: RefSchema.optional(),
    /** The check number. */
    DocNumber: z.string().optional(),
    CheckPayment: z.object({ BankAccountRef: RefSchema.optional() }).optional(),
    CreditCardPayment: z
      .object({ CCAccountRef: RefSchema.optional() })
      .optional(),
    PrivateNote: z.string().optional(),
    Line: z.array(PaymentLineSchema).optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type BillPayment = z.infer<typeof BillPaymentSchema>;

  export const JournalEntryLineDetailSchema = z.object({
    /** QBO journal lines are unsigned; the side lives here. */
    PostingType: z.enum(["Debit", "Credit"]),
    AccountRef: RefSchema,
    /** Required on an A/R or A/P line: the customer or vendor it is for. */
    Entity: z
      .object({
        Type: z.enum(["Customer", "Vendor", "Employee"]),
        EntityRef: RefSchema
      })
      .optional(),
    /** Dimension slot target "class" (QBO Class entity). */
    ClassRef: RefSchema.optional(),
    /** Dimension slot target "department" (QBO Department entity). */
    DepartmentRef: RefSchema.optional()
  });

  export type JournalEntryLineDetail = z.infer<
    typeof JournalEntryLineDetailSchema
  >;

  export const JournalEntryLineSchema = z.object({
    Id: z.string().optional(),
    Description: z.string().optional(),
    /** Always positive — direction comes from PostingType. */
    Amount: z.number(),
    DetailType: z.literal("JournalEntryLineDetail"),
    JournalEntryLineDetail: JournalEntryLineDetailSchema
  });

  export type JournalEntryLine = z.infer<typeof JournalEntryLineSchema>;

  export const JournalEntrySchema = z.object({
    Id: z.string(),
    SyncToken: z.string(),
    DocNumber: z.string().optional(),
    TxnDate: z.string().optional(),
    PrivateNote: z.string().optional(),
    Line: z.array(JournalEntryLineSchema),
    MetaData: MetaDataSchema.optional()
  });

  export type JournalEntry = z.infer<typeof JournalEntrySchema>;

  /**
   * QBO Class — the class-tracking analytics entity journal lines
   * reference via `JournalEntryLineDetail.ClassRef`. Feature-gated by the
   * Intuit plan; orgs without class tracking reject the query.
   */
  export const ClassSchema = z.object({
    Id: z.string(),
    SyncToken: z.string(),
    Name: z.string(),
    FullyQualifiedName: z.string().optional(),
    Active: z.boolean().optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type Class = z.infer<typeof ClassSchema>;

  /** QBO Department (a.k.a. Location) — referenced via `DepartmentRef`. */
  export const DepartmentSchema = z.object({
    Id: z.string(),
    SyncToken: z.string(),
    Name: z.string(),
    FullyQualifiedName: z.string().optional(),
    Active: z.boolean().optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type Department = z.infer<typeof DepartmentSchema>;

  /**
   * Chart-of-accounts entry. `AcctNum` is optional in QBO; an account
   * without one has no code. `FullyQualifiedName` ("Utilities:Gas") adds
   * the parent names, which tell apart sub-accounts of one name.
   */
  export const AccountSchema = z.object({
    Id: z.string(),
    Name: z.string(),
    FullyQualifiedName: z.string().optional(),
    AcctNum: z.string().optional(),
    AccountType: z.string(),
    /** "Asset" | "Liability" | "Equity" | "Revenue" | "Expense" */
    Classification: z.string().optional(),
    Active: z.boolean().optional()
  });

  export type Account = z.infer<typeof AccountSchema>;

  /** Company profile returned by GET /companyinfo/{realmId}. */
  export const CompanyInfoSchema = z.object({
    Id: z.string(),
    SyncToken: z.string().optional(),
    CompanyName: z.string(),
    LegalName: z.string().optional(),
    Country: z.string().optional(),
    MetaData: MetaDataSchema.optional()
  });

  export type CompanyInfo = z.infer<typeof CompanyInfoSchema>;

  /** The parts of GET /preferences the connect check and the pre-flights read. */
  export const PreferencesSchema = z.object({
    CurrencyPrefs: z
      .object({
        MultiCurrencyEnabled: z.boolean().optional(),
        HomeCurrency: RefSchema.optional()
      })
      .optional(),
    TaxPrefs: z
      .object({
        UsingSalesTax: z.boolean().optional(),
        // Automated Sales Tax: QuickBooks computes US sales tax itself.
        PartnerTaxEnabled: z.boolean().optional()
      })
      .optional(),
    ProductAndServicesPrefs: z
      .object({
        QuantityOnHand: z.boolean().optional()
      })
      .optional()
      // Only a warning reads it: an odd value must not lose the currency
      // the pre-flights check.
      .catch(undefined)
  });

  export type Preferences = z.infer<typeof PreferencesSchema>;
}

/**
 * Fields every persisted QBO entity carries. Reads return them; write
 * payloads treat them per QboCreatePayload/QboUpdatePayload below.
 */
export type QboEntityFields = {
  Id: string;
  SyncToken: string;
  MetaData?: Qbo.MetaData;
};

/**
 * Create payload: QBO assigns Id/SyncToken/MetaData, so a create POST body
 * omits them.
 */
export type QboCreatePayload<T extends QboEntityFields> = Omit<
  T,
  "Id" | "SyncToken" | "MetaData"
>;

/**
 * Update payload: QBO's optimistic concurrency requires echoing the current
 * SyncToken with the target Id; MetaData stays server-owned. Updates are
 * sent sparse (only the provided fields change).
 */
export type QboUpdatePayload<T extends QboEntityFields> = QboCreatePayload<T> &
  Pick<T, "Id" | "SyncToken">;

/**
 * Parse a QBO MetaData timestamp (ISO 8601 with offset, e.g.
 * "2026-07-01T13:07:59-07:00"). Returns null for missing/invalid values.
 */
export function parseQboDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
