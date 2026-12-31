// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database, Json } from "@carbon/database";
import { Constants } from "@carbon/database";
import type { PageGate } from "@carbon/database/access";
import { Permissions } from "@carbon/database/access";
import { invoiceLinePricing } from "@carbon/database/contract-schedule";
import { equals, round, SCALE } from "@carbon/database/precision";
import type { TaxCodeInput } from "@carbon/database/tax-components";
import {
  type ValueEdits,
  withoutLockedValueEdits
} from "@carbon/documents/template";
import { getFileExtension } from "@carbon/files";
import type { LeasePaymentTerms, Timing } from "@carbon/utils/lessor-lease";
import {
  classifyLessorLease,
  classifyRentalLine,
  leasePaymentTerms,
  rentalTermMonths
} from "@carbon/utils/lessor-lease";
import type {
  DefaultRentalRates,
  RateUnit,
  RentalBillingCycle,
  ScopedRentalRate
} from "@carbon/utils/rental-periods";
import { defaultRentalRates } from "@carbon/utils/rental-periods";
import {
  type CalendarDate,
  getDayOfWeek,
  parseAbsolute,
  parseDate,
  toCalendarDate,
  toZoned
} from "@internationalized/date";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { chargedRateOr } from "~/modules/accounting/accounting.utils";
import type {
  MatchedRule,
  PriceTraceStep,
  PricingRuleConfigurationPrice
} from "./types";

export type CategoryMarkups = Record<string, number>;

export type QuoteLinePriceSource = "system" | "manual";

/**
 * Company default markups are "enabled" only when at least one cost category
 * has a positive markup. An all-zero or empty default means the feature is
 * off, so it is treated as "no defaults" everywhere it is consumed.
 * (Markups are whole-percent, non-negative — e.g. `{ laborCost: 25 }`.)
 *
 * Mirrored in `packages/database/src/methods.ts`, which cannot import app code — keep
 * both in sync.
 */
export function getEffectiveDefaultMarkups(
  defaultMarkups: CategoryMarkups
): CategoryMarkups {
  const enabled = Object.values(defaultMarkups).some((v) => v > 0);
  return enabled ? defaultMarkups : {};
}

/** What a quote line price starts from when it is not the item's sale price. */
export const QUOTE_BASE_PRICE_SOURCES = {
  costPlus: "Cost + Markup",
  supplier: "Supplier Price"
} as const;

/**
 * resolvePrice names every base price "Item Unit Sale Price". A quote row that
 * starts from somewhere else — the cost-plus rollup, a supplier price break —
 * names its real base so the stored trace reads true. A null source keeps the
 * trace as resolved.
 */
export function withBasePriceSource(
  trace: PriceTraceStep[],
  source: string | null
): PriceTraceStep[] {
  if (!source) return trace;
  return trace.map((step) =>
    step.step === "Base Price" ? { ...step, source } : step
  );
}

/**
 * The unit price today's calculation gives, at the line's precision — null
 * when there is no calculation (a manual price) or it gives the stored price.
 * What the pricing trace's "repricing gives X" note and Reprice act on.
 */
export function repricedUnitPrice(
  currentTrace: PriceTraceStep[] | null,
  unitPrice: number,
  precision: number
): number | null {
  const finalPrice = currentTrace?.at(-1)?.amount;
  if (finalPrice === undefined) return null;
  const rounded = round(finalPrice, precision);
  return equals(rounded, unitPrice) ? null : rounded;
}

/**
 * The user-entered fields on a `quoteLinePrice` row that must survive a
 * delete-and-reinsert rewrite. An explicitly provided value wins; an omitted one
 * preserves the value stored for that quantity; if neither exists it falls back
 * to the column default. This is what lets a cost recalc pass only the recomputed
 * `unitPrice` and leave the user's lead time / discount / shipping untouched.
 *
 * `priceSource` defaults to `manual` for a brand-new row: a hand-set price with
 * no declared source is a manual override, not a system (cost-plus) price that a
 * later rollup would reprice.
 */
export function resolvePreservedQuoteLinePriceFields(
  input: {
    leadTime?: number;
    discountPercent?: number;
    shippingCost?: number;
    categoryMarkups?: CategoryMarkups;
    priceSource?: QuoteLinePriceSource;
  },
  existing?: {
    leadTime?: number | null;
    discountPercent?: number | null;
    shippingCost?: number | null;
    categoryMarkups?: CategoryMarkups | null;
    priceSource?: QuoteLinePriceSource | null;
  } | null
): {
  leadTime: number;
  discountPercent: number;
  shippingCost: number;
  categoryMarkups: CategoryMarkups;
  priceSource: QuoteLinePriceSource;
} {
  return {
    discountPercent: input.discountPercent ?? existing?.discountPercent ?? 0,
    leadTime: input.leadTime ?? existing?.leadTime ?? 0,
    shippingCost: input.shippingCost ?? existing?.shippingCost ?? 0,
    categoryMarkups: input.categoryMarkups ?? existing?.categoryMarkups ?? {},
    priceSource: input.priceSource ?? existing?.priceSource ?? "manual"
  };
}

/**
 * Reconcile the quantity breaks a quote line currently offers against the
 * `quoteLinePrice` rows that exist for it, in BOTH directions.
 *
 * The save path historically computed only `added` and seeded rows for it, so
 * removing a break left its price row behind forever. Those orphans render as
 * selectable options on the customer share page and trip the finalize
 * validation, so removal must prune.
 */
export function reconcileQuantityBreaks(
  existing: number[],
  desired: number[]
): { added: number[]; removed: number[] } {
  const existingSet = new Set(existing);
  const desiredSet = new Set(desired);
  return {
    added: Array.from(desiredSet).filter((q) => !existingSet.has(q)),
    removed: Array.from(existingSet).filter((q) => !desiredSet.has(q))
  };
}

export type RecalcPricingDecision =
  | { mode: "reprice"; markups: CategoryMarkups }
  | { mode: "preserve" };

/**
 * Decide how a recalculation should treat one existing price row when a BOM
 * cost changes, based on the row's explicit provenance
 * (`quoteLinePrice.priceSource`):
 *   - `'manual'` (user-typed price, Paperless import) → preserve; no recalc
 *     may change the price
 *   - `'system'` with explicit `categoryMarkups` → cost-plus; reprice from
 *     those markups
 *   - `'system'` without markups → reprice from the effective defaults (which
 *     is `{}` — i.e. price at cost — when defaults are disabled)
 *
 * Mirrored in `packages/database/src/methods.ts` — keep both in sync.
 */
export function decideRecalcPricing(
  row: {
    priceSource: string | null;
    categoryMarkups: CategoryMarkups | null;
  },
  effectiveDefaults: CategoryMarkups
): RecalcPricingDecision {
  if (row.priceSource === "manual") {
    return { mode: "preserve" };
  }
  const rowMarkups = row.categoryMarkups ?? {};
  if (Object.keys(rowMarkups).length > 0) {
    return { mode: "reprice", markups: rowMarkups };
  }
  return { mode: "reprice", markups: effectiveDefaults };
}

// ── Lessor lease classification ──────────────────────────────────
// The shape activation stores on `rentalAgreementLine.classificationInputs`,
// and the same shape computed here from the agreement terms for a Draft line,
// so the line form and the Activate preview read one structure either way.

export type LeaseClassificationTests = {
  a: boolean;
  b: boolean;
  c: boolean;
  d: boolean;
  e: boolean;
};

export type LeaseClassificationRecord = {
  inputs: {
    ownershipTransfers: boolean;
    purchaseOptionReasonablyCertain: boolean;
    termMonths: number | null;
    economicLifeMonths: number | null;
    pvPayments: number;
    fairValue: number | null;
    specializedAsset: boolean;
  };
  thresholds: { majorPartPercent: number; substantiallyAllPercent: number };
  tests: LeaseClassificationTests;
  pvToFairValuePercent: number | null;
  termToLifePercent: number | null;
  pv: {
    pvRent: number;
    pvPayments: number;
    pvResidual: number;
    netInvestment: number;
  } | null;
  payment: number | null;
  periods: number | null;
  annualRate: number;
  timing: Timing;
  classification: "Rental" | "Sale";
};

