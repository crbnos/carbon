// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { Constants } from "@carbon/database";
import type { GateLevel } from "@carbon/database/access";
import { Permissions } from "@carbon/database/access";
import {
  classOfAccountType,
  incomeBalanceOf
} from "@carbon/database/account-import";
import { CASH_FLOW_CATEGORIES } from "@carbon/database/cash-flow";
import { isReportDate, postingYearRefusal } from "@carbon/utils/accounting";
import { isValidIban, isValidSwiftBic } from "@carbon/utils/bank";
import { dateYearRangeMessage, isDateInYearRange } from "@carbon/utils/date";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  itemLedgerDocumentTypes,
  itemLedgerTypes
} from "~/modules/inventory/inventory.models";
import {
  customFieldValues,
  months,
  migrationBatchFields
} from "~/modules/shared/shared.models";

const bankCurrency = z.string().trim().length(3).toUpperCase();
const bankDate = z.iso.date().refine(isReportDate, "Invalid posting date");

export const bankAccountInput = z.object({
  id: z.string().min(1).optional(),
  glAccountId: z.string().min(1),
  name: z.string().trim().min(1).max(200),
  currencyCode: bankCurrency,
  institutionName: z.string().trim().max(200).nullish(),
  accountNumberLast4: z
    .string()
    .regex(/^\d{4}$/)
    .nullish(),
  iban: z.string().trim().refine(isValidIban, "Invalid IBAN").nullish(),
  swiftBic: z.string().trim().refine(isValidSwiftBic, "Invalid BIC").nullish(),
  openingStatementDate: bankDate,
  openingStatementBalance: z.number(),
  reconciliationRequired: z.boolean().optional()
});

export const bankAccountFormValidator = bankAccountInput
  .omit({ id: true, iban: true, swiftBic: true })
  .extend({
    institutionName: zfd
      .text(bankAccountInput.shape.institutionName)
      .transform((value) => value || null),
    accountNumberLast4: zfd
      .text(bankAccountInput.shape.accountNumberLast4)
      .transform((value) => value ?? null),
    openingStatementBalance: zfd.numeric(
      bankAccountInput.shape.openingStatementBalance
    ),
    reconciliationRequired: zfd.checkbox()
  });

const bankFeedId = z.string().trim().min(1).max(512);
const bankFeedMapping = z.object({
  connectionId: bankFeedId,
  accountRef: bankFeedId,
  bankAccountId: bankFeedId,
  startDate: bankDate
});

export const bankFeedAction = z.discriminatedUnion("intent", [
  z.object({ intent: z.literal("link"), connectionId: bankFeedId.optional() }),
  z.object({
    intent: z.literal("exchange"),
    publicToken: z.string().min(1).max(2048)
  }),
  z.object({
    intent: z.literal(["repair", "accounts", "disconnect"]),
    connectionId: bankFeedId
  }),
  bankFeedMapping.extend({ intent: z.literal("preview") }),
  bankFeedMapping.extend({
    intent: z.literal("connect"),
    previewKey: bankFeedId
  }),
  z.object({ intent: z.literal(["sync", "unlink"]), feedId: bankFeedId }),
  z.object({
    intent: z.literal("resolve"),
    reviewId: bankFeedId,
    resolution: z.string().trim().min(1).max(1000)
  })
]);

export function bankFeedGate(
  intent: "view" | z.infer<typeof bankFeedAction>["intent"]
) {
  const reconciliation = Permissions.Accounting.BankReconciliation;
  const level =
    intent === "view"
      ? reconciliation.View
      : intent === "resolve" || intent === "unlink" || intent === "disconnect"
        ? reconciliation.Full
        : reconciliation.Create;
  return Permissions.all(
    Permissions.Accounting.CompanyBankAccounts.View,
    level
  );
}

/** Overlapping feeds need stable IDs to distinguish two identical charges
 * split across calls. File imports can use occurrence order. */
export const bankStatementLinesInput = z.object({
  bankAccountId: z.string().min(1),
  dryRun: z.boolean(),
  lines: z
    .array(
      z.object({
        externalId: z
          .string()
          .trim()
          .min(1)
          .max(512)
          .refine(
            (id) => !/^(NONREF|NOTPROVIDED|N\/A)$/i.test(id),
            "A stable transaction ID is required"
          ),
        transactionDate: bankDate,
        valueDate: bankDate.nullish(),
        amount: z.number(),
        currencyCode: bankCurrency,
        counterpartyName: z.string().trim().max(500).nullish(),
        memo: z.string().trim().max(4096).nullish(),
        reference: z.string().trim().max(512).nullish(),
        checkNumber: z.string().trim().max(128).nullish()
      })
    )
    .min(1)
    .max(500)
});

const statementColumn = z.string().trim().min(1).max(200);
export const bankStatementFileInput = z.object({
  bankAccountId: z.string().min(1),
  format: z.enum(Constants.public.Enums.bankStatementFormat).exclude(["API"]),
  content: z
    .string()
    .min(1)
    .max(2 * 1024 * 1024),
  dryRun: z.boolean(),
  csvMapping: z
    .object({
      dateColumn: statementColumn,
      amountColumn: statementColumn,
      externalIdColumn: statementColumn.optional(),
      descriptionColumn: statementColumn.optional(),
      currencyColumn: statementColumn.optional(),
      accountNumberColumn: statementColumn.optional(),
      checkNumberColumn: statementColumn.optional(),
      referenceColumn: statementColumn.optional(),
      amountSignConvention: z.enum(["standard", "inverted"]).optional(),
      dateFormat: z.enum(["ISO", "MDY", "DMY"]).optional()
    })
    .optional()
});

export const undoBankStatementGate = Permissions.all(
  Permissions.Accounting.BankReconciliation.Full,
  Permissions.Accounting.CompanyBankAccounts.View
);

export const bankStatementImportKey = z.object({
  bankAccountId: bankStatementFileInput.shape.bankAccountId,
  bankStatementId: z.string().min(1)
});

const csvColumns = bankStatementFileInput.shape.csvMapping.unwrap();
export const bankStatementFormValidator = bankStatementFileInput
  .omit({ dryRun: true })
  .extend({
    intent: z.enum(["preview", "import"]),
    reviewed: zfd.checkbox(),
    csvMapping: csvColumns
      .extend({
        externalIdColumn: zfd.text(csvColumns.shape.externalIdColumn),
        descriptionColumn: zfd.text(csvColumns.shape.descriptionColumn),
        currencyColumn: zfd.text(csvColumns.shape.currencyColumn),
        accountNumberColumn: zfd.text(csvColumns.shape.accountNumberColumn),
        checkNumberColumn: zfd.text(csvColumns.shape.checkNumberColumn),
        referenceColumn: zfd.text(csvColumns.shape.referenceColumn)
      })
      .optional()
  })
  .refine(({ intent, reviewed }) => intent === "preview" || reviewed, {
    path: ["reviewed"],
    message: "Review the account and transactions before importing."
  });

export const newBankReconciliationInput = z.object({
  bankAccountId: z.string().min(1),
  statementDate: bankDate,
  endingStatementBalance: z.number()
});

export const bankReconciliationInput = z.object({
  bankAccountId: z.string().min(1),
  id: z.string().min(1)
});

export const bankBalanceCorrectionInput = bankReconciliationInput.extend({
  expectedEndingStatementBalance: z.number(),
  endingStatementBalance: z.number(),
  statementReference: z
    .string()
    .trim()
    .min(1, "Enter the statement reference.")
    .max(200, "Use up to 200 characters for the statement reference."),
  reason: z
    .string()
    .trim()
    .min(1, "Enter the reason for the correction.")
    .max(500, "Use up to 500 characters for the reason.")
});

export const bankBalanceCorrectionFormValidator = bankBalanceCorrectionInput
  .omit({ id: true })
  .extend({
    expectedEndingStatementBalance: zfd.numeric(z.number()),
    endingStatementBalance: zfd.numeric(
      z.number({ error: "Enter the corrected ending balance." })
    )
  });

// An opening selection has to explain the entire difference in one operation.
// Postgres receives one array for the read and bounded batches for the writes.
const openingLineIds = z
  .array(z.string().min(1))
  .refine((ids) => new Set(ids).size === ids.length, "Select each line once.");
const bankLineIds = openingLineIds.min(1).max(500);
export const bankMatchInput = bankReconciliationInput.extend({
  statementLineIds: bankLineIds,
  journalLineIds: bankLineIds
});

const openingBankItem = bankStatementLinesInput.shape.lines.element
  .pick({
    externalId: true,
    transactionDate: true,
    amount: true,
    reference: true,
    checkNumber: true
  })
  .extend({ description: z.string().trim().min(1).max(500) });

