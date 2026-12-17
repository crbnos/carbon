// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { EPSILON, round, SCALE } from "@carbon/database/precision";
import type { BillTaxLine } from "../../../core/bill-tax-plan";
import {
  JournalEntrySyncError,
  providerAuthFailure
} from "../../../core/posting";
import { resolveProviderTaxRate } from "../../../core/provider-tax";
import type {
  SalesDocumentComponent,
  SalesDocumentComponents
} from "../../../core/sales-document-components";
import {
  buildTaxCodeMappingLookup,
  TAX_DIRECTIONS,
  type TaxCodeMapping,
  type TaxDirection,
  type TaxRateOption
} from "../../../core/tax-mapping";
import { RatelimitError } from "../../../core/utils";
import type { Qbo } from "../models";
import type { QboProvider } from "../provider";

export type QboInvoiceTaxCatalog = {
  country: string;
  taxCodes: readonly Qbo.TaxCode[];
  taxRates: readonly Qbo.TaxRate[];
};

/** Carbon tax code mappings, keyed by `buildTaxCodeMappingEntityId`. */
export type QboTaxCodeMappings = ReadonlyMap<string, TaxCodeMapping>;

/** Provider.query already paginates; one catalog promise is shared by a syncer batch. */
export async function loadQboInvoiceTaxCatalog(
  provider: QboProvider
): Promise<QboInvoiceTaxCatalog> {
  const [company, codes, rates] = await Promise.all([
    provider.getCompanyInfo(),
    provider.query<Qbo.TaxCode>("TaxCode"),
    provider.query<Qbo.TaxRate>("TaxRate")
  ]);
  if (!company?.Country || !/^[A-Z]{2}$/i.test(company.Country)) {
    throw new Error(
      "Cannot resolve QuickBooks tax jurisdiction: company country is missing"
    );
  }
  return {
    country: company.Country.toUpperCase(),
    taxCodes: codes.filter((code) => code.Active !== false),
    taxRates: rates.filter((rate) => rate.Active !== false)
  };
}

export function isQboUsCompany(
  catalog: Pick<QboInvoiceTaxCatalog, "country">
): boolean {
  return catalog.country.toUpperCase() === "US";
}

/**
 * The directions a company's Carbon tax codes map to QuickBooks codes in. A
 * US company tracks no purchase tax: its bills, purchase orders and vendor
 * credits send no tax fields and read no purchase mapping.
 */
export function qboTaxDirections(country: string): readonly TaxDirection[] {
  return country.toUpperCase() === "US" ? ["sales"] : TAX_DIRECTIONS;
}

/**
 * One syncer's tax reads: the QuickBooks catalog and the Carbon tax code
 * mappings, each read at most once and dropped again when the read fails, so
 * the next document retries it. A failed read is the retryable Warning
 * UNMAPPED_TAX_CODES.
 */
export class QboTaxContext {
  private catalogPromise?: Promise<QboInvoiceTaxCatalog>;
  private mappingsPromise?: Promise<QboTaxCodeMappings>;

  constructor(
    private readonly source: {
      catalog: () => Promise<QboInvoiceTaxCatalog>;
      mappings: () => Promise<{
        data: TaxCodeMapping[] | null;
        error: string | null;
      }>;
    }
  ) {}

  catalog(documentId: string): Promise<QboInvoiceTaxCatalog> {
    this.catalogPromise ??= this.source.catalog().catch((error) => {
      this.catalogPromise = undefined;
      throw error;
    });
    return this.catalogPromise.catch((error) => {
      throw unavailable(documentId, "Tax catalog unavailable", error);
    });
  }

  mappings(documentId: string): Promise<QboTaxCodeMappings> {
    this.mappingsPromise ??= this.source
      .mappings()
      .then(({ data, error }) => {
        if (error || !data) throw new Error(error ?? "no tax code mappings");
        return buildTaxCodeMappingLookup(data);
      })
      .catch((error) => {
        this.mappingsPromise = undefined;
        throw error;
      });
    return this.mappingsPromise.catch((error) => {
      throw unavailable(documentId, "Tax code mappings unavailable", error);
    });
  }
}

