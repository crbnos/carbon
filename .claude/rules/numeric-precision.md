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

## Do

- Store internal values at `SCALE` (5): per-unit prices, rates (0–1 fractions), quantities, GL lines, exchange rates. Store settlement values at `currency.decimalPlaces`: document principal, cash and memo totals, document totals and tax. Columns are bare `NUMERIC`, so the code enforces the scale.
- Take a currency's decimals from `currency.decimalPlaces` (the group-scoped currency configuration), never from a literal or a `= 2` default. It overrides Intl/CLDR.
- Round only at persist, display and compare. Keep intermediates at full precision; let Postgres compute derived values; accumulate a sum, then round once.
- Apportion a total across parts with `distributeRoundingResidual`. Putting the whole residual on one part breaks that part's own percent/amount pair, and providers refuse the invoice.
- Check a ledger with `assertBalanced` and a `label` that names the journal and its currency. Keep each posting path's tolerance; change one only with its own numerical proof.
- Convert at the document boundary with `@carbon/database/accounting-currency`: `toBaseAmount` (divide, internal precision) and `toDocumentAmount` (multiply, settlement precision). Document `exchangeRate` is foreign units per base unit; invert it where a provider expects the other direction.
- Know each amount's currency before converting. Sales line amounts and unprefixed generated purchase amounts are base. Purchase `supplier*` amounts, payment cash and fees, and memo amounts are document currency. `invoiceSettlement.appliedAmount`, discounts, write-offs and stored FX are base; `sourceAmount` is exact source-document principal.
- Track payment completion in document units. A positive document remainder stays payable even when its base amount rounds to zero.
- Write `taxPercent` and its amount together, always. Copy the percent when the source has one; derive it once (`deriveRate` over `taxableBase(unitPrice, quantity, shippingCost)`) when only an amount exists.
- Build a tax denominator with `taxableBase` (`packages/utils/src/tax.ts`). It reads an emptied input (NaN) as 0 before the sum; after the sum nothing can recover it.
- Couple the pair in the UI with `TaxFields` and `useTaxPair`: a percent edit derives the amount through `applyRate`, an amount edit derives the rate, a base change re-derives the amount.
- Treat a per-unit price or cost as a rate: it pads to the currency's decimals and carries up to `SCALE`. Money (what someone pays) has the currency's decimals as both floor and ceiling.
- Give every editable number `INPUT_FORMAT.*` and, if it has a step, `INPUT_STEP.*`. React Aria commits `parse(format(x))` and snaps to the step, so both decide the stored value.
- Use a formatted string only where JSX cannot go: aria-labels, toasts, translated sentences, chart axes, `<option>`, CSV export, search and sort.
- Give a table footer total in a currency `meta.totalCurrency`; with rows in several currencies, give `meta.totalValue` the per-row base amount.
- Read an inspection reading with `MEASUREMENT_FORMAT` / `INPUT_FORMAT.measurement` and write it with `formatReading`. It is never rounded.
- On a public page that wants the trailing-zero preference, pass the company's settings down through `CompanySettingsProvider`. `useCompanySettings` finds nothing outside the authenticated root.
- Fix a new check finding. Baseline only sites outside the class: whole counts, calendar buckets, relative time, file sizes, pixel geometry, pagination.

## Never

- Never pass a numeric literal as a `scale` outside `precision.ts`. External contracts use the adapter's named constants (`packages/ee/src/accounting/providers/xero/serialize.ts`).
- Never derive a rate at a call site with a bare `amount / subtotal`.
- Never convert a value that is already base a second time, rebuild source units from a rounded base amount, or use a fixed base-currency dust threshold for completion.
- Never sum table cells in different currencies as they are.
- Never wrap a NUMERIC read from Postgres in `Number(...)`; remove such a wrapper when you touch its lines.

## Copy from

- An editable tax pair: `TaxFields` in `apps/erp/app/components/Form/TaxFields.tsx`.
- An apportioned total: `distributeRoundingResidual` in `apps/erp/app/modules/invoicing/invoicing.service.ts`.
- A price input with the rate kind: `apps/erp/app/modules/items/ui/Item/SupplierPartForm.tsx`.
- An amount on screen: `apps/erp/app/components/Money.tsx`; a footer total: `totalCurrency` in `apps/erp/app/components/Table/Table.tsx`.