export const openingBankItemsInput = z
  .object({
    bankAccountId: bankReconciliationInput.shape.bankAccountId,
    dryRun: z.boolean(),
    items: z.array(openingBankItem).max(500).optional(),
    replaceStagedItems: z.boolean().optional(),
    journalLineIds: openingLineIds.optional(),
    expectedJournalLineIds: openingLineIds.min(1).optional()
  })
  .refine(
    (input) => !!input.items !== !!input.journalLineIds,
    "Provide either imported items or existing ledger lines."
  )
  .refine(
    (input) =>
      input.replaceStagedItems ? !!input.items : input.items?.length !== 0,
    "Only an explicit replacement can clear staged opening items."
  )
  .refine(
    (input) =>
      input.expectedJournalLineIds
        ? !!input.journalLineIds
        : input.journalLineIds?.length !== 0,
    "Only a replacement can clear an existing ledger selection."
  );

export const bankReconciliationDetailInput = bankReconciliationInput.extend({
  openingPage: z.number().int().min(1).max(100000).optional(),
  includeSuggestions: z.boolean().optional()
});

export const bankReconciliationFormValidator =
  newBankReconciliationInput.extend({
    endingStatementBalance: zfd.numeric(
      newBankReconciliationInput.shape.endingStatementBalance
    )
  });

export const bankReconciliationKeyValidator = bankReconciliationInput.omit({
  id: true
});
export const bankMatchFormValidator = bankReconciliationKeyValidator.extend({
  statementLineIds: zfd.repeatable(bankLineIds),
  journalLineIds: zfd.repeatable(bankLineIds)
});
export const openingBankItemsFormValidator =
  bankReconciliationKeyValidator.extend({
    journalLineIds: zfd.repeatable(openingLineIds),
    expectedJournalLineIds: zfd.repeatable(openingLineIds.min(1)).optional()
  });
export const bankUnmatchFormValidator = bankReconciliationKeyValidator.extend({
  matchId: z.string().min(1)
});

export const macrsPropertyClasses = [
  "3",
  "5",
  "7",
  "10",
  "15",
  "20",
  "27.5",
  "39"
] as const;

export const macrsConventions = ["Half-Year", "Mid-Quarter"] as const;

/**
 * What every read of journal lines needs on top of its own page: the ledger
 * drawers, the General Ledger, the Tie-Out's General Ledger link, a sync
 * tie-out cell and the Production report's Lines.
 */
export const journalLinesReadGate = Permissions.Accounting.JournalEntries.View;

/**
 * What a close report needs. A read's gate also admits View on any other
 * accounting page and on the item pages (`readGate`), so a close report, which
 * reads as the system, checks this page itself.
 */
export const reportingViewGate = Permissions.Accounting.Reporting.View;

/** Government Contracting 5a: FAR 31.201-6 allowability of an account. */
export const accountAllowabilities = [
  "Allowable",
  "Expressly Unallowable",
  "Mutually Agreed Unallowable",
  "Directly Associated Unallowable"
] as const satisfies readonly Database["public"]["Enums"]["accountAllowability"][];

/** Government Contracting 5a: the element of cost an account reports in. */
export const elementsOfCost = [
  "Labor",
  "Material",
  "Subcontract",
  "Other Direct",
  "Travel"
] as const satisfies readonly Database["public"]["Enums"]["elementOfCost"][];

export const accountTypes = Constants.public.Enums.accountType;
export const consolidatedRateTypes = Constants.public.Enums.glConsolidatedRate;

const costLedgerTypes = [
  "Direct Cost",
  "Revaluation",
  "Rounding",
  "Indirect Cost",
  "Variance",
  "Total"
] as const;

export const journalLineDocumentType = [
  "Receipt",
  "Invoice",
  "Credit Memo",
  "Blanket Order",
  "Return Order"
] as const;

export const incomeBalanceTypes = Constants.public.Enums.glIncomeBalance;
export const accountClassTypes = Constants.public.Enums.glAccountClass;

export const financialReportColumns = ["month", "quarter", "year"] as const;

/** Pin/unpin toggle on the reports hub (/x/accounting/reports) */
export const reportPinValidator = z.object({
  reportKey: z.string().min(1),
  pinned: z.enum(["true", "false"])
});

const reportDateParam = z
  .string()
  .refine(isReportDate)
  .optional()
  .catch(undefined);

/**
 * URL search params for the /x/reports financial statements. Parsed with
 * safeParse in the loaders — invalid params fall back to defaults rather than
 * failing the report. A date that is not a report date (`isReportDate`)
 * reads as absent, so the loader uses its default for that date only and keeps
 * the other params.
 */
export const financialReportParamsValidator = z.object({
  companies: z.string().optional(),
  startDate: reportDateParam,
  endDate: reportDateParam,
  columns: z.enum(financialReportColumns).catch("month").default("month"),
  showTranslated: z
    .string()
    .optional()
    .transform((v) => v === "true")
});

// -- Dimensional analytics (pivot) reports --

export const analyticsReportKeys = [
  "revenue",
  "expenses",
  "assets",
  "inventory-change",
  "scrap"
] as const;
export type AnalyticsReportKey = (typeof analyticsReportKeys)[number];

/**
 * Account scope: exactly one selector. "scrapAccounts" resolves at runtime to
 * accountDefault.scrapAccount (getScrapAccountIds in accounting.service.ts).
 */
export type AnalyticsAccountScope =
  | { classes: (typeof accountClassTypes)[number][] }
  | { types: (typeof accountTypes)[number][] }
  | { source: "scrapAccounts" };

export type AnalyticsReportDefinition = {
  key: AnalyticsReportKey;
  accountScope: AnalyticsAccountScope;
  // Row selections applied when the URL has no pivot params. Entries use the
  // "et:<entityType>" alias the analytics loader resolves to a dimension id.
  defaultRows: string[];
};

export const analyticsReports: Record<
  AnalyticsReportKey,
  AnalyticsReportDefinition
> = {
  revenue: {
    key: "revenue",
    accountScope: { classes: ["Revenue"] },
    defaultRows: ["et:Customer"]
  },
  expenses: {
    key: "expenses",
    accountScope: { classes: ["Expense"] },
    defaultRows: ["et:Location"]
  },
  assets: {
    key: "assets",
    accountScope: { classes: ["Asset"] },
    defaultRows: ["et:Location"]
  },
  "inventory-change": {
    key: "inventory-change",
    accountScope: { types: ["Inventory"] },
    defaultRows: ["et:Location"]
  },
  scrap: {
    key: "scrap",
    accountScope: { source: "scrapAccounts" },
    defaultRows: ["et:ScrapReason"]
  }
};

export const pivotMeasures = ["amount", "quantity", "count"] as const;
export type PivotMeasure = (typeof pivotMeasures)[number];

/**
 * Purchases report — grouping fields (columns on the purchase invoice line /
 * its header), NOT journal dimensions. The purchases pivot RPC resolves each
 * to a value id; the report reuses the shared PivotState (rows/columnAxis hold
 * these field keys).
 */
export const purchaseGroupingFields = [
  "supplier",
  "supplierType",
  "item",
  "itemPostingGroup",
  "costCenter"
] as const;
export type PurchaseGroupingField = (typeof purchaseGroupingFields)[number];

export const pivotColumnAxisValidator = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("period"),
    bucket: z.enum(financialReportColumns)
  }),
  z.object({ type: z.literal("dimension"), dimensionId: z.string().min(1) })
]);
export type PivotColumnAxis = z.infer<typeof pivotColumnAxisValidator>;

/**
 * Pivot state, encoded in the URL as:
 *   rows    = comma-separated dimension ids (or "et:<entityType>" aliases), max 2
 *   col     = "period:month|quarter|year" or "dim:<dimensionId>"
 *   measure = amount|quantity|count; pct=1 for percent-of-column-total
 *   filters = URL-encoded JSON [{dimensionId, valueIds}]
 *   accounts = comma-separated account ids narrowing the report's account scope
 *   sort    = "<columnKey|__total__|__label__>:asc|desc" (row sort; omit for the
 *             default ABS(measure) descending)
 *   startDate/endDate — same params ReportFilters writes
 */
export const pivotStateValidator = z.object({
  rows: z.array(z.string().min(1)).max(2).default([]),
  columnAxis: pivotColumnAxisValidator.default({
    type: "period",
    bucket: "month"
  }),
  measure: z.enum(pivotMeasures).default("amount"),
  percentOfTotal: z.boolean().default(false),
  // Row sort. null (the default) means ABS(measure) descending, Unassigned last.
  sort: z
    .object({
      key: z.string().min(1),
      direction: z.enum(["asc", "desc"])
    })
    .nullable()
    .default(null),
  filters: z
    .array(
      z.object({
        dimensionId: z.string().min(1),
        valueIds: z.array(z.string()).min(1)
      })
    )
    .default([]),
  // Optional narrowing to specific accounts WITHIN the report's account scope
  // (base classes/types define the universe; these intersect it).
  accountIds: z.array(z.string().min(1)).default([])
});
export type PivotState = z.infer<typeof pivotStateValidator>;