function unavailable(
  documentId: string,
  reason: string,
  error: unknown
): Error {
  // Throttled is not a tax problem: the drain retries it later.
  if (error instanceof RatelimitError) return error;
  const auth = providerAuthFailure(error);
  if (auth) return new JournalEntrySyncError(auth);
  return new JournalEntrySyncError({
    errorCode: "UNMAPPED_TAX_CODES",
    warning: true,
    message: `Cannot read QuickBooks tax configuration: ${error instanceof Error ? error.message : String(error)}`,
    metadata: { documentId, reason }
  });
}

function taxWarning(
  reason: string,
  metadata: Record<string, unknown>
): JournalEntrySyncError {
  return new JournalEntrySyncError({
    errorCode: "UNMAPPED_TAX_CODES",
    warning: true,
    message: `Cannot sync tax: ${reason}. Resolve the QuickBooks tax configuration or the integration's Tax Rates tab, then retry.`,
    metadata: { ...metadata, reason }
  });
}

function directionRates(
  code: Qbo.TaxCode,
  direction: TaxDirection
): NonNullable<Qbo.TaxCode["SalesTaxRateList"]>["TaxRateDetail"] {
  const list =
    direction === "sales" ? code.SalesTaxRateList : code.PurchaseTaxRateList;
  return list?.TaxRateDetail ?? [];
}

/**
 * The component rates of a US sales tax code: QuickBooks returns every US
 * code as a tax group (`TaxGroup: true`, even with one rate), charged as the
 * sum of its rates, each on the line's amount. Null when a component is
 * missing, inactive, has no rate, or is charged on another tax.
 */
export function qboUsSalesRates(
  catalog: Pick<QboInvoiceTaxCatalog, "taxRates">,
  code: Qbo.TaxCode
): Qbo.TaxRate[] | null {
  const details = code.SalesTaxRateList?.TaxRateDetail ?? [];
  if (code.Active === false || details.length === 0) return null;
  const rates: Qbo.TaxRate[] = [];
  for (const detail of details) {
    if (
      (detail.TaxTypeApplicable &&
        detail.TaxTypeApplicable !== "TaxOnAmount") ||
      (detail.TaxOnTaxOrder != null && detail.TaxOnTaxOrder !== 0)
    )
      return null;
    const rate = catalog.taxRates.find(
      (candidate) =>
        candidate.Id === detail.TaxRateRef.value && candidate.Active !== false
    );
    if (!rate || !Number.isFinite(rate.RateValue)) return null;
    rates.push(rate);
  }
  return rates;
}

/**
 * The marker a US line with no tax goes out with. Intuit documents TAX and
 * NON as protocol values, not catalog rows, so NON is offered as the 0% sales
 * option whether or not the company's catalog lists it: an exempt Carbon code
 * maps to it.
 */
export const QBO_US_NON_TAXABLE = "NON";

/**
 * A rate QuickBooks charges in its own way (zero-rated, adjustment). It marks
 * every ordinary rate `NONE`, so only another value is special.
 */
function isSpecialQboRate(rate: Qbo.TaxRate): boolean {
  return Boolean(rate.SpecialTaxType) && rate.SpecialTaxType !== "NONE";
}

/** A US code's charged percentage: the sum of its component rates. */
function usSalesPercent(rates: readonly Qbo.TaxRate[]): number {
  return round(rates.reduce((sum, rate) => sum + rate.RateValue!, 0));
}

/**
 * The mapping tab's options from the QuickBooks catalog: a code with exactly
 * one rate in the direction's list (SalesTaxRateList for sales,
 * PurchaseTaxRateList for purchases). `RateValue` is in percent points; the
 * option rate is a 0..1 fraction. Outside the US a code with several rates is
 * not offered, whatever QuickBooks' tax-group flag says. A US company offers
 * its sales codes, groups included, at the sum of their rates
 * (`qboUsSalesRates`), and no purchase codes (`qboTaxDirections`).
 */