export type LeasePolicy = {
  majorPartPercent: number;
  substantiallyAllPercent: number;
};

/** Whole months of the term, as activation counts them
 *  (`rentalTermMonths`); null when open-ended. */
export function leaseTermMonths(
  cycle: RentalBillingCycle,
  startDate: string,
  endDate: string | null | undefined
): number | null {
  return rentalTermMonths(cycle, startDate, endDate || null);
}

/** `leasePaymentTerms` from @carbon/utils — the same function activation
 *  prices a line with — or null when the line cannot be priced (a rate that
 *  is not a finite number). */
export function draftLeasePaymentTerms(args: {
  cycle: RentalBillingCycle;
  rateUnit: RateUnit;
  rate: number;
  discountRate: number;
  startDate: string;
  endDate: string | null;
  /** The agreement currency's `decimalPlaces`, as activation prices it. */
  decimals: number;
}): LeasePaymentTerms | null {
  if (!Number.isFinite(args.rate)) return null;
  try {
    return leasePaymentTerms(args);
  } catch {
    return null;
  }
}

/** Classifies a Draft line the way activation will: PV of the fixed rent
 *  (+ a reasonably certain purchase option + the guaranteed residual), then
 *  the five ASC 842 tests. A preview — the record activation stores is the
 *  one of record. `pv` is null when the line cannot be priced yet. */
