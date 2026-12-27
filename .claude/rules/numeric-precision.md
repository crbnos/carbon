---
paths:
  - "packages/database/src/precision.ts"
  - "packages/utils/src/format.ts"
  - "ci/checks/src/conformance/migrations/**"
  - "ci/checks/src/conformance/numbers/**"
  - "ci/checks/src/sources/typescript.ts"
  - "packages/form/src/components/Number.tsx"
  - "packages/ee/src/accounting/providers/xero/serialize.ts"
  - "apps/erp/app/components/Form/TaxFields.tsx"
  - "apps/erp/app/hooks/useCurrencies.ts"
  - "apps/erp/app/hooks/useCurrencyFormatter.tsx"
  - "apps/erp/app/components/Money.tsx"
  - "apps/erp/app/components/HeadlineMoney.tsx"
  - "packages/react/src/MoneyText.tsx"
---

# Numeric precision and formatting

Applies to every price, rate, quantity and amount: how it is stored, rounded, shown and typed. The rounding API is `packages/database/src/precision.ts` (`@carbon/database/precision`, re-exported by `@carbon/utils`); the digit kinds are `packages/utils/src/format.ts`. Their doc comments and tests state how each function behaves.

## Do

- Store internal values at `SCALE` (5): per-unit prices, rates (0–1 fractions), quantities, GL lines, exchange rates. Store settlement values at `currency.decimalPlaces`: document principal, cash and memo totals, document totals and tax. Columns are bare `NUMERIC`, so the code enforces the scale.
- Store a quantity derived as 1 / a stored whole count unrounded, such as a bill of materials line's `partsPerUnit` (`partsPerUnitQuantity`). The count is the exact value, and count × quantity must stay whole: 130 parts at 26 per unit need 5 units, not 4.9998.
- Take a currency's decimals from `currency.decimalPlaces` (the group-scoped currency configuration), never from a literal or a `= 2` default. It overrides Intl/CLDR.
- Round only at persist, display and compare. Keep intermediates at full precision; let Postgres compute derived values; accumulate a sum, then round once.
- Round with `round`, `scrapAllowance`, `applyRate` and `deriveRate`. Derive a rate from an amount only with `deriveRate`. Compare with `equals` / `EPSILON`. Use `round(x, 0, RoundingMode.Up)` for a whole-unit ceiling.
- Apportion a total across parts with `distributeRoundingResidual`. Putting the whole residual on one part breaks that part's own percent/amount pair, and providers refuse the invoice.
- Check a ledger with `assertBalanced` and a `label` that names the journal and its currency. Keep each posting path's tolerance; change one only with its own numerical proof.
- Convert at the document boundary with `@carbon/database/accounting-currency`: `toBaseAmount` (divide, internal precision) and `toDocumentAmount` (multiply, settlement precision). Document `exchangeRate` is foreign units per base unit; invert it where a provider expects the other direction.
- Know each amount's currency before converting. Sales line amounts and unprefixed generated purchase amounts are base. Purchase `supplier*` amounts, payment cash and fees, and memo amounts are document currency. `invoiceSettlement.appliedAmount`, discounts, write-offs and stored FX are base; `sourceAmount` is exact source-document principal.
- Track payment completion in document units. A positive document remainder stays payable even when its base amount rounds to zero.
- Write `taxPercent` and its amount together, always. Copy the percent when the source has one; derive it once (`deriveRate` over `taxableBase(unitPrice, quantity, shippingCost)`) when only an amount exists.
- Build a tax denominator with `taxableBase` (`packages/utils/src/tax.ts`). It reads an emptied input (NaN) as 0 before the sum; after the sum nothing can recover it.
- Couple the pair in the UI with `TaxFields` and `useTaxPair`: a percent edit derives the amount through `applyRate`, an amount edit derives the rate, a base change re-derives the amount.
- Pick a named kind for every number on screen: `formatMoney`, `formatPercent`, `formatQuantity`, `formatExchangeRate`, or the hooks `useCurrencyFormatter` (`rate`, `compact`, `wholeUnits`), `usePercentFormatter` (`"progress"` for a progress figure) and `useQuantityFormatter`.
- Treat a per-unit price or cost as a rate: it pads to the currency's decimals and carries up to `SCALE`. Money (what someone pays) has the currency's decimals as both floor and ceiling.
- Give every editable number `INPUT_FORMAT.*` and, if it has a step, `INPUT_STEP.*`. React Aria commits `parse(format(x))` and snaps to the step, so both decide the stored value.
- Show an amount with `<Money value currency />` (`~/components/Money`), passing the base currency explicitly (`useBaseCurrency()`). A component handed a formatter renders `<MoneyText value formatter />`. A metric card figure is `HeadlineMoney`.
- Use a formatted string only where JSX cannot go: aria-labels, toasts, translated sentences, chart axes, `<option>`, CSV export, search and sort.
- Give a table footer total in a currency `meta.totalCurrency`; with rows in several currencies, give `meta.totalValue` the per-row base amount.
- Read an inspection reading with `MEASUREMENT_FORMAT` / `INPUT_FORMAT.measurement` and write it with `formatReading`. It is never rounded.
- On a public page that wants the trailing-zero preference, pass the company's settings down through `CompanySettingsProvider`. `useCompanySettings` finds nothing outside the authenticated root.
- Fix a new check finding. Baseline only sites outside the class: whole counts, calendar buckets, relative time, file sizes, pixel geometry, pagination.