export function qboTaxOptions(
  catalog: Pick<QboInvoiceTaxCatalog, "country" | "taxCodes" | "taxRates">,
  direction: TaxDirection
): TaxRateOption[] {
  if (isQboUsCompany(catalog)) {
    if (direction !== "sales") return [];
    const nonTaxable = catalog.taxCodes.find(
      (code) => code.Id === QBO_US_NON_TAXABLE
    );
    const groups = catalog.taxCodes.flatMap((code) => {
      if (code.Id === QBO_US_NON_TAXABLE) return [];
      const rates = qboUsSalesRates(catalog, code);
      if (!rates) return [];
      return [
        {
          id: code.Id,
          name: code.Name ?? code.Id,
          rate: usSalesPercent(rates) / 100,
          direction
        }
      ];
    });
    return [
      {
        id: QBO_US_NON_TAXABLE,
        name: nonTaxable?.Name ?? QBO_US_NON_TAXABLE,
        rate: 0,
        direction
      },
      ...groups
    ];
  }
  const rates = new Map(catalog.taxRates.map((rate) => [rate.Id, rate]));
  return catalog.taxCodes.flatMap((code) => {
    const details = directionRates(code, direction);
    // QuickBooks marks every code outside the US as a tax group too, one-rate
    // codes included (a UK "20.0% S"): one rate in the direction's list is
    // what makes a code single-rate, not that flag.
    if (details.length !== 1) return [];
    const rate = rates.get(details[0]!.TaxRateRef.value);
    if (!rate) return [];
    return [
      {
        id: code.Id,
        name: code.Name ?? code.Id,
        rate: (rate.RateValue ?? 0) / 100,
        direction
      }
    ];
  });
}

/**
 * An active single-rate code and its one rate in the direction's list. The
 * `TaxGroup` flag says nothing here: QuickBooks sets it on every UK code.
 */
export function qboCodeRate(
  catalog: Pick<QboInvoiceTaxCatalog, "taxCodes" | "taxRates">,
  codeId: string,
  direction: TaxDirection
): { code: Qbo.TaxCode; rate: Qbo.TaxRate } | null {
  const code = catalog.taxCodes.find(
    (candidate) => candidate.Id === codeId && candidate.Active !== false
  );
  if (!code) return null;
  const details = directionRates(code, direction);
  if (details.length !== 1) return null;
  const rate = catalog.taxRates.find(
    (candidate) =>
      candidate.Id === details[0]!.TaxRateRef.value &&
      candidate.Active !== false
  );
  if (!rate || !Number.isFinite(rate.RateValue)) return null;
  return { code, rate };
}

/** QuickBooks names its out-of-scope code these ways outside the US. */
const NON_TAXABLE_CODE_NAMES: ReadonlySet<string> = new Set([
  "no vat",
  "out of scope",
  "non"
]);

/**
 * The codes that could be the company's non-taxable code: a code QuickBooks
 * marks `Taxable: false` with no rate for the direction, else a code named
 * "No VAT" / "Out of Scope" / "NON" with no rate or a 0% rate.
 */
export function findQboNonTaxableCodes(
  catalog: Pick<QboInvoiceTaxCatalog, "taxCodes" | "taxRates">,
  direction: TaxDirection
): Qbo.TaxCode[] {
  const codes = catalog.taxCodes.filter((code) => code.Active !== false);
  const rateless = codes.filter(
    (code) =>
      code.Taxable === false && directionRates(code, direction).length === 0
  );
  if (rateless.length > 0) return rateless;
  return codes.filter((code) => {
    if (!NON_TAXABLE_CODE_NAMES.has((code.Name ?? "").trim().toLowerCase()))
      return false;
    if (directionRates(code, direction).length === 0) return true;
    return qboCodeRate(catalog, code.Id, direction)?.rate.RateValue === 0;
  });
}

/**
 * The code an untaxed purchase line, or the non-recoverable remainder of a
 * bill line, goes out with outside the US. Exactly one candidate, else the
 * Warning — never a guess.
 */
export function qboNonTaxableCode(
  catalog: Pick<QboInvoiceTaxCatalog, "taxCodes" | "taxRates">,
  direction: TaxDirection,
  documentId: string
): Qbo.TaxCode {
  const candidates = findQboNonTaxableCodes(catalog, direction);
  if (candidates.length === 1) return candidates[0]!;
  throw taxWarning(
    candidates.length === 0
      ? `QuickBooks has no non-taxable ${direction} tax code (such as "No VAT") for untaxed amounts`
      : `QuickBooks has ${candidates.length} non-taxable ${direction} tax codes and Carbon cannot choose one for untaxed amounts`,
    {
      documentId,
      direction,
      candidateTaxCodeIds: candidates.map((code) => code.Id)
    }
  );
}

/**
 * The QuickBooks code one line goes out with: the mapped code of its Carbon
 * tax code, or for a legacy line the one rate matching its percentage
 * (`resolveProviderTaxRate`, which also checks the amount to one minor unit).
 * The code must still be an active single-rate code of the direction.
 */