/**
 * Overlay the client-only display params (`measure` / `pct` / `sort`) from the
 * URL onto a loader-derived PivotState. The analytics report loaders skip
 * revalidation when only these change (see `revalidateIgnoringPivotDisplay`), so
 * the route component re-derives them here to stay in sync without a refetch.
 * A server-affecting change always re-runs the loader, so the passed `state` is
 * the correct base (saved view / default) for any display param absent from the
 * URL — including after the user clears a sort.
 */
export function applyPivotDisplayParams(
  state: PivotState,
  searchParams: URLSearchParams
): PivotState {
  const measureParam = searchParams.get("measure");
  const measure = (pivotMeasures as readonly string[]).includes(
    measureParam ?? ""
  )
    ? (measureParam as PivotMeasure)
    : state.measure;

  const pctParam = searchParams.get("pct");
  const percentOfTotal =
    pctParam !== null ? pctParam === "1" : state.percentOfTotal;

  const sortParam = searchParams.get("sort");
  let sort = state.sort;
  if (sortParam !== null) {
    const separator = sortParam.lastIndexOf(":");
    const key = separator > 0 ? sortParam.slice(0, separator) : "";
    const direction = separator > 0 ? sortParam.slice(separator + 1) : "";
    sort =
      key && (direction === "asc" || direction === "desc")
        ? { key, direction }
        : state.sort;
  }

  return { ...state, measure, percentOfTotal, sort };
}

// -- Close reports: Sales Detail and Production --

const reportListInput = {
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  search: z.string().nullable().optional(),
  filters: z
    .array(
      z.object({
        column: z.string(),
        operator: z.string(),
        value: z.string().optional()
      })
    )
    .optional()
};

/** The period and the filters of a close report. Both dates are inclusive. */
export const reportPeriodInput = z.object(reportListInput);

/** A close report's list: its period, filters, order and page. */
export const reportRowsInput = z.object({
  ...reportListInput,
  sorts: z
    .array(z.object({ sortBy: z.string(), sortAsc: z.boolean() }))
    .optional(),
  limit: z
    .number()
    .int()
    .positive()
    .describe("Rows per page. Left out, the read is not paged.")
    .optional(),
  offset: z.number().int().nonnegative().default(0)
});

/** The close reports that save views, by their key on the Reports page. */
export const closeReportKeys = ["sales-detail", "production"] as const;
export type CloseReportKey = (typeof closeReportKeys)[number];

/** The tabs of each close report, as `tab` in its URL. The first is the default. */
export const closeReportTabs = {
  "sales-detail": ["lines", "customers", "tie-out"],
  production: ["summary", "jobs", "items", "lines", "exceptions", "tie-out"]
} as const satisfies Record<CloseReportKey, readonly string[]>;

/** A close report's saved view: one tab's filters, order and columns. */
export const closeReportViewValidator = z.object({
  tab: z.string(),
  filters: z.array(z.string()),
  sorts: z.array(z.string()),
  columnOrder: z.array(z.string()),
  columnPinning: z.object({
    left: z.array(z.string()).optional(),
    right: z.array(z.string()).optional()
  }),
  columnVisibility: z.record(z.string(), z.boolean())
});
export type CloseReportView = z.infer<typeof closeReportViewValidator>;

export const reportViewVisibilities = ["Private", "Company"] as const;

/**
 * Save-view modal on the analytics and close reports. `config` is JSON: the
 * route action parses it with the report's own validator.
 */
export const reportViewValidator = z.object({
  id: zfd.text(z.string().optional()),
  reportKey: z.enum([...analyticsReportKeys, ...closeReportKeys]),
  name: z
    .string()
    .min(1, { message: "Name is required" })
    .max(100, { message: "Name must be 100 characters or fewer" }),
  visibility: z.enum(reportViewVisibilities, {
    error: "Visibility is required"
  }),
  config: z.string().min(2, { message: "Config is required" })
});

export const groupAccountValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    name: z.string().trim().min(1, { message: "Name is required" }),
    parentId: zfd.text(z.string().optional()),
    accountType: z
      .enum(accountTypes, {
        error: "Account type is required"
      })
      .optional(),
    incomeBalance: z.enum(incomeBalanceTypes, {
      error: "Income balance is required"
    }),
    class: z.enum(accountClassTypes, {
      error: "Class is required"
    })
  })
  .superRefine((account, ctx) => {
    if (accountClassMatchesIncomeBalance(account)) return;
    ctx.addIssue({
      code: "custom",
      path: ["class"],
      message:
        incomeBalanceOf(account.class) === "Balance Sheet"
          ? "Asset, Liability and Equity are Balance Sheet accounts"
          : "Revenue and Expense are Income Statement accounts"
    });
  });

export const moveAccountValidator = z.object({
  id: z.string().min(1),
  parentId: zfd.text(z.string().optional())
});

/** Asset, Liability and Equity are Balance Sheet accounts; Revenue and
 *  Expense are Income Statement accounts. */
export function accountClassMatchesIncomeBalance(account: {
  class: (typeof accountClassTypes)[number];
  incomeBalance: string;
}) {
  return account.incomeBalance === incomeBalanceOf(account.class);
}

/** The form sends "" to clear. An omitted field keeps the stored override. */
export const cashFlowCategoryInput = z
  .enum(CASH_FLOW_CATEGORIES)
  .or(z.literal("").transform(() => null))
  .nullish();

function checkAccountFields(
  account: {
    accountType?: (typeof accountTypes)[number];
    class: string;
    cashFlowCategory?: string | null;
    incomeBalance: string;
    isGroup?: boolean;
  },
  ctx: z.RefinementCtx
) {
  if (
    !account.isGroup &&
    account.accountType &&
    classOfAccountType(account.accountType) !== account.class
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["accountType"],
      message: "Choose an account type that matches the account class"
    });
  }
  if (
    account.cashFlowCategory &&
    (account.isGroup || account.incomeBalance !== "Balance Sheet")
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["cashFlowCategory"],
      message:
        "Only balance sheet posting accounts can have a cash flow category"
    });
  }
}

export const accountWriteInput = z
  .looseObject({
    number: z.string().min(1).nullable().optional(),
    name: z.string().min(1),
    parentId: z.string().optional(),
    isGroup: z.boolean().optional(),
    accountType: z.enum(accountTypes).optional(),
    incomeBalance: z.enum(incomeBalanceTypes),
    class: z.enum(accountClassTypes),
    consolidatedRate: z.enum(consolidatedRateTypes),
    cashFlowCategory: cashFlowCategoryInput,
    customFields: customFieldValues.optional()
  })
  .superRefine(checkAccountFields)
  .refine(accountClassMatchesIncomeBalance, {
    message:
      "Asset, Liability and Equity are Balance Sheet accounts. Revenue and Expense are Income Statement accounts",
    path: ["class"]
  });

export const accountValidator = groupAccountValidator
  .safeExtend({
    number: z.string().min(1, { message: "Number is required" }).nullish(),
    isGroup: zfd.checkbox(),
    consolidatedRate: z.enum(consolidatedRateTypes),
    cashFlowCategory: cashFlowCategoryInput,
    // Empty keeps the stored value; a new account takes the column default,
    // Allowable.
    allowability: zfd.text(z.enum(accountAllowabilities).optional()),
    unallowableReason: zfd.text(z.string().trim().optional()),
    elementOfCost: zfd.text(z.enum(elementsOfCost).optional())
  })
  .superRefine(checkAccountFields)
  .refine((account) => account.isGroup || !!account.accountType, {
    message: "Account type is required for ledger accounts",
    path: ["accountType"]
  });

export const fiscalYearSettingsValidator = z.object({
  startMonth: z.enum(months, {
    error: "Start month is required"
  }),
  taxStartMonth: z.enum(months, {
    error: "Tax start month is required"
  })
});

export const journalLineValidator = z.object({
  postingDate: zfd.text(z.string().optional()),
  accountId: z.string().min(1, { message: "Account is required" }),
  description: z.string().optional(),
  amount: z.number(),
  documentType: z.union([z.enum(journalLineDocumentType), z.undefined()]),
  documentId: z.string().optional(),
  externalDocumentId: z.string().optional()
});

export const currencyValidator = z.object({
  id: zfd.text(z.string().optional()),
  code: z.string().trim().min(1, { message: "Code is required" }),
  decimalPlaces: zfd.numeric(z.number().min(0).max(4)),
  historicalExchangeRate: zfd.numeric(
    z.number().positive({ message: "Rate must be positive" }).optional()
  )
});

/**
 * The currency drawer saves its config and its exchange rate with one button.
 * The rate is pinned as an override only when it differs from the rate in
 * effect, so saving the config never freezes the market rate.
 */
export const currencyFormValidator = currencyValidator.extend({
  rate: zfd.numeric(
    z.number().positive({ message: "Rate must be positive" }).optional()
  ),
  // The rate the drawer opened with. A submitted rate equal to it was not
  // edited, so it is never pinned — even if the market moved meanwhile.
  displayedRate: zfd.numeric(z.number().optional())
});