## Never

- Never pass a numeric literal as a `scale` outside `precision.ts`. External contracts use the adapter's named constants (`packages/ee/src/accounting/providers/xero/serialize.ts`).
- Never derive a rate at a call site with a bare `amount / subtotal`.
- Never convert a value that is already base a second time, rebuild source units from a rounded base amount, or use a fixed base-currency dust threshold for completion.
- Never pass `minimumFractionDigits`/`maximumFractionDigits` or a module-local `*_PRECISION` constant; a step literal is the same violation.
- Never sum table cells in different currencies as they are.
- Never wrap a NUMERIC read from Postgres in `Number(...)`; remove such a wrapper when you touch its lines.

## Enforced by a check

- Bare `NUMERIC` in migrations: `no-numeric-precision`. It reads migration text only, so a column a widening migration skipped is not reported.
- No generated percent column that divides: `no-derived-percent-column`.
- No `Math.round/ceil/floor` or `.toFixed` on values: `no-raw-rounding`.
- No inline fraction digits: `no-inline-fraction-digits`.
- No currency string as a JSX child or table cell: `carbon/no-currency-string-in-jsx`.
- A tracked quantity is rounded at persist and compared with `isFullDraw`: `carbon/no-unrounded-tracked-quantity`.

### Runtime type decoding

`packages/database/src/client.ts` registers `setTypeParser` overrides once per process, so runtime values match the generated types. NUMERIC (1700) arrives as a `Number`. DATE (1082) arrives as the raw `YYYY-MM-DD` string, the same text PostgREST returns. The timestamp types (1114, 1184) are deliberately left as JS `Date`s although the types say `string`: an identity parser would make Kysely and PostgREST return differently shaped strings. Normalize a Kysely timestamp before sending it out, slicing it or comparing it to an ISO string. float8 columns still arrive as strings. Pinned by `packages/database/src/postgres-type-parsers.test.ts`.

## Copy from

- An editable tax pair: `TaxFields` in `apps/erp/app/components/Form/TaxFields.tsx`.
- An apportioned total: `distributeRoundingResidual` in `apps/erp/app/modules/invoicing/invoicing.service.ts`.
- A price input with the rate kind: `apps/erp/app/modules/items/ui/Item/SupplierPartForm.tsx`.
- An amount on screen: `apps/erp/app/components/Money.tsx`; a footer total: `totalCurrency` in `apps/erp/app/components/Table/Table.tsx`.

## See also

- `.claude/rules/date-handling.md` — dates, and the DATE parser above
- `.claude/rules/conventions-database.md` — column types
- `apps/erp/app/modules/inventory/docs/traceability-model.md` — tracked quantities