export function resolveQboLineTax(args: {
  documentId: string;
  direction: TaxDirection;
  taxCodeId: string | null;
  taxPercent: number;
  netAmount: number;
  taxAmount: number;
  decimalPlaces: number;
  catalog: QboInvoiceTaxCatalog;
  mappings: QboTaxCodeMappings;
}): { code: Qbo.TaxCode; rate: Qbo.TaxRate } {
  const resolved = resolveProviderTaxRate({
    documentId: args.documentId,
    direction: args.direction,
    taxCodeId: args.taxCodeId,
    taxPercent: args.taxPercent,
    netAmount: args.netAmount,
    taxAmount: args.taxAmount,
    decimalPlaces: args.decimalPlaces,
    mappings: args.mappings,
    options: qboTaxOptions(args.catalog, args.direction)
  });
  const match = qboCodeRate(args.catalog, resolved.externalId, args.direction);
  if (!match) {
    throw taxWarning(
      `QuickBooks tax code ${resolved.externalName} is not an active single-rate ${args.direction} code`,
      {
        documentId: args.documentId,
        taxCodeId: args.taxCodeId,
        direction: args.direction,
        externalId: resolved.externalId
      }
    );
  }
  return match;
}

/**
 * The QuickBooks code and rates one sales line goes out with
 * (`resolveQboLineTax`). A US code may be a group of several rates
 * (`qboUsSalesRates`); outside the US it has one.
 */
function resolveQboSalesLineTax(
  args: Omit<Parameters<typeof resolveQboLineTax>[0], "direction">
): { code: Qbo.TaxCode; rates: Qbo.TaxRate[] } {
  if (!isQboUsCompany(args.catalog)) {
    const { code, rate } = resolveQboLineTax({ ...args, direction: "sales" });
    return { code, rates: [rate] };
  }
  const resolved = resolveProviderTaxRate({
    documentId: args.documentId,
    direction: "sales",
    taxCodeId: args.taxCodeId,
    taxPercent: args.taxPercent,
    netAmount: args.netAmount,
    taxAmount: args.taxAmount,
    decimalPlaces: args.decimalPlaces,
    mappings: args.mappings,
    options: qboTaxOptions(args.catalog, "sales")
  });
  // An exempt code goes out at the NON marker, with no rate
  // (`resolveProviderTaxRate` has checked the line charges no tax).
  if (resolved.externalId === QBO_US_NON_TAXABLE) {
    return { code: { Id: QBO_US_NON_TAXABLE }, rates: [] };
  }
  const code = args.catalog.taxCodes.find(
    (candidate) => candidate.Id === resolved.externalId
  );
  const rates = code ? qboUsSalesRates(args.catalog, code) : null;
  if (!code || !rates) {
    throw taxWarning(
      `QuickBooks tax code ${resolved.externalName} is not an active sales tax code`,
      {
        documentId: args.documentId,
        taxCodeId: args.taxCodeId,
        direction: "sales",
        externalId: resolved.externalId
      }
    );
  }
  return { code, rates };
}

/**
 * The tax lines QuickBooks books for a US transaction code: it recomputes them
 * from the code, each rate on the transaction's taxable net rounded on its
 * own, and ignores the amounts and `TotalTax` sent (seen on a US sandbox).
 */
function usTaxLines(
  lines: ReadonlyArray<{ rates: readonly Qbo.TaxRate[]; netAmount: number }>,
  decimalPlaces: number
): Array<{ rate: Qbo.TaxRate; netAmount: number; taxAmount: number }> {
  const byRate = new Map<string, { rate: Qbo.TaxRate; net: number }>();
  for (const line of lines) {
    for (const rate of line.rates) {
      const total = byRate.get(rate.Id) ?? { rate, net: 0 };
      total.net += line.netAmount;
      byRate.set(rate.Id, total);
    }
  }
  return [...byRate.values()].map(({ rate, net }) => ({
    rate,
    netAmount: net,
    taxAmount: round((net * rate.RateValue!) / 100, decimalPlaces)
  }));
}

/**
 * `TxnTaxDetail` from resolved lines: one `TaxLine` per QuickBooks rate, and
 * `TotalTax` their sum. A line at a mapped 0% rate (zero-rated, exempt) keeps
 * its tax line, so its net reaches the return; a line at the non-taxable code
 * has no rate and no tax line. Undefined when no line has a rate.
 */