export const exchangeRateOverrideValidator = z.object({
  currencyCode: z.string().trim().min(1, { message: "Currency is required" }),
  rate: zfd.numeric(z.number().positive({ message: "Rate must be positive" }))
});

export const defaultBalanceSheetAccountValidator = z.object({
  rawMaterialsAccount: z.string().min(1, {
    message: "Raw materials account is required"
  }),
  finishedGoodsAccount: z.string().min(1, {
    message: "Finished goods account is required"
  }),
  goodsReceivedNotInvoicedAccount: z.string().min(1, {
    message: "GR/IR clearing account is required"
  }),
  workInProgressAccount: z.string().min(1, {
    message: "Work in progress account is required"
  }),
  // Optional: a project with no account of its own and no default refuses
  // its charges with a message that names this field.
  projectWorkInProgressAccount: z.string().optional(),
  receivablesAccount: z.string().min(1, {
    message: "Receivables account is required"
  }),
  bankCashAccount: z.string().min(1, {
    message: "Bank cash account is required"
  }),
  bankLocalCurrencyAccount: z.string().min(1, {
    message: "Bank local currency account is required"
  }),
  bankForeignCurrencyAccount: z.string().min(1, {
    message: "Bank foreign currency account is required"
  }),
  assetAquisitionCostAccount: z.string().min(1, {
    message: "Aquisition cost account is required"
  }),
  assetAquisitionCostOnDisposalAccount: z.string().min(1, {
    message: "Aquisition cost on disposal account is required"
  }),
  accumulatedDepreciationAccount: z.string().min(1, {
    message: "Accumulated depreciation account is required"
  }),
  accumulatedDepreciationOnDisposalAccount: z.string().min(1, {
    message: "Accumulated depreciation on disposal account is required"
  }),
  prepaymentAccount: z.string().min(1, {
    message: "Prepayment account is required"
  }),
  supplierPrepaymentAccount: z.string().min(1, {
    message: "Supplier prepayment account is required"
  }),
  payablesAccount: z.string().min(1, {
    message: "Payables account is required"
  }),
  // Optional BY DESIGN: the column is nullable with a runtime fallback to
  // `payablesAccount`, and a required field would break saves on every company
  // whose chart has no Employee Reimbursements Payable account.
  employeeReimbursementsPayableAccount: z.string().optional(),
  taxReceivedAccount: z.string().min(1, {
    message: "Tax Received account is required"
  }),
  taxPaidAccount: z.string().min(1, {
    message: "Tax Paid account is required"
  }),
  reverseChargeSalesTaxPayableAccount: z.string().min(1, {
    message: "Reverse charge sales tax payable account is required"
  }),
  retainedEarningsAccount: z.string().min(1, {
    message: "Retained earnings account is required"
  }),
  currencyTranslationAccount: z.string().min(1, {
    message: "Currency translation account is required"
  }),
  deferredTaxLiabilityAccountId: z.string().min(1, {
    message: "Deferred tax liability account is required"
  }),
  // Optional here: a company may not have the account yet. The accounting
  // enable wizard's readiness step requires it.
  migrationClearingAccount: z.string().optional(),
  deferredRevenueAccount: z.string().optional(),
  contractLossProvisionAccount: z.string().optional(),
  contractAssetAccount: z.string().optional(),
  netInvestmentInLeasesAccount: z.string().optional(),
  rightOfUseAssetAccount: z.string().optional(),
  accumulatedRightOfUseAmortizationAccount: z.string().optional(),
  leaseLiabilityAccount: z.string().optional()
});

export const defaultIncomeAcountValidator = z.object({
  salesAccount: z.string().min(1, { message: "Sales account is required" }),
  salesShippingRevenueAccount: z
    .string()
    .min(1, {
      message: "Shipping revenue account is required"
    })
    .optional(),
  salesDiscountAccount: z.string().min(1, {
    message: "Sales discount account is required"
  }),
  costOfGoodsSoldAccount: z.string().min(1, {
    message: "Cost of goods sold account is required"
  }),
  purchaseVarianceAccount: z.string().min(1, {
    message: "Purchase price variance account is required"
  }),
  inventoryAdjustmentVarianceAccount: z.string().min(1, {
    message: "Inventory adjustment variance account is required"
  }),
  scrapAccount: z.string().optional(),
  materialVarianceAccount: z.string().min(1, {
    message: "Material usage variance account is required"
  }),
  laborAndMachineVarianceAccount: z.string().min(1, {
    message: "Labor & machine variance account is required"
  }),
  overheadVarianceAccount: z.string().min(1, {
    message: "Overhead variance account is required"
  }),
  lotSizeVarianceAccount: z.string().min(1, {
    message: "Lot size variance account is required"
  }),
  subcontractingVarianceAccount: z.string().min(1, {
    message: "Subcontracting variance account is required"
  }),
  laborAbsorptionAccount: z.string().min(1, {
    message: "Labor absorption account is required"
  }),
  overheadAbsorptionAccount: z.string().optional(),
  indirectCostAccount: z.string().min(1, {
    message: "Indirect cost account is required"
  }),
  maintenanceAccount: z.string().min(1, {
    message: "Maintenance account is required"
  }),
  projectExpenseAccount: z.string().optional(),
  warrantyExpenseAccount: z.string().optional(),
  costOfServiceAccount: z.string().optional(),
  serviceRevenueAccount: z.string().optional(),
  assetDepreciationExpenseAccount: z.string().min(1, {
    message: "Depreciation expense account is required"
  }),
  assetGainOnDisposalAccount: z.string().min(1, {
    message: "Gain on disposal account is required"
  }),
  assetLossOnDisposalAccount: z.string().min(1, {
    message: "Loss on disposal account is required"
  }),
  serviceChargeAccount: z.string().min(1, {
    message: "Service charge account is required"
  }),
  interestAccount: z.string().min(1, {
    message: "Interest account is required"
  }),
  supplierPaymentDiscountAccount: z.string().min(1, {
    message: "Supplier payment discount account is required"
  }),
  customerPaymentDiscountAccount: z.string().min(1, {
    message: "Customer payment discount account is required"
  }),
  customerWriteOffAccount: z.string().min(1, {
    message: "Customer write-off account is required"
  }),
  supplierWriteOffAccount: z.string().min(1, {
    message: "Supplier write-off account is required"
  }),
  realizedExchangeGainAccount: z.string().min(1, {
    message: "Realized exchange gain account is required"
  }),
  realizedExchangeLossAccount: z.string().min(1, {
    message: "Realized exchange loss account is required"
  }),
  roundingAccount: z.string().min(1, {
    message: "Rounding account is required"
  }),
  deferredTaxExpenseAccountId: z.string().min(1, {
    message: "Deferred tax expense account is required"
  }),
  rentalIncomeAccount: z.string().optional(),
  leaseRevenueAccount: z.string().optional(),
  leaseInterestIncomeAccount: z.string().optional(),
  operatingLeaseExpenseAccount: z.string().optional(),
  variableLeaseExpenseAccount: z.string().optional(),
  rightOfUseAmortizationExpenseAccount: z.string().optional(),
  leaseInterestExpenseAccount: z.string().optional()
});

export const defaultAccountValidator =
  defaultBalanceSheetAccountValidator.merge(defaultIncomeAcountValidator);

export const paymentTermsCalculationMethod = [
  "Net",
  "End of Month",
  "Day of Month"
] as const;

export const paymentTermValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" }),
  daysDue: zfd.numeric(
    z
      .number()
      .min(0, { message: "Days due must be greater than or equal to 0" })
  ),
  daysDiscount: zfd.numeric(
    z
      .number()
      .min(0, { message: "Days discount must be greater than or equal to 0" })
  ),
  discountPercentage: zfd.numeric(
    z
      .number()
      .min(0, {
        message: "Discount percent must be greater than or equal to 0"
      })
      .max(100, {
        message: "Discount percent must be less than or equal to 100"
      })
  ),
  calculationMethod: z.enum(["Net", "End of Month", "Day of Month"], {
    error: "Calculation method is required"
  })
});

export const costLedgerValidator = z.object({
  postingDate: zfd.text(z.string().optional()),
  itemLedgerType: z.enum(itemLedgerTypes),
  costLedgerType: z.enum(costLedgerTypes),
  adjustment: z.boolean(),
  documentType: z.union([z.enum(itemLedgerDocumentTypes), z.undefined()]),
  documentId: z.string().optional(),
  itemId: zfd.text(z.string()),
  quantity: z.number(),
  cost: z.number(),
  costPostedToGL: z.number()
});

export const costCenterValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" }),
  parentCostCenterId: zfd.text(z.string().optional()),
  ownerId: z.string().min(1, { message: "Owner is required" })
});

export const intercompanyTransactionStatuses = [
  "Unmatched",
  "Matched",
  "Eliminated"
] as const;