export function previewLeaseClassification(args: {
  agreement: {
    startDate: string;
    endDate: string | null;
    billingCycle: RentalBillingCycle;
    billingTiming: Timing;
    discountRate: number;
    ownershipTransfers: boolean;
    specializedAsset: boolean;
    purchaseOptionAmount: number | null;
    purchaseOptionReasonablyCertain: boolean;
  };
  line: {
    rateUnit: RateUnit;
    rate: number;
    fairValue: number | null;
    economicLifeMonths: number | null;
    guaranteedResidualValue: number | null;
    unguaranteedResidualValue: number | null;
  };
  policy: LeasePolicy;
  /** The agreement currency's `decimalPlaces`. */
  decimals: number;
}): LeaseClassificationRecord {
  const { agreement, line, policy } = args;
  const terms = draftLeasePaymentTerms({
    cycle: agreement.billingCycle,
    rateUnit: line.rateUnit,
    rate: line.rate,
    discountRate: agreement.discountRate ?? 0,
    startDate: agreement.startDate,
    endDate: agreement.endDate,
    decimals: args.decimals
  });

  if (terms) {
    // Priced: exactly what activation stores (`classifyRentalLine`).
    const { classification, record } = classifyRentalLine({
      terms,
      timing: agreement.billingTiming,
      agreement,
      line: {
        fairValue: line.fairValue,
        economicLifeMonths: line.economicLifeMonths,
        guaranteedResidualValue: line.guaranteedResidualValue ?? 0,
        unguaranteedResidualValue: line.unguaranteedResidualValue ?? 0
      },
      thresholds: policy
    });
    return { ...record, classification };
  }

  // Not priced yet: the tests that need no present value still answer.
  const inputs = {
    ownershipTransfers: agreement.ownershipTransfers,
    purchaseOptionReasonablyCertain: agreement.purchaseOptionReasonablyCertain,
    termMonths: leaseTermMonths(
      agreement.billingCycle,
      agreement.startDate,
      agreement.endDate
    ),
    economicLifeMonths: line.economicLifeMonths,
    pvPayments: 0,
    fairValue: line.fairValue,
    specializedAsset: agreement.specializedAsset
  };
  const result = classifyLessorLease(inputs, policy);
  return {
    inputs,
    thresholds: policy,
    tests: result.tests,
    pvToFairValuePercent: null,
    termToLifePercent: result.termToLifePercent,
    pv: null,
    payment: null,
    periods: null,
    annualRate: agreement.discountRate ?? 0,
    timing: agreement.billingTiming,
    classification: result.classification
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** Reads the `classificationInputs` JSON activation stored. Null when it is
 *  absent or not the expected shape (a line activated before Phase D). The
 *  classification itself lives on the line, so the caller supplies it. */
export function readLeaseClassification(
  json: Json | null | undefined,
  classification: "Rental" | "Sale"
): LeaseClassificationRecord | null {
  if (!isRecord(json) || !isRecord(json.tests) || !isRecord(json.inputs)) {
    return null;
  }
  const tests = json.tests;
  const inputs = json.inputs;
  const thresholds = isRecord(json.thresholds) ? json.thresholds : {};
  const pv = isRecord(json.pv) ? json.pv : null;
  return {
    inputs: {
      ownershipTransfers: inputs.ownershipTransfers === true,
      purchaseOptionReasonablyCertain:
        inputs.purchaseOptionReasonablyCertain === true,
      termMonths: numberOrNull(inputs.termMonths),
      economicLifeMonths: numberOrNull(inputs.economicLifeMonths),
      pvPayments: numberOrNull(inputs.pvPayments) ?? 0,
      fairValue: numberOrNull(inputs.fairValue),
      specializedAsset: inputs.specializedAsset === true
    },
    thresholds: {
      majorPartPercent: numberOrNull(thresholds.majorPartPercent) ?? 0,
      substantiallyAllPercent:
        numberOrNull(thresholds.substantiallyAllPercent) ?? 0
    },
    tests: {
      a: tests.a === true,
      b: tests.b === true,
      c: tests.c === true,
      d: tests.d === true,
      e: tests.e === true
    },
    pvToFairValuePercent: numberOrNull(json.pvToFairValuePercent),
    termToLifePercent: numberOrNull(json.termToLifePercent),
    pv: pv
      ? {
          pvRent: numberOrNull(pv.pvRent) ?? 0,
          pvPayments: numberOrNull(pv.pvPayments) ?? 0,
          pvResidual: numberOrNull(pv.pvResidual) ?? 0,
          netInvestment: numberOrNull(pv.netInvestment) ?? 0
        }
      : null,
    payment: numberOrNull(json.payment),
    periods: numberOrNull(json.periods),
    annualRate: numberOrNull(json.annualRate) ?? 0,
    timing: json.timing === "Arrears" ? "Arrears" : "Advance",
    classification
  };
}

export type LeaseCommencementPreview = {
  netInvestment: number;
  costOfGoodsSold: number;
  leaseRevenue: number;
  carryingAmount: number;
  sellingProfit: number;
};

/** The commencement journal of a Sale line: Dr Net
 *  Investment NI, Dr COGS C − PVres, Cr Lease Revenue PVpay, Cr the unit at
 *  its carrying amount C. Balanced by construction. */
export function leaseCommencementPreview(
  pv: NonNullable<LeaseClassificationRecord["pv"]>,
  carryingAmount: number
): LeaseCommencementPreview {
  const costOfGoodsSold = round(carryingAmount - pv.pvResidual);
  return {
    netInvestment: pv.netInvestment,
    costOfGoodsSold,
    leaseRevenue: pv.pvPayments,
    carryingAmount: round(carryingAmount),
    sellingProfit: round(pv.pvPayments - costOfGoodsSold)
  };
}

export type SalesOrderInvoiceSummary = {
  invoicedAmount: number;
  paidAmount: number;
  currencyMismatchCount: number;
};

/** Invoiced and paid totals in the order's currency. Invoice totals and
 *  applied payments are base amounts; the invoice's rate turns them into its
 *  document currency. Voided invoices count for nothing, and an invoice in
 *  another currency is counted as a mismatch rather than mixed in. */
export function summarizeSalesOrderInvoices(
  orderCurrency: string | null | undefined,
  invoices: {
    id: string | null;
    invoiceTotal: number | null;
    status: string | null;
    currencyCode: string | null;
    exchangeRate: number | null;
  }[],
  settlements: { targetSalesInvoiceId: string | null; appliedAmount: number }[]
): SalesOrderInvoiceSummary {
  const paidBaseByInvoiceId = new Map<string, number>();
  for (const settlement of settlements) {
    if (!settlement.targetSalesInvoiceId) continue;
    paidBaseByInvoiceId.set(
      settlement.targetSalesInvoiceId,
      (paidBaseByInvoiceId.get(settlement.targetSalesInvoiceId) ?? 0) +
        settlement.appliedAmount
    );
  }

  let invoicedAmount = 0;
  let paidAmount = 0;
  let currencyMismatchCount = 0;

  for (const invoice of invoices) {
    if (invoice.status === "Voided") continue;

    if (
      orderCurrency &&
      invoice.currencyCode &&
      invoice.currencyCode !== orderCurrency
    ) {
      currencyMismatchCount += 1;
      continue;
    }

    invoicedAmount += (invoice.invoiceTotal ?? 0) * (invoice.exchangeRate ?? 1);
    if (invoice.id) {
      paidAmount +=
        (paidBaseByInvoiceId.get(invoice.id) ?? 0) *
        (invoice.exchangeRate ?? 1);
    }
  }

  return { invoicedAmount, paidAmount, currencyMismatchCount };
}

export type RentalEquipmentStatus =
  | "To Deliver"
  | "Partially Delivered"
  | "On Rent"
  | "Partially Returned"
  | "Returned";

/** Where an agreement's units are, from their line statuses: the header badge
 *  next to the agreement's own status. Sold counts as back — the unit no
 *  longer rents. Null with no units. */
export function rentalEquipmentStatus(
  lines: {
    status: Database["public"]["Enums"]["rentalAgreementLineStatus"];
  }[]
): RentalEquipmentStatus | null {
  if (lines.length === 0) return null;
  const pending = lines.filter((line) => line.status === "Pending").length;
  const onRent = lines.filter((line) => line.status === "On Rent").length;
  const back = lines.length - pending - onRent;

  if (pending === lines.length) return "To Deliver";
  // A unit still in the yard while others have left.
  if (pending > 0) return "Partially Delivered";
  if (onRent === lines.length) return "On Rent";
  if (onRent > 0) return "Partially Returned";
  return back > 0 ? "Returned" : null;
}

/** A Draft, or a Cancelled agreement with nothing behind it: cancelled before
 *  activation, or cancelled after it with no units left. Cancelling an Active
 *  agreement is refused once anything is on rent, sold, invoiced, recognized
 *  or commenced as a sale (`cancelBlocker`), and it drops the units that
 *  never left with their periods; what activation wrote hangs off those
 *  units. `deleteRentalAgreement` checks the same rule. */
export function canDeleteRentalAgreement(agreement: {
  status: Database["public"]["Enums"]["rentalAgreementStatus"] | null;
  activatedAt: string | null;
  lineCount: number | null;
}): boolean {
  if (agreement.status === "Draft") return true;
  if (agreement.status !== "Cancelled") return false;
  return agreement.activatedAt === null || agreement.lineCount === 0;
}

/** A deposit or refund still on the books. A voided one holds nothing, so it
 *  neither blocks a delete nor keeps a Draft cancellable. */
export function holdsDeposit(
  payments: {
    status: Database["public"]["Enums"]["paymentStatus"] | null;
  }[]
): boolean {
  return payments.some((payment) => payment.status !== "Voided");
}

/** The last Posted shipment that delivered the unit and the last Posted receipt that returned it. */
export function rentalLineDocuments(
  lineId: string,
  shipments: {
    id: string;
    shipmentId: string;
    status: string;
    shipmentFixedAssetLine: {
      rentalAgreementLineId: string | null;
      shipped: boolean;
    }[];
  }[],
  receipts: {
    id: string;
    receiptId: string;
    status: string;
    receiptFixedAssetLine: {
      rentalAgreementLineId: string | null;
      received: boolean;
    }[];
  }[]
): {
  shipment: { id: string; shipmentId: string } | null;
  receipt: { id: string; receiptId: string } | null;
} {
  let shipment: { id: string; shipmentId: string } | null = null;
  for (const s of shipments) {
    if (s.status !== "Posted") continue;
    if (
      s.shipmentFixedAssetLine.some(
        (l) => l.rentalAgreementLineId === lineId && l.shipped
      )
    ) {
      shipment = { id: s.id, shipmentId: s.shipmentId };
    }
  }
  let receipt: { id: string; receiptId: string } | null = null;
  for (const r of receipts) {
    if (r.status !== "Posted") continue;
    if (
      r.receiptFixedAssetLine.some(
        (l) => l.rentalAgreementLineId === lineId && l.received
      )
    ) {
      receipt = { id: r.id, receiptId: r.receiptId };
    }
  }
  return { shipment, receipt };
}

/**
 * The surcharge one configuration price adds for a line's configuration: the
 * amount per unit of a numeric value (`value` null), else the amount when the
 * chosen value equals `value` (a list option, or "true" for a boolean).
 */
export function configurationSurcharge(
  price: PricingRuleConfigurationPrice,
  configuration: Record<string, unknown>
): number {
  const chosen = configuration[price.key];
  if (chosen === undefined || chosen === null || chosen === "") return 0;
  if (price.value === null) {
    const units = typeof chosen === "number" ? chosen : Number(chosen);
    return Number.isFinite(units) ? price.amount * units : 0;
  }
  return String(chosen) === price.value ? price.amount : 0;
}

/**
 * A signed per-unit surcharge for one configuration parameter value. `value`
 * is the list option (or "true" for a boolean); null prices a numeric
 * parameter per unit of its value. `label` is the parameter's label when the
 * rule was saved, so the price trace can name it without a lookup. Defined
 * here rather than in sales.models so the pricing engine (and its tests) stay
 * out of the models import graph; pricingRuleValidator reuses it.
 */
export const pricingRuleConfigurationPriceValidator = z.object({
  key: z.string().min(1),
  value: z.string().nullable(),
  amount: z.number(),
  label: z.string().optional()
});

// The stored JSONB, keeping only well-formed entries — one bad entry must not
// discard a rule's other prices.
function parseConfigurationPrices(
  value: unknown
): PricingRuleConfigurationPrice[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const parsed = pricingRuleConfigurationPriceValidator.safeParse(entry);
    return parsed.success && Number.isFinite(parsed.data.amount)
      ? [parsed.data]
      : [];
  });
}

type PricingRuleRow = Omit<MatchedRule, "configurationPrices"> & {
  configurationPrices: unknown;
};

/**
 * A `pricingRule` row as the engine reads it. Only a Configuration rule
 * carries configuration prices.
 */
export function toMatchedRule(row: PricingRuleRow): MatchedRule {
  return {
    id: row.id,
    name: row.name,
    ruleType: row.ruleType,
    amountType: row.amountType,
    amount: row.amount,
    priority: row.priority,
    configurationPrices:
      row.ruleType === "Configuration"
        ? parseConfigurationPrices(row.configurationPrices)
        : []
  };
}

type ApplyPriceRulesOptions = {
  // The line's configurator values, keyed by configurationParameter key.
  configuration?: Record<string, unknown> | null;
  // A price override with `applyRulesOnTop = false` pins the part's price:
  // discounts and markups are skipped, but the configuration prices still
  // apply — they price the chosen options, not the part.
  configurationOnly?: boolean;
};