export function buildQboTxnTaxDetail(
  lines: ReadonlyArray<{
    rate: Qbo.TaxRate | null | undefined;
    netAmount: number;
    taxAmount: number;
  }>,
  decimalPlaces: number
): Qbo.TxnTaxDetail | undefined {
  const byRate = new Map<
    string,
    { rate: Qbo.TaxRate; amount: number; net: number }
  >();
  for (const line of lines) {
    if (!line.rate) continue;
    const total = byRate.get(line.rate.Id) ?? {
      rate: line.rate,
      amount: 0,
      net: 0
    };
    total.amount += line.taxAmount;
    total.net += line.netAmount;
    byRate.set(line.rate.Id, total);
  }
  if (byRate.size === 0) return undefined;
  const TaxLine = [...byRate.values()].map((total) => ({
    Amount: round(total.amount, decimalPlaces),
    DetailType: "TaxLineDetail" as const,
    TaxLineDetail: {
      TaxRateRef: { value: total.rate.Id },
      NetAmountTaxable: round(total.net, decimalPlaces),
      PercentBased: true as const,
      TaxPercent: round(total.rate.RateValue!)
    }
  }));
  return {
    TotalTax: round(
      TaxLine.reduce((sum, line) => sum + line.Amount, 0),
      decimalPlaces
    ),
    TaxLine
  };
}

/** The sales document shape the tax resolution reads. Invoices pass their
 *  components; a credit memo passes one component. */
export type QboTaxedSalesDocument = Pick<
  SalesDocumentComponents,
  "invoiceId" | "decimalPlaces" | "totalTax"
> & {
  components: ReadonlyArray<
    Pick<
      SalesDocumentComponent,
      "id" | "taxPercent" | "taxAmount" | "netAmount" | "taxCodeId"
    >
  >;
};

/**
 * Translate existing Carbon tax facts; never create tax codes or determine new
 * tax. A component with a Carbon tax code uses its mapped QuickBooks code; a
 * legacy component (no code) matches its percentage to the catalog.
 */