export const intercompanyEliminationRoles = [
  "Control",
  "Revenue",
  "COGS",
  "Capitalization"
] as const;

function refinePostingYear(date: string, ctx: z.RefinementCtx) {
  const message = postingYearRefusal(date);
  if (message) ctx.addIssue({ code: "custom", message });
}

/** The `.refine` of an intercompany transaction: its debit and credit lines name two accounts. */
export const distinctIntercompanyAccounts = {
  check: (input: { debitAccountId: string; creditAccountId: string }) =>
    input.debitAccountId !== input.creditAccountId,
  params: {
    path: ["creditAccountId"],
    message: "Debit and credit account must be different"
  }
};

/** The source company is the one the transaction is booked in, never an input. */
export const intercompanyTransactionValidator = z
  .object({
    targetCompanyId: z
      .string()
      .min(1, { message: "Target company is required" }),
    amount: zfd.numeric(
      z.number().positive({ message: "Amount must be positive" })
    ),
    currencyCode: z.string().min(1, { message: "Currency is required" }),
    description: z.string().min(1, { message: "Description is required" }),
    debitAccountId: z.string().min(1, { message: "Debit account is required" }),
    creditAccountId: z
      .string()
      .min(1, { message: "Credit account is required" }),
    postingDate: zfd.text(z.string().superRefine(refinePostingYear).optional())
  })
  .refine(
    distinctIntercompanyAccounts.check,
    distinctIntercompanyAccounts.params
  );

export const journalEntrySourceTypes = [
  "Manual",
  "Opening Balance",
  "Historical",
  "Purchase Receipt",
  "Purchase Invoice",
  "Purchase Return",
  "Purchase Return Shipment",
  "Sales Invoice",
  "Sales Shipment",
  "Sales Return",
  "Sales Return Receipt",
  "Sales Return Shipment",
  "Transfer Receipt",
  "Inventory Adjustment",
  "Production Order",
  "Job Consumption",
  "Job Receipt",
  "Production Event",
  "Job Close",
  "Maintenance Event",
  "Timesheet",
  "Project Issue",
  "Project Expense",
  "Project Transfer",
  "Burden",
  "Project Close",
  "Service Order",
  "Service Job",
  "Asset Depreciation",
  "Asset Disposal",
  "Asset Transfer",
  "Payment",
  "Credit Memo",
  "Debit Memo",
  "Non-Conformance",
  "Inbound Inspection",
  "Charge",
  "Reimbursement",
  "Revenue Recognition",
  "Lease",
  "Lease Run"
] as const;

/**
 * Provisional: written before the accounting cutover, counts nowhere.
 * Superseded: a Provisional journal dated before the cutover.
 */
export const journalEntryStatuses = Constants.public.Enums.journalEntryStatus;

export const periodCloseStatuses = ["Open", "Locked", "Closed"] as const;

export const revenueScheduleTypes = [
  "Deferral",
  "Accrual",
  "Interest",
  "Cost Relief",
  "Loss Provision",
  "Amortization"
] as const;

export const revenueScheduleStatuses = ["Planned", "Posted"] as const;

export const accountingPeriodTransitionValidator = z.object({
  intent: z.enum(["lock", "unlock", "close", "reopen"]),
  periodId: z.string().min(1, { message: "Period is required" })
});

export const generateFiscalYearPeriodsValidator = z.object({
  intent: z.literal("generate"),
  fiscalYear: zfd.numeric(z.number().int().min(2000).max(2200)),
  // The month the dialog showed the range from.
  startMonth: zfd.numeric(z.number().int().min(1).max(12))
});

// --- NetSuite-style period close checklist ---------------------------------
export const periodCloseTaskTypes = ["Auto", "Action", "Manual"] as const;
export const periodCloseTaskSeverities = ["Blocker", "Warning"] as const;
export const periodCloseTaskStatuses = ["Open", "Done", "Skipped"] as const;

/**
 * Complete an Action/Manual checklist task (Auto tasks are system-evaluated).
 */
export const closeTaskCompleteValidator = z.object({
  intent: z.literal("completeTask"),
  taskId: z.string().min(1, { message: "Task is required" }),
  notes: zfd.text(z.string().optional())
});

/**
 * Skip a Warning/Manual task — a non-empty reason is always required, and the
 * service additionally rejects skipping Blocker tasks.
 */
export const closeTaskSkipValidator = z.object({
  intent: z.literal("skipTask"),
  taskId: z.string().min(1, { message: "Task is required" }),
  skippedReason: z
    .string()
    .trim()
    .min(1, { message: "A reason is required to skip a task" })
});

/**
 * Add an ad-hoc task to a single period's checklist (definitionId stays null).
 */
export const addCloseTaskValidator = z.object({
  intent: z.literal("addTask"),
  periodId: z.string().min(1, { message: "Period is required" }),
  name: z.string().trim().min(1, { message: "Name is required" }),
  taskType: z.enum(periodCloseTaskTypes, {
    error: "Task type is required"
  }),
  required: zfd.checkbox(),
  assigneeId: zfd.text(z.string().optional())
});

/** Create/update a company-level close task definition (template row). */
export const periodCloseTaskDefinitionValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" }),
  taskType: z.enum(periodCloseTaskTypes, {
    error: "Task type is required"
  }),
  autoCheckKey: zfd.text(z.string().optional()),
  sortOrder: zfd.numeric(z.number().int().min(0)),
  required: zfd.checkbox(),
  severity: zfd.text(z.enum(periodCloseTaskSeverities).optional()),
  active: zfd.checkbox(),
  defaultAssigneeId: zfd.text(z.string().optional())
});

export const journalLineInput = z.object({
  /** The stored line this one edits; a line without one is inserted. */
  id: z.string().optional(),
  accountId: z.string(),
  description: z.string().optional(),
  debit: z.number(),
  credit: z.number(),
  dimensions: z
    .array(z.object({ dimensionId: z.string(), valueId: z.string() }))
    .optional()
});

export const journalEntryValidator = z.object({
  id: zfd.text(z.string().optional()),
  description: z.string().optional(),
  postingDate: z
    .string()
    .min(1, { message: "Posting date is required" })
    .superRefine(refinePostingYear)
});

/** Reverse Entry: the reversal's posting date. */
export const journalEntryReverseValidator = z.object({
  postingDate: z
    .string()
    .min(1, { message: "Reversal date is required" })
    .pipe(z.iso.date({ message: "Use a real date in YYYY-MM-DD form" }))
});

export const journalEntryLineValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    journalEntryId: zfd.text(z.string().optional()),
    accountId: z.string().min(1, { message: "Account is required" }),
    description: z.string().optional(),
    debit: zfd.numeric(z.number().min(0)),
    credit: zfd.numeric(z.number().min(0))
  })
  .refine((data) => !(data.debit > 0 && data.credit > 0), {
    message: "A line cannot have both debit and credit",
    path: ["credit"]
  })
  .refine((data) => data.debit > 0 || data.credit > 0, {
    message: "Either debit or credit is required",
    path: ["debit"]
  });

export const dimensionEntityTypes = [
  "CostCenter",
  "Custom",
  "Customer",
  "CustomerType",
  "Department",
  "Employee",
  "FixedAssetClass",
  "Item",
  "ItemPostingGroup",
  "Location",
  "Process",
  "Project",
  "ProjectElement",
  "ScrapReason",
  "Supplier",
  "SupplierType",
  "WorkCenter"
] as const;

export const dimensionValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" }),
  entityType: z.enum(dimensionEntityTypes, {
    error: "Entity type is required"
  }),
  active: zfd.checkbox(),
  required: zfd.checkbox(),
  dimensionValues: z.string().min(1).array().optional()
});

// -- Fixed Asset Models --

/**
 * Construction in progress (a CIP asset class, Attach Job, Capitalize, Complete
 * To → Asset Under Construction) is built but hidden until it returns with
 * projects. Off: no CIP class is listed or offered, so no asset can reach
 * Under Construction from the app, and the actions and filters for it are not
 * shown. The engines and schema are untouched.
 */
export const CONSTRUCTION_IN_PROGRESS_ENABLED = false;

export const fixedAssetStatuses = [
  "Draft",
  "Active",
  "Fully Depreciated",
  "Disposed",
  "Under Construction"
] as const;

/** The statuses a filter offers; Under Construction only with CIP shown. */
export const visibleFixedAssetStatuses = fixedAssetStatuses.filter(
  (status) =>
    CONSTRUCTION_IN_PROGRESS_ENABLED || status !== "Under Construction"
);

export const fleetStatuses = [
  "Available",
  "Reserved",
  "On Rent",
  "In Maintenance",
  "Under Construction",
  "Sold",
  "Returned to Stock"
] as const;

/** The fleet statuses a filter offers; Under Construction only with CIP shown. */
export const visibleFleetStatuses = fleetStatuses.filter(
  (status) =>
    CONSTRUCTION_IN_PROGRESS_ENABLED || status !== "Under Construction"
);