export function applyPriceRules(
  startingPrice: number,
  matchedRules: MatchedRule[],
  { configuration, configurationOnly = false }: ApplyPriceRulesOptions = {}
): { finalPrice: number; appendedTrace: PriceTraceStep[] } {
  const appendedTrace: PriceTraceStep[] = [];
  let finalPrice = startingPrice;

  // Configuration surcharges: signed amounts added to the starting price
  // before any discount or markup, stacking across every matched
  // Configuration rule.
  if (configuration) {
    const byPriority = matchedRules
      .filter((rule) => rule.ruleType === "Configuration")
      .sort((a, b) => b.priority - a.priority);
    for (const rule of byPriority) {
      for (const price of rule.configurationPrices) {
        const adjustment = configurationSurcharge(price, configuration);
        if (adjustment === 0) continue;
        finalPrice = finalPrice + adjustment;
        const label = price.label ?? price.key;
        appendedTrace.push({
          step: "Configuration",
          label,
          source: `Rule: ${rule.name} (${label} = ${String(
            configuration[price.key]
          )})`,
          amount: finalPrice,
          adjustment,
          ruleId: rule.id
        });
      }
    }
  }

  const adjustmentRules = configurationOnly ? [] : matchedRules;
  const markupRules = adjustmentRules.filter((r) => r.ruleType === "Markup");
  const discountRules = adjustmentRules.filter(
    (r) => r.ruleType === "Discount"
  );

  // Discounts: highest priority wins (non-stacking); ties broken by best
  // effective amount against the current running price.
  if (discountRules.length > 0) {
    const ranked = discountRules
      .map((rule) => ({
        rule,
        effective:
          rule.amountType === "Percentage"
            ? finalPrice * rule.amount
            : rule.amount
      }))
      .sort((a, b) => {
        if (b.rule.priority !== a.rule.priority) {
          return b.rule.priority - a.rule.priority;
        }
        return b.effective - a.effective;
      });

    const winner = ranked[0];
    if (winner && winner.effective > 0) {
      finalPrice = finalPrice - winner.effective;
      appendedTrace.push({
        step: "Discount",
        source: `Rule: ${winner.rule.name}`,
        amount: finalPrice,
        adjustment: -winner.effective,
        ruleId: winner.rule.id
      });
    }
  }

  // Markups: stack in priority order (highest first), compounding on the
  // running price so ordering + basis are both deterministic.
  const sortedMarkups = [...markupRules].sort(
    (a, b) => b.priority - a.priority
  );
  for (const rule of sortedMarkups) {
    const adjustment =
      rule.amountType === "Percentage" ? finalPrice * rule.amount : rule.amount;
    finalPrice = finalPrice + adjustment;
    appendedTrace.push({
      step: "Markup",
      source: `Rule: ${rule.name}`,
      amount: finalPrice,
      adjustment,
      ruleId: rule.id
    });
  }

  if (finalPrice < 0) {
    appendedTrace.push({
      step: "Floor",
      source: "Clamped to 0 (rules drove price negative)",
      amount: 0,
      adjustment: -finalPrice
    });
    finalPrice = 0;
  }

  return { finalPrice, appendedTrace };
}

type Configuration = Record<string, unknown>;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  // An unset parameter reads the same whether it is absent, null or blank.
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

/**
 * Whether a line with this method takes a configuration. Only a built line
 * uses one: a configuration picks the job's method, and a line pulled from
 * stock or bought ships what it gets.
 */
export function methodTakesConfiguration(
  methodType: string | null | undefined
) {
  return (
    methodType !== "Pull from Inventory" && methodType !== "Purchase to Order"
  );
}

/**
 * The configuration a job made for a sales order line is built with: the
 * line's own, falling back to its quote line's. `reconfigured` is true when
 * the order line was configured differently from the quote — the quote's
 * method was built for another configuration, so the job must be built from
 * the item with the order line's values instead of copied from the quote.
 */
export function resolveJobConfiguration(
  salesOrderLineConfiguration: unknown,
  quoteLineConfiguration: unknown
): { configuration: Configuration | null; reconfigured: boolean } {
  const orderLine = asConfiguration(salesOrderLineConfiguration);
  const quoteLine = asConfiguration(quoteLineConfiguration);
  if (!orderLine) return { configuration: quoteLine, reconfigured: false };
  return {
    configuration: orderLine,
    reconfigured: stableStringify(orderLine) !== stableStringify(quoteLine)
  };
}

/**
 * A stored line configuration (JSONB), or null when it is empty or not an
 * object.
 */
export function asConfiguration(value: unknown): Configuration | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.keys(value).length > 0 ? (value as Configuration) : null;
}

function sameMarkups(a: CategoryMarkups, b: CategoryMarkups): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => a[key] === b[key])
  );
}

/**
 * The price a configured quote line starts from: the part's sale price, the
 * same base its sales order line starts from, so the configuration prices land
 * on one base on the quote and the order. Null prices the row cost-plus — the
 * line is not configured, the part has no sale price, or the row carries
 * markups someone chose. Markups equal to the company defaults are the ones
 * the row was seeded with, not a choice.
 */
export function configuredQuoteBasePrice({
  configuration,
  unitSalePrice,
  categoryMarkups,
  defaultMarkups
}: {
  configuration: unknown;
  unitSalePrice: number | null | undefined;
  categoryMarkups: CategoryMarkups | null | undefined;
  defaultMarkups: CategoryMarkups;
}): number | null {
  if (!asConfiguration(configuration)) return null;
  if (!unitSalePrice || unitSalePrice <= 0) return null;
  const markups = categoryMarkups ?? {};
  if (
    Object.keys(markups).length > 0 &&
    !sameMarkups(markups, defaultMarkups)
  ) {
    return null;
  }
  return unitSalePrice;
}
export async function getQuoteLines(
  client: SupabaseClient<Database>,
  quoteId: string
) {
  return client
    .from("quoteLines")
    .select("*")
    .eq("quoteId", quoteId)
    .order("sortOrder", { ascending: true })
    .order("itemReadableId", { ascending: true });
}

export async function getQuoteLinePricesByQuoteId(
  client: SupabaseClient<Database>,
  quoteId: string
) {
  return client
    .from("quoteLinePrice")
    .select("*")
    .eq("quoteId", quoteId)
    .order("quoteLineId", { ascending: true });
}

/** Per item: the rate a rental unit starts at for each frequency. */
export type DefaultRentalRatesByItem = Record<string, DefaultRentalRates>;

/** The rate each item starts at on a rental line for this customer, per
 *  frequency — the customer's own rate, else its customer type's, else the
 *  item's (`defaultRentalRates`) — in effect on `asOf`, the agreement's start
 *  date. Keyed by item id. One query per table over every item.
 */
export async function getDefaultRentalRates(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    customerId: string;
    currencyCode: string;
    asOf: string;
    itemIds: string[];
  }
): Promise<
  | { data: DefaultRentalRatesByItem; error: null }
  | { data: null; error: PostgrestError }
