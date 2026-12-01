---
paths:
  - "packages/database/supabase/migrations/*pricing-rules*.sql"
  - "apps/erp/app/modules/sales/sales.service.ts"
  - "apps/erp/app/modules/sales/ui/Quotes/QuoteLinePricing.tsx"
  - "apps/erp/app/modules/sales/ui/Pricing/*.tsx"
---

# Quote Discount & Pricing System

How a quote line's price per quantity break is reached: the cost rollup, the
pricing rules and overrides, the line discount, and the price trace stored with
each price.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# applyPriceRules, configuration prices, base prices, carry-over, reprice
cd apps/erp && pnpm exec vitest list app/modules/sales/sales.utils.test.ts
# The posted trace and the rule and override validators
cd apps/erp && pnpm exec vitest list app/modules/sales/sales.models.test.ts
# The quote trace carried to the order line
cd packages/database && pnpm exec vitest list src/price-trace
```

Those files test other sales rules too; the pricing ones are the `applyPriceRules`,
`configurationSurcharge`, `configuredQuoteBasePrice`, `decideRecalcPricing`,
`resolvePreservedQuoteLinePriceFields`, `reconcileQuantityBreaks`,
`withBasePriceSource`, `repricedUnitPrice` and `priceTrace` blocks.

Write a title as the rule ("adds surcharges to the starting price before the
discount"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- Discount rules do not stack: the highest `priority` wins, ties go to the best
  amount. Markup rules stack in priority order (`applyPriceRules`).
- An override is taken in this order: the customer's, the customer type's, all
  customers', then the item's sale price (`resolvePrice`).
- A price rewrite is one transaction; it throws when the quote or line is not
  the company's; an empty `prices` array changes nothing; an explicit array
  also sets `quoteLine.quantity` to its breaks (`upsertQuoteLinePrices`).
- Changing a line's precision re-rounds its prices in the same transaction
  (`updateQuoteLinePrecision`). The `quoteLine` CHECK allows 2, 3 or 4.
- Reprice refuses a quote that is not Draft (`repriceQuoteLineFromRules`,
  `QuoteLockedError`).
- Reading the price traces writes nothing (`getQuoteLinePriceTraces` calls
  `buildCostEffects` without a refresh).

## Where to start reading

- The rule engine: `applyPriceRules` (`apps/erp/app/modules/sales/sales.utils.ts`).
- The base price and overrides: `resolvePrice`
  (`apps/erp/app/modules/sales/sales.service.ts`).
- Writing a line's prices: `upsertQuoteLinePrices`, then
  `resolvePreservedQuoteLinePriceFields`.
- Repricing a line: `recalculateQuoteLinePrices`, `repriceQuoteLineFromRules`.
- Explaining a price: `getQuoteLinePriceTraces`, `QuoteLinePriceTraceModal`.

## Domain terms

- **Two layers** — the line discount (`quoteLinePrice.discountPercent`, typed
  per break) and the pricing rule engine, which sets the unit price before the
  discount. `quote` and `quoteLine` have no discount.
- **Scales** — `discountPercent` is a fraction (0.10 is 10%). `categoryMarkups`
  is whole percent (25 is 25%). The company defaults in `companySettings` are
  fractions, multiplied by 100 when used. A Percentage rule's `amount` is a
  fraction, at most 1.
- **Net price** — the generated `quoteLinePrice` columns (`netUnitPrice`,
  `convertedNetExtendedPrice` and the rest) apply the discount and the
  exchange rate. Never compute them in app code for storage.
- **Price source** — `system` (a calculation) or `manual` (typed). A manual
  price is never repriced. A new row with no source is `manual`.
- **Configuration rule** — a `pricingRule` for one configurable item whose
  `configurationPrices` add signed per-unit amounts before the discount. An
  override with `applyRulesOnTop` false still applies them.
- **Price trace** — the steps that reached a price, stored with it on
  `quoteLinePrice` and `salesOrderLine`. Rules are edited in place, so only
  the stored trace explains yesterday's price. A typed price stores none.
  `quoteLine.priceTrace` is unused: one trace cannot describe several breaks.
- **Configured Make to Order base** — a configured line whose part has a sale
  price starts from that price, not the rollup, so the quote and the order use
  one base (`configuredQuoteBasePrice`).

## Never

- Price a rollup as cost times markup alone. Pass it through `resolvePrice`
  as the base, with the line's configuration, or the rules and configuration
  prices are lost.
- Add a user-entered column to `quoteLinePrice` without adding it to
  `resolvePreservedQuoteLinePriceFields`: the rewrite deletes and re-inserts,
  and the column goes back to its default.
- Pass a trace to Kysely as a JS array. `JSON.stringify` it; an array is sent
  as a Postgres array literal.
- Call `getMethod` on a quote line without `recalculateQuoteLinePrices` after
  it. It seeds rows at cost-plus only.
- Write `upsertQuoteLinePrices` from a route that has not checked permissions.
  It runs on Kysely, outside RLS.

## How it connects

- **sales orders** — conversion copies the break's trace and appends the
  discount (`quoteToOrderPriceTrace`, `packages/database/src/price-trace.ts`).
  Nothing writes `salesOrderLine.pricingRuleId`. Invoice lines carry no trace.
- **production** — `getMethod` builds the line's method and cost rollup.
- **purchasing** — a Purchase to Order line starts from the supplier's price
  break.
- **MCP** — `repriceQuoteLineFromRules` is also a tool, so it checks Draft
  itself.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- `apps/erp/app/modules/sales/AGENTS.md`
- `.claude/rules/numeric-precision.md`