export const depreciationMethods = [
  "Straight Line",
  "Declining Balance",
  "Units of Production"
] as const;

export const taxDepreciationMethods = [
  "Straight Line",
  "Declining Balance",
  "MACRS"
] as const;

export const disposalMethods = ["Sale", "Scrapping"] as const;

export const fixedAssetClassValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" }),
  description: z.string().optional(),
  depreciationMethod: z.enum(depreciationMethods, {
    error: "Depreciation method is required"
  }),
  usefulLifeMonths: zfd.numeric(
    z.number().int().positive({ message: "Useful life must be positive" })
  ),
  residualValuePercent: zfd.numeric(
    z
      .number()
      .min(0, { message: "Residual value must be >= 0" })
      .max(100, { message: "Residual value must be <= 100" })
  ),
  assetAccountId: z.string().min(1, { message: "Asset account is required" }),
  accumulatedDepreciationAccountId: z
    .string()
    .min(1, { message: "Accumulated depreciation account is required" }),
  depreciationExpenseAccountId: z
    .string()
    .min(1, { message: "Depreciation expense account is required" }),
  writeOffAccountId: z
    .string()
    .min(1, { message: "Write-off account is required" }),
  writeDownAccountId: z
    .string()
    .min(1, { message: "Write-down account is required" }),
  gainOnDisposalAccountId: z
    .string()
    .min(1, { message: "Gain on disposal account is required" }),
  lossOnDisposalAccountId: z
    .string()
    .min(1, { message: "Loss on disposal account is required" }),
  taxDepreciationMethod: z.preprocess(
    (val) => (val === "" ? null : val),
    z.enum(taxDepreciationMethods).nullable().optional()
  ),
  taxUsefulLifeMonths: zfd.numeric(
    z.number().int().positive().nullable().optional()
  ),
  taxResidualValuePercent: zfd.numeric(
    z.number().min(0).max(100).nullable().optional()
  ),
  macrsPropertyClass: z.enum(macrsPropertyClasses).nullable().optional(),
  macrsConvention: z.enum(macrsConventions).nullable().optional(),
  bonusDepreciationPercent: zfd.numeric(
    z.number().min(0).max(100).nullable().optional()
  )
});

export const fixedAssetValidator = z.object({
  id: zfd.text(z.string().optional()),
  fixedAssetClassId: z.string().min(1, { message: "Asset class is required" }),
  name: z.string().trim().min(1, { message: "Name is required" }),
  description: z.string().optional(),
  serialNumber: z.string().optional(),
  depreciationMethod: z.enum(depreciationMethods, {
    error: "Depreciation method is required"
  }),
  usefulLifeMonths: zfd.numeric(
    z.number().int().positive({ message: "Useful life must be positive" })
  ),
  residualValuePercent: zfd.numeric(
    z
      .number()
      .min(0, { message: "Residual value must be >= 0" })
      .max(100, { message: "Residual value must be <= 100" })
  ),
  assetLifetimeUsage: zfd.numeric(z.number().positive().optional()),
  locationId: zfd.text(z.string().optional()),
  workCenterId: zfd.text(z.string().optional()),
  taxDepreciationMethod: z.preprocess(
    (val) => (val === "" ? null : val),
    z.enum(taxDepreciationMethods).nullable().optional()
  ),
  taxUsefulLifeMonths: zfd.numeric(
    z.number().int().positive().nullable().optional()
  ),
  taxResidualValuePercent: zfd.numeric(
    z.number().min(0).max(100).nullable().optional()
  ),
  macrsPropertyClass: z.preprocess(
    (val) => (val === "" ? null : val),
    z.enum(macrsPropertyClasses).nullable().optional()
  ),
  macrsConvention: z.preprocess(
    (val) => (val === "" ? null : val),
    z.enum(macrsConventions).nullable().optional()
  ),
  bonusDepreciationPercent: zfd.numeric(
    z.number().min(0).max(100).nullable().optional()
  )
});

export const fixedAssetRegisterValidator = z.object({
  acquisitionCost: zfd.numeric(
    z.number().positive({ message: "Acquisition cost must be positive" })
  ),
  acquisitionDate: z
    .string()
    .min(1, { message: "Acquisition date is required" })
    .refine(isDateInYearRange, { message: dateYearRangeMessage }),
  accumulatedDepreciation: zfd.numeric(
    z.number().min(0, { message: "Accumulated depreciation must be >= 0" })
  ),
  depreciationStartDate: z
    .string()
    .min(1, { message: "Depreciation start date is required" })
    .refine(isDateInYearRange, { message: dateYearRangeMessage })
});

export const depreciationRunValidator = z.object({
  periodEnd: z.string().min(1, { message: "Period end date is required" })
});

export const revenueRecognitionRunValidator = z.object({
  periodEnd: z.string().min(1, { message: "Period end is required" })
});

export const fixedAssetUsageLogValidator = z.object({
  fixedAssetId: z.string().min(1, { message: "Asset is required" }),
  periodStart: z.string().min(1, { message: "Period start is required" }),
  periodEnd: z.string().min(1, { message: "Period end is required" }),
  unitsProduced: zfd.numeric(
    z.number().positive({ message: "Units must be positive" })
  )
});

export const fixedAssetDisposalValidator = z.object({
  disposalDate: z.string().min(1, { message: "Disposal date is required" })
});

export const fixedAssetCapitalizeValidator = z.object({
  fixedAssetClassId: z.string().min(1, { message: "Asset class is required" }),
  itemId: z.string().min(1, { message: "Item is required" }),
  trackedEntityId: z.string().min(1, { message: "Tracked entity is required" }),
  locationId: z.string().min(1, { message: "Location is required" }),
  storageUnitId: zfd.text(z.string().optional()),
  transferDate: z.string().min(1, { message: "Transfer date is required" }),
  name: zfd.text(z.string().optional()),
  // Only for a unit inventory carries at nothing: what it cost, and the
  // account that value was booked to when it was spent.
  cost: zfd.numeric(
    z.number().positive({ message: "Cost must be more than zero" }).optional()
  ),
  offsetAccountId: zfd.text(z.string().optional())
});

export const fixedAssetAdjustCostValidator = z.object({
  amount: zfd.numeric(
    z.number().positive({ message: "The increase must be more than zero" })
  ),
  offsetAccountId: zfd.text(z.string().optional()),
  locationId: z.string().min(1, { message: "Location is required" }),
  transferDate: z.string().min(1, { message: "Transfer date is required" })
});

export const fixedAssetReturnToInventoryValidator = z.object({
  transferDate: z.string().min(1, { message: "Transfer date is required" }),
  locationId: z.string().min(1, { message: "Location is required" }),
  storageUnitId: zfd.text(z.string().optional())
});

export const fixedAssetAttachJobValidator = z.object({
  jobId: z.string().min(1, { message: "Job is required" })
});

export const fixedAssetCapitalizeCipValidator = z.object({
  toClassId: z.string().min(1, { message: "Asset class is required" }),
  inServiceDate: z.string().min(1, { message: "In-service date is required" })
});

export const fixedAssetPlaceInServiceValidator = z.object({
  inServiceDate: z.iso.date({ message: "In-service date is required" })
});

export const fixedAssetOutOfServiceValidator = z.object({
  reason: z.string().trim().min(1, { message: "Reason is required" })
});

const cutoverDateField = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: "Cutover date is required" });

/** The accounting cutover date the enable wizard works against. */
export const activationCutoverValidator = z.object({
  cutoverDate: cutoverDateField
});

/** The prior system's trial balance as of the day before the cutover. `lines`
 *  is a JSON array of `{ accountId, debit, credit }` from the form's hidden
 *  input; rows with neither a debit nor a credit are dropped. */
export const openingTrialBalanceValidator = z.object({
  cutoverDate: cutoverDateField,
  lines: z.string().transform((val, ctx) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(val);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid lines" });
      return z.NEVER;
    }
    if (!Array.isArray(parsed)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid lines" });
      return z.NEVER;
    }
    const result: Array<{ accountId: string; debit: number; credit: number }> =
      [];
    for (const row of parsed) {
      const { accountId, debit, credit } = (row ?? {}) as {
        accountId?: unknown;
        debit?: unknown;
        credit?: unknown;
      };
      if (typeof accountId !== "string" || accountId.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "A trial balance row is missing its account"
        });
        return z.NEVER;
      }
      const amounts = [debit ?? 0, credit ?? 0];
      if (
        amounts.some(
          (amount) =>
            typeof amount !== "number" || !Number.isFinite(amount) || amount < 0
        )
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "A trial balance row has an invalid debit or credit"
        });
        return z.NEVER;
      }
      const [rowDebit, rowCredit] = amounts as [number, number];
      if (rowDebit !== 0 || rowCredit !== 0) {
        result.push({ accountId, debit: rowDebit, credit: rowCredit });
      }
    }
    return result;
  })
});