> {
  const { companyId, customerId, currencyCode, asOf } = args;
  const itemIds = [...new Set(args.itemIds)];
  if (itemIds.length === 0) return { data: {}, error: null };

  const customer = await client
    .from("customer")
    .select("customerTypeId")
    .eq("id", customerId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (customer.error) return { data: null, error: customer.error };
  const customerTypeId = customer.data?.customerTypeId ?? null;

  // Two plain `.eq` reads rather than one `.or()` string: `customerId` is a
  // caller's value (this is an MCP tool) and never belongs in a filter string.
  const scopedSelect =
    "itemId, customerId, customerTypeId, dayRate, weekRate, monthRate, validFrom, validTo";
  const [itemRates, customerRates, typeRates] = await Promise.all([
    client
      .from("itemRentalRate")
      .select("itemId, dayRate, weekRate, monthRate")
      .eq("companyId", companyId)
      .eq("currencyCode", currencyCode)
      .in("itemId", itemIds),
    client
      .from("customerItemRentalRate")
      .select(scopedSelect)
      .eq("companyId", companyId)
      .eq("currencyCode", currencyCode)
      .eq("customerId", customerId)
      .in("itemId", itemIds),
    customerTypeId
      ? client
          .from("customerItemRentalRate")
          .select(scopedSelect)
          .eq("companyId", companyId)
          .eq("currencyCode", currencyCode)
          .eq("customerTypeId", customerTypeId)
          .in("itemId", itemIds)
      : null
  ]);
  if (itemRates.error) return { data: null, error: itemRates.error };
  if (customerRates.error) return { data: null, error: customerRates.error };
  if (typeRates?.error) return { data: null, error: typeRates.error };
  const scopedRates = [...customerRates.data, ...(typeRates?.data ?? [])];

  const itemRateById = new Map(itemRates.data.map((row) => [row.itemId, row]));
  const result: DefaultRentalRatesByItem = {};
  for (const itemId of itemIds) {
    const item = itemRateById.get(itemId);
    result[itemId] = defaultRentalRates({
      customerId,
      customerTypeId,
      asOf,
      scoped: scopedRates.filter(
        (row): boolean => row.itemId === itemId
      ) satisfies ScopedRentalRate[],
      item: item
        ? {
            dayRate: item.dayRate,
            weekRate: item.weekRate,
            monthRate: item.monthRate
          }
        : null
    });
  }
  return { data: result, error: null };
}

/**
 * Who a price override applies to: one customer, one customer type, or every
 * customer. A row with neither id applies to every customer, so writing one
 * must be asked for (`allCustomers`), never reached by leaving both ids out.
 */
export type PriceOverrideScope = {
  customerId?: string;
  customerTypeId?: string;
  allCustomers?: boolean;
};

export function priceOverrideScopeError(
  scope: PriceOverrideScope
): string | null {
  if (scope.allCustomers) {
    return scope.customerId || scope.customerTypeId
      ? "All Customers cannot also name a customer or type"
      : null;
  }
  if (scope.customerId && scope.customerTypeId) {
    return "Cannot set both Customer and Customer Type";
  }
  if (!scope.customerId && !scope.customerTypeId) {
    return "Choose a customer, a customer type, or All Customers";
  }
  return null;
}

/**
 * The override scopes whose items a price list shows: the scope's own, and
 * the broader ones it inherits (a customer's type, then all customers), so
 * every item whose price differs for that scope is listed.
 */
export function priceListOverrideScopes(
  scope: PriceOverrideScope,
  customerTypeIdOfCustomer: string | null
): PriceOverrideScope[] {
  if (scope.customerId) {
    return [
      { customerId: scope.customerId },
      ...(customerTypeIdOfCustomer
        ? [{ customerTypeId: customerTypeIdOfCustomer }]
        : []),
      { allCustomers: true }
    ];
  }
  if (scope.customerTypeId) {
    return [{ customerTypeId: scope.customerTypeId }, { allCustomers: true }];
  }
  if (scope.allCustomers) return [{ allCustomers: true }];
  return [];
}

// The customer portal is an open link: anyone holding it sees what it shows.
// It serves photos and PDFs recorded on a job's steps, never CAD models or
// drawings, which can be export-controlled. SVG is left out because it can
// carry script and is served from the app's own origin.
const CUSTOMER_PORTAL_FILE_TYPES = new Set([
  "pdf",
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "avif",
  "heic",
  "heif"
]);

export function customerPortalServesFile(path: string) {
  const fileName = path.split("/").pop() ?? "";
  return CUSTOMER_PORTAL_FILE_TYPES.has(getFileExtension(fileName));
}

/** Sales orders the portal never lists: not yet confirmed, or called off. */
export const CUSTOMER_PORTAL_HIDDEN_ORDER_STATUSES = [
  "Draft",
  "Needs Approval",
  "Cancelled"
] as const;

/**
 * A portal set to expire on a day stops working at the start of that day in
 * the company's timezone. A blank date stores no expiry.
 */
export function customerPortalExpiresAt(
  date: string | undefined,
  timeZone: string
) {
  if (!date) return null;
  return toZoned(parseDate(date), timeZone).toAbsoluteString();
}

/** The day a stored expiry falls on in the company's timezone, for the form. */
export function customerPortalExpiryDate(
  expiresAt: string | null,
  timeZone: string
) {
  if (!expiresAt) return undefined;
  return toCalendarDate(parseAbsolute(expiresAt, timeZone)).toString();
}

export function customerPortalExpired(
  expiresAt: string | null,
  nowInstant: string
) {
  if (!expiresAt) return false;
  return (
    parseAbsolute(expiresAt, "UTC").compare(parseAbsolute(nowInstant, "UTC")) <=
    0
  );
}

export type CustomerPortalRefusal = "expired";

/**
 * Why an open portal link must not be served, or null when it may be. Every
 * share route answers through this, so a new route cannot skip a check.
 */
export function customerPortalRefusal(
  portal: { expiresAt: string | null },
  nowInstant: string
): CustomerPortalRefusal | null {
  if (customerPortalExpired(portal.expiresAt, nowInstant)) return "expired";
  return null;
}

/**
 * A new expiry that has already passed would make a link that never works.
 * Saving a portal whose stored expiry has passed, without changing it, is
 * allowed, so an expired portal can still be edited.
 */
export function customerPortalExpiryRefused(
  expiresAt: string | null,
  storedExpiresAt: string | null,
  nowInstant: string
) {
  if (!customerPortalExpired(expiresAt, nowInstant)) return false;
  if (!expiresAt || !storedExpiresAt) return true;
  return (
    parseAbsolute(expiresAt, "UTC").compare(
      parseAbsolute(storedExpiresAt, "UTC")
    ) !== 0
  );
}

/**
 * The first day the Expires On picker offers: tomorrow in the company's
 * calendar, or the portal's own stored date when that has already passed, so
 * an expired portal can be edited without changing it.
 */
export function customerPortalEarliestExpiry(
  companyToday: string,
  storedExpiresOn?: string
) {
  const tomorrow = parseDate(companyToday).add({ days: 1 });
  if (!storedExpiresOn) return tomorrow.toString();
  const stored = parseDate(storedExpiresOn);
  return (stored.compare(tomorrow) < 0 ? stored : tomorrow).toString();
}

/** `sales.createContractFromSalesOrder`: it marks the order's lines invoiced and makes a contract. */
export const createContractFromSalesOrderPermission = Permissions.all(
  Permissions.Sales.SalesOrders.Edit,
  Permissions.Sales.ServiceContracts.Create
) satisfies PageGate;

type DeliveryDateStatus = Database["public"]["Enums"]["deliveryDateStatus"];
type SalesOrderLineType = Database["public"]["Enums"]["salesOrderLineType"];

/** The sales order line types a delivery date check applies to: they ship an item. */
export const DELIVERY_CHECKED_LINE_TYPES: ReadonlySet<SalesOrderLineType> =
  new Set<SalesOrderLineType>(["Part", "Material", "Tool", "Consumable"]);
type DeliveryDateConstraint =
  Database["public"]["Enums"]["deliveryDateConstraint"];

/**
 * Splits delivery checks into rounds that hold at most one check per item
 * and location. The engine lets checks of one item and location in one call
 * claim stock from each other, as the lines of one order do; a quote's
 * quantity breaks are alternatives, so each must be checked alone. Pure.
 */
export function deliveryCheckRounds<
  T extends { itemId: string | null; locationId: string | null }
>(checks: T[]): T[][] {
  const rounds: T[][] = [];
  const countByKey = new Map<string, number>();
  for (const check of checks) {
    const key = `${check.itemId}:${check.locationId}`;
    const round = countByKey.get(key) ?? 0;
    countByKey.set(key, round + 1);
    (rounds[round] ??= []).push(check);
  }
  return rounds;
}

export type StoredDeliveryDate = {
  deliveryDateStatus: DeliveryDateStatus | null;
  deliveryDateOverriddenBy: string | null;
};

/** The columns a delivery date check writes; a missing key keeps its value. */
export type DeliveryDateColumns = {
  deliveryDateStatus?: DeliveryDateStatus | null;
  deliveryDateConstraint?: DeliveryDateConstraint | null;
  earliestDeliveryDate?: string | null;
  deliveryDateCheckedAt?: string | null;
  deliveryDateOverriddenBy?: string | null;
  deliveryDateOverriddenAt?: string | null;
};

/**
 * The columns one delivery date check writes on a sales order line, and
 * whether the write records a newly kept date:
 * 1. No result (the line is not checked): clear the result, keep who kept a
 *    date. Nothing is written when no result was stored either.
 * 2. Pending: the capacity check still runs; keep who kept a date.
 * 3. Met, saved by a user: clear who kept a date.
 * 4. Missed, saved by a user: record the user and the time only when no one
 *    kept the date yet, or the promised date or the quantity changed.
 *    Otherwise keep the record.
 * Without a user's save (a quote conversion), the kept-date record stays.
 */
export function nextDeliveryDateRecord(args: {
  stored: StoredDeliveryDate | null;
  result: {
    status: DeliveryDateStatus;
    constraint: DeliveryDateConstraint | null;
    earliestDate: string | null;
  } | null;
  save: { userId: string; changed: boolean } | null;
  now: string;
}): { columns: DeliveryDateColumns; keptNow: boolean } {
  const { stored, result, save, now } = args;

  if (!result) {
    if (!stored?.deliveryDateStatus) return { columns: {}, keptNow: false };
    return {
      columns: {
        deliveryDateStatus: null,
        deliveryDateConstraint: null,
        earliestDeliveryDate: null,
        deliveryDateCheckedAt: null
      },
      keptNow: false
    };
  }

  if (result.status === "Pending") {
    return {
      columns: {
        deliveryDateStatus: "Pending",
        deliveryDateConstraint: null,
        earliestDeliveryDate: null,
        deliveryDateCheckedAt: null
      },
      keptNow: false
    };
  }

  const checked: DeliveryDateColumns = {
    deliveryDateStatus: result.status,
    deliveryDateConstraint: result.constraint,
    earliestDeliveryDate:
      result.status === "Missed" ? result.earliestDate : null,
    deliveryDateCheckedAt: now
  };
  if (!save) return { columns: checked, keptNow: false };

  if (result.status === "Met") {
    return {
      columns: {
        ...checked,
        deliveryDateOverriddenBy: null,
        deliveryDateOverriddenAt: null
      },
      keptNow: false
    };
  }

  if (!stored?.deliveryDateOverriddenBy || save.changed) {
    return {
      columns: {
        ...checked,
        deliveryDateOverriddenBy: save.userId,
        deliveryDateOverriddenAt: now
      },
      keptNow: true
    };
  }
  return { columns: checked, keptNow: false };
}

/** The promised date and quantity a line save wrote. */
export type SavedDeliveryDate = {
  promisedDate?: string | null;
  saleQuantity?: number;
};

/**
 * Whether a line still holds what a save wrote, so a background check started
 * by that save may record who kept its date. A later save of another date or
 * quantity supersedes it: its own check records the keep. An event without
 * the saved values (sent before they were added) still applies.
 */
export function saveIsCurrent(
  row: { promisedDate: unknown; saleQuantity: unknown },
  saved: SavedDeliveryDate
): boolean {
  if (saved.promisedDate === undefined && saved.saleQuantity === undefined) {
    return true;
  }
  const rowDate = row.promisedDate
    ? String(row.promisedDate).slice(0, 10)
    : null;
  return (
    rowDate === (saved.promisedDate?.slice(0, 10) || null) &&
    Number(row.saleQuantity ?? 0) === Number(saved.saleQuantity ?? 0)
  );
}

/** A contract line's rate on an invoice's (or credit memo's) date: its
 *  code's charged rate (none for Reverse Charge), else its stored percent. */
export function contractLineRate(
  line:
    | { taxCodeId: string | null; taxPercent: number | string | null }
    | undefined,
  taxCodes: ReadonlyMap<string, TaxCodeInput>,
  date: string
): number {
  return chargedRateOr(
    line?.taxCodeId ? taxCodes.get(line.taxCodeId) : undefined,
    line?.taxPercent ?? 0,
    date
  );
}

/** A drafted contract invoice's totals: the subtotal of each line's net as
 *  the schedule priced it, and the tax on the nets, rounded once in total.
 *  `insertDraftContractInvoice` writes these; the contract page previews them. */
export function draftInvoiceTotals(
  lines: {
    quantity: number;
    unitPrice: number;
    discountPercent: number;
    taxPercent: number;
  }[]
): { subtotal: number; totalTax: number } {
  const nets = lines.map((line) =>
    round(line.quantity * line.unitPrice * (1 - line.discountPercent))
  );
  const subtotal = round(nets.reduce((sum, net) => sum + net, 0));
  const totalTax = round(
    lines.reduce((sum, line, index) => sum + nets[index]! * line.taxPercent, 0)
  );
  return { subtotal, totalTax };
}

/** The invoices still to draft, as `contractInvoiceTotals` reads them: the
 *  live schedule of an unedited Draft, else the stored one. Only Planned
 *  invoices are drafted; Billed Externally ones never are. */
export function plannedContractInvoices(args: {
  computedSchedule:
    | {
        status: string;
        invoiceDate: string;
        rows: { lineId: string; unitPrice: number; amount: number }[];
      }[]
    | null;
  invoices: {
    status: string;
    invoiceDate: string;
    customerContractInvoiceLine: {
      customerContractLineId: string;
      unitPrice: number | string;
      amount: number | string;
    }[];
  }[];
}): {
  invoiceDate: string;
  rows: { lineId: string; unitPrice: number; amount: number }[];
}[] {
  if (args.computedSchedule) {
    return args.computedSchedule
      .filter((invoice) => invoice.status === "Planned")
      .map(({ invoiceDate, rows }) => ({ invoiceDate, rows }));
  }
  return args.invoices
    .filter((invoice) => invoice.status === "Planned")
    .map((invoice) => ({
      invoiceDate: invoice.invoiceDate,
      rows: invoice.customerContractInvoiceLine.map((row) => ({
        lineId: row.customerContractLineId,
        unitPrice: Number(row.unitPrice),
        amount: Number(row.amount)
      }))
    }));
}

/** The invoices still to draft with the schedule's net and no tax: what the
 *  contract page shows when the tax codes cannot be read. */
export function untaxedContractInvoices(
  args: Parameters<typeof plannedContractInvoices>[0]
): { invoiceDate: string; net: number }[] {
  return plannedContractInvoices(args).map(({ invoiceDate, rows }) => ({
    invoiceDate,
    net: round(rows.reduce((sum, row) => sum + row.amount, 0))
  }));
}

export type ContractInvoiceTotal = {
  invoiceDate: string;
  net: number;
  tax: number;
  /** Each line's rate on this invoice, by line id. */
  taxPercents: Record<string, number>;
};

/**
 * What each planned contract invoice bills once drafted: every row priced by
 * `invoiceLinePricing` and taxed at its line's rate (`contractLineRate`) on
 * the day the billing run drafts it — the invoice date, or today when that
 * has passed — totalled by `draftInvoiceTotals`, as the drafting does.
 * Amounts are in the contract's currency.
 */
export function contractInvoiceTotals(args: {
  invoices: {
    invoiceDate: string;
    rows: { lineId: string; unitPrice: number; amount: number }[];
  }[];
  lines: {
    id: string;
    quantity: number | string;
    discountPercent: number | string;
    taxCodeId: string | null;
    taxPercent: number | string | null;
  }[];
  taxCodes: ReadonlyMap<string, TaxCodeInput>;
  today: string;
}): ContractInvoiceTotal[] {
  const lineById = new Map(args.lines.map((line) => [line.id, line]));
  return args.invoices.map((invoice) => {
    // YYYY-MM-DD strings compare as dates.
    const asOf =
      invoice.invoiceDate > args.today ? invoice.invoiceDate : args.today;
    const taxPercents: Record<string, number> = {};
    const priced = invoice.rows.map((row) => {
      const line = lineById.get(row.lineId);
      const taxPercent = contractLineRate(line, args.taxCodes, asOf);
      taxPercents[row.lineId] = taxPercent;
      return {
        ...invoiceLinePricing(row, {
          quantity: Number(line?.quantity ?? 1),
          discountPercent: Number(line?.discountPercent ?? 0)
        }),
        taxPercent
      };
    });
    const { subtotal, totalTax } = draftInvoiceTotals(priced);
    return {
      invoiceDate: invoice.invoiceDate,
      net: subtotal,
      tax: totalTax,
      taxPercents
    };
  });
}

/** One drafted invoice line, as the agreement's edit needs it. */
export type RentalInvoiceEditLine = {
  /** The invoice line's id: the key of its row in the invoice's edit. */
  id: string;
  rentalAgreementLineId: string | null;
  rentalLineType: Database["public"]["Enums"]["rentalInvoiceLineType"] | null;
  /** A rent line's period without its unit (`rentLinePeriodText`); null with
   *  no period. */
  periodText: string | null;
};

/** One line of a rental invoice that is not drafted yet, as its preview prints it. */
export type RentalInvoicePreviewLine = RentalInvoiceEditLine & {
  description: string;
  unitPrice: number;
  taxPercent: number;
  taxCodeId: string | null;
};

/**
 * The agreement edit's values as one drafted invoice prints them: each rent
 * line of a unit with a saved row gets every value of that row. Changed wording
 * prints the line's period (not its unit) below it, unless the row sets its own
 * Line Details.
 * The values the edit type locks, the invoice's dates among them, are dropped.
 */
export function rentalInvoiceValueEdits(
  edits: ValueEdits | undefined,
  lines: RentalInvoiceEditLine[]
): ValueEdits {
  const rows: Record<string, Record<string, string>> = {};
  for (const line of lines) {
    if (line.rentalLineType !== "Rent") continue;
    const saved = edits?.rows?.[`line:${line.rentalAgreementLineId}`];
    if (!saved) continue;
    // The wording names the unit, so its details are the period alone; a line
    // with no period (a Draft agreement's sample) gets none.
    const period =
      "line.description" in saved && !("line.details" in saved)
        ? line.periodText
        : null;
    rows[`line:${line.id}`] = period
      ? { ...saved, "line.details": period }
      : saved;
  }
  return withoutLockedValueEdits("rentalAgreementInvoice", {
    document: edits?.document,
    rows
  });
}

/** Where the dialog starts: 1 while a Pending period is left, else 0 (the
 *  due charges alone). A unit treated as a sale is never invoiced early, so
 *  its periods do not count. */
export function initialInvoicePeriods(
  lines: { id: string | null; lessorClassification: string | null }[],
  periods: {
    status: string | null;
    isAdjustment: boolean | null;
    rentalAgreementLineId: string | null;
  }[]
): number {
  const saleLineIds = new Set(
    lines
      .filter((line) => line.lessorClassification === "Sale")
      .map((line) => line.id)
  );
  const hasPendingPeriod = periods.some(
    (period) =>
      period.status === "Pending" &&
      !period.isAdjustment &&
      !saleLineIds.has(period.rentalAgreementLineId)
  );
  return hasPendingPeriod ? 1 : 0;
}

/**
 * The refusal for confirming a service contract whose first unbilled day is
 * more than a year before `today`: confirming invoices every period since then
 * at once, so a mistyped start year drafts hundreds of invoices. A contract
 * invoiced elsewhere before sets Billed Through to move that day.
 *
 * @returns The message, or null when the contract may be confirmed.
 */
export function contractBackBillingRefusal(args: {
  startDate: string;
  billedThrough: string | null;
  today: string;
}): string | null {
  const firstUnbilled = args.billedThrough
    ? parseDate(args.billedThrough).add({ days: 1 })
    : parseDate(args.startDate);
  if (
    firstUnbilled.compare(parseDate(args.today).subtract({ years: 1 })) >= 0
  ) {
    return null;
  }
  return `Confirming would invoice every billing period from ${firstUnbilled.toString()} to today at once. Correct the start date, or set Billed Through to the last day already invoiced.`;
}

/** How often a sales order line's deliveries come. Mirrors the Postgres enum
 *  "deliveryScheduleFrequency". */
export const deliveryScheduleFrequencies =
  Constants.public.Enums.deliveryScheduleFrequency;

/**
 * The line types a delivery schedule splits: goods counted in units. A
 * service is not shipped, a comment has no quantity, and a fixed asset is one
 * asset that cannot be sold twice.
 */
export const schedulableLineTypes = [
  "Part",
  "Material",
  "Tool",
  "Fixture",
  "Consumable"
] as const satisfies readonly Database["public"]["Enums"]["salesOrderLineType"][];

export const LOCKED_SALES_ORDER_MESSAGE =
  "Cannot change a locked sales order. Reopen it first.";
export type DeliveryScheduleFrequency =
  (typeof deliveryScheduleFrequencies)[number];

export type PlannedDelivery = {
  /** The ISO date the delivery is due, after a move off a non-working day. */
  date: string;
  /** The ISO date the frequency gives, before any move. */
  calculatedDate: string;
  quantity: number;
};

export const MIN_DELIVERIES = 2;
export const MAX_DELIVERIES = 120;

/**
 * Why a schedule cannot be planned. A code, not a sentence: the dialog words
 * each one in the user's language.
 */
export type DeliveryPlanError =
  | {
      code:
        | "firstDate"
        | "quantity"
        | "frequency"
        | "countNotWhole"
        | "countRange"
        | "endDate"
        | "endBeforeFirst"
        | "tooSmall";
    }
  | { code: "noWorkingDay"; date: string };
// A year of holidays in a row is a data error, not a schedule to search past.
const MAX_WORKING_DAY_SEARCH = 366;

function parseIsoDate(value: string): CalendarDate | null {
  try {
    const date = parseDate(value);
    // parseDate constrains an out-of-range day; a date that does not
    // round-trip was not a real date.
    return date.toString() === value ? date : null;
  } catch {
    return null;
  }
}

/** Delivery `k`, always added from the anchor (never chained), so a 31 May
 *  anchor clamps to 30 June and returns to 31 July. */
function scheduledDeliveryDate(
  anchor: CalendarDate,
  frequency: DeliveryScheduleFrequency,
  k: number
): CalendarDate {
  switch (frequency) {
    case "Week":
      return anchor.add({ weeks: k });
    case "2 Weeks":
      return anchor.add({ weeks: 2 * k });
    case "Month":
      return anchor.add({ months: k });
    case "Quarter":
      return anchor.add({ months: 3 * k });
  }
}

function isWorkingDay(date: CalendarDate, holidays: ReadonlySet<string>) {
  const day = getDayOfWeek(date, "en-US");
  return day !== 0 && day !== 6 && !holidays.has(date.toString());
}

function nearestWorkingDay(
  date: CalendarDate,
  direction: 1 | -1,
  holidays: ReadonlySet<string>
): CalendarDate | null {
  for (let days = 1; days <= MAX_WORKING_DAY_SEARCH; days++) {
    const candidate = date.add({ days: days * direction });
    if (isWorkingDay(candidate, holidays)) return candidate;
  }
  return null;
}

/**
 * The deliveries of a scheduled sales order line: dates from `firstDate` at
 * `frequency`, until `end`, with `totalQuantity` split as evenly as its unit
 * allows (the first rows carry the remainder).
 *
 * A date on a Saturday, Sunday or holiday moves to the working day before, so
 * the customer is not let down. The first delivery moves to the day after
 * instead (before would precede the date typed), as does any delivery whose
 * day before would reach the previous delivery, so the order is kept.
 */
export function planDeliverySchedule(args: {
  firstDate: string;
  frequency: DeliveryScheduleFrequency;
  end: { endDate: string } | { count: number };
  totalQuantity: number;
  holidays: ReadonlySet<string>;
}):
  | { data: PlannedDelivery[]; error: null }
  | { data: null; error: DeliveryPlanError } {
  const refuse = (error: DeliveryPlanError) => ({ data: null, error }) as const;
  const { frequency, end, totalQuantity, holidays } = args;

  const anchor = parseIsoDate(args.firstDate);
  if (!anchor) return refuse({ code: "firstDate" });
  if (!Number.isFinite(totalQuantity) || totalQuantity <= 0) {
    return refuse({ code: "quantity" });
  }
  if (!deliveryScheduleFrequencies.includes(frequency)) {
    return refuse({ code: "frequency" });
  }

  const calculated: CalendarDate[] = [];
  if ("count" in end) {
    if (!Number.isInteger(end.count)) {
      return refuse({ code: "countNotWhole" });
    }
    if (end.count < MIN_DELIVERIES || end.count > MAX_DELIVERIES) {
      return refuse({ code: "countRange" });
    }
    for (let k = 0; k < end.count; k++) {
      calculated.push(scheduledDeliveryDate(anchor, frequency, k));
    }
  } else {
    const endDate = parseIsoDate(end.endDate);
    if (!endDate) return refuse({ code: "endDate" });
    if (endDate.compare(anchor) < 0) {
      return refuse({ code: "endBeforeFirst" });
    }
    // One row past the most allowed, so a longer schedule is refused rather
    // than cut short.
    for (let k = 0; k <= MAX_DELIVERIES; k++) {
      const date = scheduledDeliveryDate(anchor, frequency, k);
      if (date.compare(endDate) > 0) break;
      calculated.push(date);
    }
    if (
      calculated.length < MIN_DELIVERIES ||
      calculated.length > MAX_DELIVERIES
    ) {
      return refuse({ code: "countRange" });
    }
  }

  // A whole total stays in whole units; a decimal one splits in the smallest
  // unit a quantity is stored in. Counting in integer steps keeps the rows
  // summing to the total exactly.
  const rows = calculated.length;
  const step = Number.isInteger(totalQuantity) ? 1 : 10 ** -SCALE;
  const steps = round(totalQuantity / step, 0);
  const extra = steps % rows;
  const stepsPerRow = (steps - extra) / rows;
  if (stepsPerRow === 0) {
    return refuse({ code: "tooSmall" });
  }

  const data: PlannedDelivery[] = [];
  let previous: CalendarDate | null = null;
  for (const [index, calculatedDate] of calculated.entries()) {
    let date: CalendarDate | null = calculatedDate;
    if (!isWorkingDay(calculatedDate, holidays)) {
      const before: CalendarDate | null =
        previous === null
          ? null
          : nearestWorkingDay(calculatedDate, -1, holidays);
      date =
        before && previous && before.compare(previous) > 0
          ? before
          : nearestWorkingDay(calculatedDate, 1, holidays);
      if (!date) {
        return refuse({
          code: "noWorkingDay",
          date: calculatedDate.toString()
        });
      }
    }
    data.push({
      date: date.toString(),
      calculatedDate: calculatedDate.toString(),
      quantity: round((stepsPerRow + (index < extra ? 1 : 0)) * step)
    });
    previous = date;
  }
  return { data, error: null };
}

/**
 * A delivery of a scheduled sales order line promised after `dueBy` waits for
 * a later shipment. Past-due and undated deliveries ship, and so does every
 * line outside a delivery schedule (`dueBy` is null for an unscheduled order).
 */
export function isDeliveryAfterDueBy(
  line: { deliveryScheduleId: string | null; promisedDate: string | null },
  dueBy: string | null
): boolean {
  return (
    dueBy !== null &&
    !!line.deliveryScheduleId &&
    !!line.promisedDate &&
    line.promisedDate.slice(0, 10) > dueBy
  );
}

/**
 * A goods line with quantity left to ship: what a shipment from its order
 * takes. Quantities may arrive as NUMERIC strings from the database.
 */
export function isOpenGoodsLine(line: {
  salesOrderLineType: string | null;
  saleQuantity: number | string | null;
  quantitySent: number | string | null;
}): boolean {
  return (
    (schedulableLineTypes as readonly string[]).includes(
      line.salesOrderLineType ?? ""
    ) && Number(line.saleQuantity ?? 0) > Number(line.quantitySent ?? 0)
  );
}

/** What ordering and grouping deliveries reads from a sales order line. */
type DeliveryLineFields = {
  deliveryScheduleId: string | null;
  promisedDate: string | null;
  sortOrder: number;
};

/** The deliveries of a schedule in order: by promised date, then line order. */
export function compareDeliveries(
  a: DeliveryLineFields,
  b: DeliveryLineFields
) {
  return (
    (a.promisedDate ?? "\uffff").localeCompare(b.promisedDate ?? "\uffff") ||
    a.sortOrder - b.sortOrder
  );
}

export type ScheduledLineEntry<L> =
  | { type: "line"; line: L }
  | { type: "schedule"; scheduleId: string; lines: L[] };

/**
 * Unscheduled lines in their order; the deliveries of a schedule together,
 * where its first line sits, by promised date then line order.
 */
export function groupLinesBySchedule<L extends DeliveryLineFields>(
  lines: L[]
): ScheduledLineEntry<L>[] {
  const byScheduleId = new Map<string, L[]>();
  for (const line of lines) {
    if (!line.deliveryScheduleId) continue;
    const group = byScheduleId.get(line.deliveryScheduleId) ?? [];
    group.push(line);
    byScheduleId.set(line.deliveryScheduleId, group);
  }
  const entries: ScheduledLineEntry<L>[] = [];
  const placed = new Set<string>();
  for (const line of lines) {
    const scheduleId = line.deliveryScheduleId;
    if (!scheduleId) {
      entries.push({ type: "line", line });
      continue;
    }
    if (placed.has(scheduleId)) continue;
    placed.add(scheduleId);
    entries.push({
      type: "schedule",
      scheduleId,
      lines: (byScheduleId.get(scheduleId) ?? []).toSorted(compareDeliveries)
    });
  }
  return entries;
}

type DeliveryLineAmounts = Record<
  "shippingCost" | "addOnCost" | "nonTaxableAddOnCost",
  number
>;

/**
 * A line's shipping and add-on costs split over its deliveries in proportion
 * to their quantities, each part rounded to the currency's `decimals`. The
 * last part takes what the others leave, so the parts sum to the amount.
 */
export function splitLineAmounts(
  amounts: DeliveryLineAmounts,
  quantities: number[],
  decimals: number
): DeliveryLineAmounts[] {
  if (quantities.length === 0) return [];
  const totalQuantity = quantities.reduce((sum, quantity) => sum + quantity, 0);
  const parts: DeliveryLineAmounts[] = quantities.map(() => ({
    shippingCost: 0,
    addOnCost: 0,
    nonTaxableAddOnCost: 0
  }));
  const last = quantities.length - 1;
  for (const key of [
    "shippingCost",
    "addOnCost",
    "nonTaxableAddOnCost"
  ] as const) {
    let placed = 0;
    for (let index = 0; index < last; index++) {
      // With no quantity to weigh by, the last part takes the whole amount.
      const part =
        totalQuantity > 0
          ? round((amounts[key] * quantities[index]!) / totalQuantity, decimals)
          : 0;
      parts[index]![key] = part;
      placed += part;
    }
    parts[last]![key] = round(amounts[key] - placed, decimals);
  }
  return parts;
}