export function resolveQboInvoiceTax(args: {
  document: QboTaxedSalesDocument;
  catalog: QboInvoiceTaxCatalog;
  mappings?: QboTaxCodeMappings;
}): {
  lineTaxCodeRefs: ReadonlyMap<string, Qbo.Ref>;
  txnTaxDetail: Qbo.TxnTaxDetail | undefined;
} {
  const { document, catalog } = args;
  const mappings = args.mappings ?? new Map<string, TaxCodeMapping>();
  const requestedRates = [
    ...new Set(document.components.map((line) => line.taxPercent))
  ];
  const codes = catalog.taxCodes.filter((code) => code.Active !== false);
  const fail = (
    reason: string,
    candidates: readonly Qbo.TaxCode[] = codes
  ): never => {
    throw new JournalEntrySyncError({
      errorCode: "UNMAPPED_TAX_CODES",
      warning: true,
      message: `Cannot sync invoice tax (${requestedRates.map((rate) => `${round(rate * 100)}%`).join(", ")}): ${reason}. Resolve the QuickBooks tax configuration, then retry.`,
      metadata: {
        invoiceId: document.invoiceId,
        requestedRates,
        candidateTaxCodeIds: candidates.map((code) => code.Id),
        reason
      }
    });
  };
  if (!/^[A-Z]{2}$/i.test(catalog.country))
    fail("Company country/jurisdiction is missing");
  if (
    !Number.isInteger(document.decimalPlaces) ||
    document.decimalPlaces < 0 ||
    document.decimalPlaces > SCALE
  )
    fail("Invalid document tax precision");
  const isUS = isQboUsCompany(catalog);
  const rates = new Map(
    catalog.taxRates
      .filter((rate) => rate.Active !== false)
      .map((rate) => [rate.Id, rate])
  );
  // Legacy components (no Carbon tax code) match their percentage.
  const legacyRates = new Set(
    document.components
      .filter((line) => !line.taxCodeId)
      .map((line) => line.taxPercent)
  );
  const resolved = new Map<
    number,
    { code: Qbo.TaxCode; rates: Qbo.TaxRate[] }
  >();
  for (const fraction of legacyRates) {
    if (!Number.isFinite(fraction) || fraction < 0)
      fail("Unsupported source fractional tax rate");
    if (fraction === 0 && isUS) continue;
    const percentage = round(fraction * 100);
    let candidates: Array<{ code: Qbo.TaxCode; rates: Qbo.TaxRate[] }> = [];
    for (const code of codes) {
      if (isUS) {
        const usRates = qboUsSalesRates(catalog, code);
        if (
          usRates &&
          usRates.every(
            (rate) =>
              (rate.EffectiveTaxRate?.length ?? 0) === 0 &&
              !isSpecialQboRate(rate)
          ) &&
          Math.abs(usSalesPercent(usRates) - percentage) <= EPSILON
        )
          candidates.push({ code, rates: usRates });
        continue;
      }
      const details = code.SalesTaxRateList?.TaxRateDetail ?? [];
      if (fraction === 0 && code.Taxable === false && details.length === 0) {
        candidates.push({ code, rates: [] });
        continue;
      }
      if (details.length !== 1) continue;
      const detail = details[0]!;
      if (
        (detail.TaxTypeApplicable &&
          detail.TaxTypeApplicable !== "TaxOnAmount") ||
        (detail.TaxOnTaxOrder != null && detail.TaxOnTaxOrder !== 0) ||
        (detail.TaxOrder != null && detail.TaxOrder > 1)
      )
        continue;
      const rate = rates.get(detail.TaxRateRef.value);
      if (
        !rate ||
        !Number.isFinite(rate.RateValue) ||
        (rate.EffectiveTaxRate?.length ?? 0) > 0 ||
        isSpecialQboRate(rate)
      )
        continue;
      if (Math.abs(round(rate.RateValue!) - percentage) <= EPSILON)
        candidates.push({ code, rates: [rate] });
    }
    // Several 0% codes (zero-rated, exempt, no VAT): an untaxed amount takes
    // the company's non-taxable code when it is one of them.
    if (fraction === 0 && candidates.length > 1) {
      const nonTaxable = findQboNonTaxableCodes(catalog, "sales");
      const preferred = candidates.filter(
        (match) =>
          nonTaxable.length === 1 && match.code.Id === nonTaxable[0]!.Id
      );
      if (preferred.length === 1) candidates = preferred;
    }
    if (candidates.length !== 1)
      fail(
        candidates.length === 0
          ? `No supported simple active sales tax code reproduces ${percentage}% (missing, compound, dated, or purchase-only configuration)`
          : `Multiple active sales tax codes match ${percentage}%`,
        candidates.map((match) => match.code)
      );
    resolved.set(fraction, candidates[0]!);
  }
  // US line refs are protocol markers, not query-returned TaxCode IDs.
  // Intuit's SDK quickstart documents TAX/NON; transaction rates still come
  // from the actual catalog resolved above.
  const marker = (taxable: boolean): Qbo.Ref => ({
    value: taxable ? "TAX" : QBO_US_NON_TAXABLE
  });
  const lineTaxCodeRefs = new Map<string, Qbo.Ref>();
  const taxLines: Array<{
    rate: Qbo.TaxRate;
    netAmount: number;
    taxAmount: number;
  }> = [];
  const usTaxedLines: Array<{
    rates: readonly Qbo.TaxRate[];
    netAmount: number;
  }> = [];
  const transactionCodes = new Map<string, Qbo.TaxCode>();
  for (const line of document.components) {
    if (!Number.isFinite(line.taxAmount) || !Number.isFinite(line.netAmount))
      fail("Non-finite document tax component");
    const taxCodeId = line.taxCodeId;
    const match = taxCodeId
      ? resolveQboSalesLineTax({
          documentId: document.invoiceId,
          taxCodeId,
          taxPercent: line.taxPercent,
          netAmount: line.netAmount,
          taxAmount: line.taxAmount,
          decimalPlaces: document.decimalPlaces,
          catalog,
          mappings
        })
      : resolved.get(line.taxPercent);
    const codeRef = isUS
      ? marker(line.taxPercent !== 0)
      : { value: match!.code.Id };
    lineTaxCodeRefs.set(line.id, codeRef);
    const expected = round(
      line.netAmount * line.taxPercent,
      document.decimalPlaces
    );
    const envelope = 1 / 10 ** document.decimalPlaces + EPSILON;
    if (
      Math.abs(expected - line.taxAmount) > envelope ||
      (line.taxPercent === 0 && line.taxAmount !== 0)
    ) {
      fail(
        `Supplied tax on component ${line.id} cannot be reproduced by its percentage`
      );
    }
    // An untaxed legacy amount carries no tax line; a mapped 0% code keeps
    // one outside the US, so its net reaches the return.
    if (line.taxPercent === 0 && (!taxCodeId || isUS)) continue;
    if (line.taxPercent !== 0)
      transactionCodes.set(match!.code.Id, match!.code);
    if (isUS) {
      usTaxedLines.push({ rates: match!.rates, netAmount: line.netAmount });
      continue;
    }
    for (const rate of match!.rates) {
      taxLines.push({
        rate,
        netAmount: line.netAmount,
        taxAmount: line.taxAmount
      });
    }
  }
  if (isUS && transactionCodes.size > 1)
    fail("US invoices support only one transaction tax code", [
      ...transactionCodes.values()
    ]);
  const detail = buildQboTxnTaxDetail(
    isUS ? usTaxLines(usTaxedLines, document.decimalPlaces) : taxLines,
    document.decimalPlaces
  );
  const totalTax = detail?.TotalTax ?? 0;
  if (!Number.isFinite(document.totalTax))
    fail("Native tax detail does not reconcile to the document tax total");
  // A US code of several rates is booked at each rate rounded on its own,
  // which can differ from Carbon's tax by a cent: never book a different
  // amount than Carbon's.
  if (isUS && Math.abs(totalTax - document.totalTax) > EPSILON) {
    const [code] = transactionCodes.values();
    const severalRates = (detail?.TaxLine?.length ?? 0) > 1;
    fail(
      `QuickBooks would book ${totalTax} tax with tax code ${code?.Name ?? code?.Id} where Carbon has ${document.totalTax}${
        severalRates
          ? ", because it rounds each of the code's rates on its own. Map the Carbon tax code to a QuickBooks code with one combined rate"
          : ""
      }`
    );
  }
  if (Math.abs(totalTax - document.totalTax) > EPSILON)
    fail("Native tax detail does not reconcile to the document tax total");
  if (!detail) return { lineTaxCodeRefs, txnTaxDetail: undefined };
  const [transactionCode] = transactionCodes.values();
  return {
    lineTaxCodeRefs,
    txnTaxDetail: {
      ...(isUS && transactionCode
        ? { TxnTaxCodeRef: { value: transactionCode.Id } }
        : {}),
      TotalTax: document.totalTax,
      TaxLine: detail.TaxLine
    }
  };
}