/** The prior system's trial balance as a CSV (`accountNumber, debit, credit`),
 *  uploaded in the wizard. The route action parses it and maps the account
 *  numbers to accounts. */
export const openingTrialBalanceImportValidator = z.object({
  cutoverDate: cutoverDateField,
  csv: z.string().min(1, { message: "The CSV file is empty" })
});

/** Ignore an invoice on Migration Clearing, or stop ignoring it. */
export const cutoverIgnoredInvoiceValidator = z.object({
  cutoverDate: cutoverDateField,
  invoiceId: z.string().min(1, { message: "Invoice is required" }),
  ignored: z.enum(["true", "false"]).transform((value) => value === "true")
});

/** The Inventory step's opening cost of a FIFO or LIFO item; an empty unit
 *  cost clears it. */
export const cutoverItemCostValidator = z.object({
  itemId: z.string().min(1, { message: "Item is required" }),
  unitCost: zfd.numeric(z.number().min(0).optional())
});

/** A trial balance step action that needs only the cutover date: apply
 *  Carbon's totals, or pull the provider's trial balance. */
export const cutoverStepValidator = z.object({
  cutoverDate: cutoverDateField
});

/** The enable: the cutover date and the company name typed to confirm. */
export const activateAccountingValidator = z.object({
  cutoverDate: cutoverDateField,
  confirmation: z
    .string()
    .trim()
    .min(1, { message: "Type the company name to confirm" })
});

/** An asset's accumulated depreciation at the cutover, set in the wizard. */
export const cutoverAccumulatedDepreciationValidator = z.object({
  fixedAssetId: z.string().min(1, { message: "Asset is required" }),
  accumulatedDepreciation: zfd.numeric(
    z
      .number()
      .min(0, { message: "Accumulated depreciation must be zero or more" })
  )
});

/** Business refusal threshold for a journal's debits-vs-credits drift — looser
 *  than EPSILON because multi-currency entries carry real cross-rate residuals.
 *  Shared by the manual-JE validator, the period-close checklist and the
 *  journal entry form, so none of them disagrees about which journals are
 *  unbalanced. */
export const JOURNAL_BALANCE_TOLERANCE = 0.001;

/**
 * Journal source types that only their period run may reverse: a plain
 * reversal would leave the revenue schedule or the assets behind. `reversal`
 * names the run in the refusal; `page` is the page whose runs post it, so a
 * run's Documents panel names a journal only to a caller with View there.
 */
export const RUN_JOURNAL_SOURCES = {
  "Revenue Recognition": {
    reversal: "revenue recognition",
    page: "accounting.revenueRecognition"
  },
  "Lease Run": { reversal: "lease", page: "accounting.leases" },
  "Asset Depreciation": {
    reversal: "depreciation",
    page: "accounting.depreciation"
  }
} as const satisfies Record<string, { reversal: string; page: string }>;
export type RunJournalSource = keyof typeof RUN_JOURNAL_SOURCES;

/** Whether a journal's `sourceType` is one only its run may reverse. */
export function isRunJournalSource(
  sourceType: string | null | undefined
): sourceType is RunJournalSource {
  return sourceType != null && Object.hasOwn(RUN_JOURNAL_SOURCES, sourceType);
}

/**
 * The activation wizard's page, or Reporting, which still writes its moved table
 * (`alsoWrittenBy`). A literal, so the MCP manifest can read it.
 */
export const accountingActivationGate = <L extends GateLevel>(level: L) =>
  [
    { "settings.accounting": level },
    { "accounting.reporting": level }
  ] as const;
// -- Tax Models --
/** Who reads tax codes: the screens whose documents pick one. */
export const taxCodeReadersGate = Permissions.some(
  Permissions.Accounting.TaxCodes.View,
  Permissions.Sales.Customers.View,
  Permissions.Sales.Quotes.View,
  Permissions.Sales.SalesOrders.View,
  Permissions.Sales.RentalAgreements.View,
  Permissions.Sales.ServiceContracts.View,
  Permissions.Sales.ProjectContracts.View,
  Permissions.Purchasing.Suppliers.View,
  Permissions.Purchasing.SupplierQuotes.View,
  Permissions.Purchasing.PurchaseOrders.View,
  Permissions.Invoicing.SalesInvoices.View,
  Permissions.Invoicing.PurchaseInvoices.View,
  Permissions.Invoicing.CreditMemos.View,
  Permissions.Invoicing.SupplierCredits.View
);
// Every rate is a 0..1 fraction, as `taxPercent` is on document lines.

export const taxCalculationTypes = Constants.public.Enums.taxCalculationType;

export const taxReportingCategories =
  Constants.public.Enums.taxReportingCategory;

const fraction = (label: string) =>
  z
    .number()
    .min(0, { message: `${label} must be at least 0` })
    .max(1, { message: `${label} must be at most 100%` });

/** An optional date range is in order: no end, no start, or end ≥ start. */
export function endOnOrAfterStart(
  start: string | null | undefined,
  end: string | null | undefined
): boolean {
  return !start || !end || end >= start;
}

type ComponentRange = {
  name: string;
  taxAuthorityId?: string | null;
  effectiveDate?: string | null;
  expirationDate?: string | null;
};

/**
 * The index of the first component whose dates overlap an earlier one with
 * the same name and authority, else -1. Both ends are inclusive, as
 * `effectiveComponents` reads them: a rate change expires the old component
 * the day before the new one takes effect.
 */
export function overlappingComponentIndex(
  components: ReadonlyArray<ComponentRange>
): number {
  const key = (c: ComponentRange) =>
    `${c.name.trim().toLowerCase()}\u0000${c.taxAuthorityId || ""}`;
  return components.findIndex((c, index) =>
    components
      .slice(0, index)
      .some(
        (other) =>
          key(other) === key(c) &&
          (!c.expirationDate ||
            !other.effectiveDate ||
            other.effectiveDate <= c.expirationDate) &&
          (!other.expirationDate ||
            !c.effectiveDate ||
            c.effectiveDate <= other.expirationDate)
      )
  );
}

const componentDatesInOrder = {
  message: "The expiry date must be on or after the effective date",
  path: ["expirationDate"]
};

// The issue lands on the later row's name, which is always on screen.
const componentsDoNotOverlap = (
  components: ReadonlyArray<ComponentRange>,
  ctx: z.RefinementCtx
) => {
  const index = overlappingComponentIndex(components);
  if (index === -1) return;
  ctx.addIssue({
    code: "custom",
    message:
      "Another component with this name and authority is in force on the same day. Expire the old one the day before this one takes effect.",
    path: [index, "name"]
  });
};

const registrationDatesInOrder = {
  message: "The end date must be on or after the effective date",
  path: ["endDate"]
};

/**
 * Plain-zod fields, read by the service functions (and MCP) as they are; the
 * form validators below wrap the same fields with `zfd` preprocessors.
 */
export const taxCodeComponentFields = {
  id: z
    .string()
    .describe("A component of this code keeps its id; omit to add one.")
    .optional(),
  name: z.string().trim().min(1, { message: "Name is required" }),
  taxAuthorityId: z.string().optional(),
  taxPercent: fraction("Rate"),
  recoverablePercent: fraction("Recoverable percent"),
  sequence: z.number().int().min(1),
  isCompound: z.boolean(),
  taxReceivedAccountId: z.string().optional(),
  taxPaidAccountId: z.string().optional(),
  effectiveDate: z.string().optional(),
  expirationDate: z.string().optional()
};

export const taxCodeComponentInput = z
  .object(taxCodeComponentFields)
  .refine(
    (c) => endOnOrAfterStart(c.effectiveDate, c.expirationDate),
    componentDatesInOrder
  );

export const taxCodeFields = {
  name: z.string().trim().min(1, { message: "Name is required" }),
  description: z.string().optional(),
  calculationType: z.enum(taxCalculationTypes, {
    error: "Calculation type is required"
  }),
  reportingCategory: z.enum(taxReportingCategories, {
    error: "Reporting category is required"
  }),
  taxesShipping: z.boolean(),
  invoiceMessage: z.string().optional(),
  countryCode: z.string().optional(),
  state: z.string().optional(),
  active: z.boolean(),
  components: z
    .array(taxCodeComponentInput)
    .min(1, { message: "Add at least one component" })
    .superRefine(componentsDoNotOverlap)
};

export const taxAuthorityFields = {
  name: z.string().trim().min(1, { message: "Name is required" }),
  supplierId: z.string().optional()
};

export const taxRegistrationFields = {
  countryCode: z.string().min(1, { message: "Country is required" }),
  state: z.string().optional(),
  registrationNumber: z
    .string()
    .trim()
    .min(1, { message: "Registration number is required" }),
  effectiveDate: z.string().optional(),
  endDate: z.string().optional()
};

/** A tax registration's input; update adds `id` with `safeExtend`. */
export const taxRegistrationInput = z
  .object(taxRegistrationFields)
  .refine(
    (r) => endOnOrAfterStart(r.effectiveDate, r.endDate),
    registrationDatesInOrder
  );

const formId = zfd.text(z.string().optional());

export const taxCodeComponentValidator = z
  .object({
    ...taxCodeComponentFields,
    id: formId,
    taxAuthorityId: zfd.text(taxCodeComponentFields.taxAuthorityId),
    taxPercent: zfd.numeric(taxCodeComponentFields.taxPercent),
    recoverablePercent: zfd.numeric(taxCodeComponentFields.recoverablePercent),
    sequence: zfd.numeric(taxCodeComponentFields.sequence),
    isCompound: zfd.checkbox(),
    taxReceivedAccountId: zfd.text(taxCodeComponentFields.taxReceivedAccountId),
    taxPaidAccountId: zfd.text(taxCodeComponentFields.taxPaidAccountId),
    effectiveDate: zfd.text(taxCodeComponentFields.effectiveDate),
    expirationDate: zfd.text(taxCodeComponentFields.expirationDate)
  })
  .refine(
    (c) => endOnOrAfterStart(c.effectiveDate, c.expirationDate),
    componentDatesInOrder
  );

export const taxCodeValidator = z.object({
  ...taxCodeFields,
  id: formId,
  description: zfd.text(taxCodeFields.description),
  taxesShipping: zfd.checkbox(),
  invoiceMessage: zfd.text(taxCodeFields.invoiceMessage),
  countryCode: zfd.text(taxCodeFields.countryCode),
  state: zfd.text(taxCodeFields.state),
  active: zfd.checkbox(),
  components: zfd
    .repeatableOfType(taxCodeComponentValidator)
    .refine((components) => components.length > 0, {
      message: "Add at least one component"
    })
    .superRefine(componentsDoNotOverlap)
});

export const taxAuthorityValidator = z.object({
  ...taxAuthorityFields,
  id: formId,
  supplierId: zfd.text(taxAuthorityFields.supplierId)
});

export const taxRegistrationValidator = z
  .object({
    ...taxRegistrationFields,
    id: formId,
    state: zfd.text(taxRegistrationFields.state),
    effectiveDate: zfd.text(taxRegistrationFields.effectiveDate),
    endDate: zfd.text(taxRegistrationFields.endDate)
  })
  .refine(
    (r) => endOnOrAfterStart(r.effectiveDate, r.endDate),
    registrationDatesInOrder
  );

// ── Historical Bulk Migration & Cutover API Validators ──────────────────────

const migrationSha256Pattern = /^[a-f0-9]{64}$/;
const isoDateString = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected an ISO YYYY-MM-DD calendar date");

const migrationBatchEnvelopeFields = {
  ...migrationBatchFields,
  dryRun: z
    .boolean()
    .describe(
      "True for a side-effect-free preview returning row dispositions, warnings, and confirmationToken; false to commit atomically."
    )
};

const migrationRowProvenanceFields = {
  externalId: z.string().trim().min(1).max(256),
  sourceObjectType: z.string().trim().min(1).max(128).optional(),
  parentExternalId: z.string().trim().min(1).max(256).optional(),
  sourceRevision: z.string().trim().min(1).max(128).optional(),
  payloadDigest: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      migrationSha256Pattern,
      "payloadDigest must be a 64-char SHA-256 hex"
    )
    .optional(),
  allowDuplicateExternalId: z.boolean().optional(),
  crosswalkKey: z.string().trim().min(1).max(128).optional(),
  originalDate: isoDateString.optional(),
  period: z.string().trim().min(1).max(32).optional(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional(),
  exchangeRate: z.number().positive().finite().optional(),
  supportingReferences: z
    .array(
      z.object({
        refType: z.string().trim().min(1).max(64),
        refId: z.string().trim().min(1).max(256),
        label: z.string().trim().max(256).optional()
      })
    )
    .max(32)
    .optional()
};

export const historicalJournalLineDimensionInput = z.object({
  dimensionId: z.string().trim().min(1).optional(),
  valueId: z.string().trim().min(1).optional(),
  dimensionKey: z.string().trim().min(1).max(128).optional(),
  valueKey: z.string().trim().min(1).max(128).optional()
});

export const historicalJournalLineInput = z.object({
  accountId: z.string().trim().min(1).optional(),
  accountNumber: z.string().trim().min(1).max(64).optional(),
  debit: z.number().min(0).finite().optional().default(0),
  credit: z.number().min(0).finite().optional().default(0),
  description: z.string().trim().max(500).nullish(),
  externalDocumentId: z.string().trim().max(256).nullish(),
  quantity: z.number().finite().optional().default(0),
  dimensions: z.array(historicalJournalLineDimensionInput).max(32).optional()
});

export const historicalJournalRowInput = z.object({
  ...migrationRowProvenanceFields,
  postingDate: isoDateString,
  description: z.string().trim().min(1).max(500),
  journalEntryId: z.string().trim().min(1).max(128).optional(),
  lines: z.array(historicalJournalLineInput).min(2)
});

export const importHistoricalJournalsInput = z.object({
  ...migrationBatchEnvelopeFields,
  cutoverDate: isoDateString
    .optional()
    .describe(
      "Optional target cutover date D; when supplied, every journal postingDate must predate D."
    ),
  rows: z
    .array(historicalJournalRowInput)
    .describe("1 to 500 balanced historical journals per batch (max 1 MiB).")
});

export type ImportHistoricalJournalsInput = z.infer<
  typeof importHistoricalJournalsInput
>;

export const openingFixedAssetStatuses = [
  "Active",
  "Under Construction"
] as const;

export const openingFixedAssetRowInput = z.object({
  ...migrationRowProvenanceFields,
  fixedAssetId: z.string().trim().min(1).max(128).optional(),
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).nullish(),
  serialNumber: z.string().trim().max(200).nullish(),
  fixedAssetClassId: z.string().trim().min(1).optional(),
  fixedAssetClassName: z.string().trim().min(1).max(200).optional(),
  status: z.enum(openingFixedAssetStatuses).optional().default("Active"),
  acquisitionDate: isoDateString,
  inServiceDate: isoDateString.nullish(),
  depreciationStartDate: isoDateString.nullish(),
  acquisitionCost: z.number().positive().finite(),
  accumulatedDepreciation: z.number().min(0).finite().optional().default(0),
  depreciationMethod: z.enum(depreciationMethods).optional(),
  usefulLifeMonths: z.number().int().positive().optional(),
  residualValuePercent: z.number().min(0).max(100).finite().optional(),
  assetLifetimeUsage: z.number().positive().finite().nullish(),
  locationId: z.string().trim().min(1).nullish(),
  workCenterId: z.string().trim().min(1).nullish(),
  accumulatedTaxDepreciation: z.number().min(0).finite().optional().default(0),
  taxDepreciationMethod: z.enum(taxDepreciationMethods).nullish(),
  taxUsefulLifeMonths: z.number().int().positive().nullish(),
  taxResidualValuePercent: z.number().min(0).max(100).finite().nullish(),
  macrsPropertyClass: z.enum(macrsPropertyClasses).nullish(),
  macrsConvention: z.enum(macrsConventions).nullish(),
  bonusDepreciationPercent: z.number().min(0).max(100).finite().nullish()
});

export const importOpeningFixedAssetsInput = z.object({
  ...migrationBatchEnvelopeFields,
  cutoverDate: isoDateString
    .optional()
    .describe(
      "Optional target cutover date D; when supplied, every asset acquisitionDate must predate D."
    ),
  rows: z
    .array(openingFixedAssetRowInput)
    .describe("1 to 500 opening fixed assets per batch (max 1 MiB).")
});

export type ImportOpeningFixedAssetsInput = z.infer<
  typeof importOpeningFixedAssetsInput
>;

export const expectedTrialBalanceLineInput = z.object({
  accountId: z.string().trim().min(1),
  debit: z.number().min(0).finite(),
  credit: z.number().min(0).finite()
});

export const cutoverReadinessInput = z.object({
  cutoverDate: cutoverDateField
});

export const cutoverMigrationClearingInput = z.object({
  cutoverDate: cutoverDateField,
  preservePreCutoverLayers: z.boolean().optional()
});

export const saveOpeningTrialBalanceInput = z.object({
  cutoverDate: cutoverDateField,
  lines: z.array(expectedTrialBalanceLineInput)
});

export const enableAccountingCutoverInput = z.object({
  cutoverDate: cutoverDateField,
  confirmation: z.string().trim().min(1),
  confirmationToken: z.string().trim().min(1).max(512).optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  preservePreCutoverLayers: z.boolean().optional(),
  expectedInventoryTotal: z.number().finite().min(0).optional(),
  expectedInventoryByAccount: z
    .record(z.string(), z.number().finite().min(0))
    .optional(),
  expectedTrialBalance: z.array(expectedTrialBalanceLineInput).optional()
});