/** One QuickBooks line of a purchase document, from one planned line. */
export type QboPurchaseTaxPart = {
  line: BillTaxLine;
  codeRef: Qbo.Ref;
  rate: Qbo.TaxRate | null;
};

/**
 * The QuickBooks tax code of each planned purchase line outside the US
 * (`planBillTaxLines` / `allocateRecoverableTax` decide the amounts and the
 * tax; this only names the codes):
 * - a line with tax goes at its Carbon code's mapped purchase code
 *   (`resolveQboLineTax`, which also checks the tax to one minor unit); a
 *   zero-rated code keeps its rate with tax 0, so its net reaches the return;
 * - a line with no tax goes at the company's non-taxable code.
 */
export function resolveQboPurchaseTaxLines(args: {
  documentId: string;
  lines: readonly BillTaxLine[];
  decimalPlaces: number;
  catalog: QboInvoiceTaxCatalog;
  mappings: QboTaxCodeMappings;
}): QboPurchaseTaxPart[] {
  let nonTaxable: Qbo.Ref | undefined;
  return args.lines.map((line) => {
    if (!line.tax) {
      nonTaxable ??= {
        value: qboNonTaxableCode(args.catalog, "purchase", args.documentId).Id
      };
      return { line, codeRef: nonTaxable, rate: null };
    }
    const match = resolveQboLineTax({
      documentId: args.documentId,
      direction: "purchase",
      taxCodeId: line.tax.taxCodeId,
      taxPercent: line.tax.taxPercent,
      netAmount: line.amount,
      taxAmount: line.tax.taxAmount,
      decimalPlaces: args.decimalPlaces,
      catalog: args.catalog,
      mappings: args.mappings
    });
    return { line, codeRef: { value: match.code.Id }, rate: match.rate };
  });
}
