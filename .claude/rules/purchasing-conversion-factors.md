---
paths:
  - "apps/erp/app/modules/purchasing/**"
  - "apps/erp/app/components/Form/ConversionFactor.tsx"
  - "apps/erp/app/modules/shared/shared.service.ts"
  - "apps/erp/app/modules/purchasing/purchasing.service.ts"
  - "packages/database/src/supplier-part-price.ts"
  - "packages/database/supabase/migrations/*conversion*.sql"
---

# Purchasing Conversion Factors

How an item bought in one unit and stocked in another is counted and costed, and how a supplier part's price
reaches a document.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests; why a
function does what it does is in its doc comment. If this file and the code disagree, the code is right: fix
this file.

## The rules are the test titles

```bash
# Purchase units from inventory needs, and the drawer's suggestions
cd apps/erp && pnpm exec vitest list app/modules/purchasing app/modules/production/ui/Planning
# A supplier part price onto an order
cd apps/erp && pnpm exec vitest list app/modules/shared/supplier-price
# Price conversion, price maps, receipt unit cost
cd packages/database && pnpm exec vitest list src/supplier-part-price src/tax-components
# Writers that learn a price, and a received line's factor
cd e2e && pnpm exec vitest list database/purchasing
```

The freight and tax spread of a purchase invoice over inventory units is in
`apps/erp/app/modules/invoicing/invoicing.purchase-posting-amounts.test.ts`.

Write a title as the rule ("rounds up to whole purchase units"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- A receipt made from a purchase order line counts in inventory units: the purchase quantity times the factor,
  in the line's inventory unit (`createDocument`, the receipt create path).
- A purchase order or supplier quote line form takes the factor from the supplier part, then the item's
  replenishment row, then 1 (`PurchaseOrderLineForm`, `SupplierQuoteLineForm`).

## Where to start reading

- Inventory units to purchase units: `toPurchaseQuantity`, `purchaseUnitsFor`, `quantityAfterApply`.
- A received unit's cost: `receiptUnitCost`.
- A supplier part price onto a document: `resolveSupplierPrice`, then `convertUnitPrice`.
- Supplier prices for quote costing: `buildSupplierPriceMap`.
- A writer that records a learned price on a part: `getSupplierPartPriceConverter`.
- The input: `ConversionFactor` (`apps/erp/app/components/Form/ConversionFactor.tsx`).

## Domain terms

- **Conversion factor** — inventory units in one purchase unit. Inventory quantity = purchase quantity × factor;
  inventory unit cost = purchase unit price ÷ factor. It is 1 when the two units match.
- **Where it lives** — `conversionFactor` on `purchaseOrderLine`, `purchaseInvoiceLine`, `receiptLine`,
  `supplierQuoteLine` and `supplierPart`. The supplier part is the default for new lines. Quote and sales order
  lines have one unit and no factor.
- **Purchase quantity from a need** — round the division first, then round up, so float noise
  (0.07 ÷ 0.01) does not add a whole purchase unit.
- **Supplier part price** — `supplierUnitPrice` on `supplierPart` and `supplierPartPrice` is per purchase unit,
  in `supplierPart.currencyCode` (NULL is the base currency). Break quantities are purchase quantities. No
  converted copy is stored: every reader converts at the current rate.
- **Learned price** — a part a writer creates takes the document's currency; an existing part keeps its own
  currency and the price is converted into it.

## Never

- Divide by the factor in SQL generated columns. They divide only by `exchangeRate`; the factor is applied in
  app and posting code.
- Cost a supplier part whose currency has no rate at par. Leave it out.
- Store a supplier price per inventory unit or in base when the part has its own currency.
- Ceil a raw `inventoryQuantity / conversionFactor`. Use `toPurchaseQuantity` or `purchaseUnitsFor`.

## How it connects

- **inventory** — a receipt line carries the factor and posts inventory units and inventory unit cost.
- **invoicing** — a purchase invoice spreads freight, tax and exchange over inventory units.
- **production and planning** — MRP plans in inventory units; the drawer and apply convert to purchase units.
- **items** — supplier parts and their price breaks; see the items guide.
- **sales** — quote costing reads `getSupplierPriceBreaksForItems`, base per inventory unit.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Purchasing module: `apps/erp/app/modules/purchasing/AGENTS.md`
- Number scales: `.claude/rules/numeric-precision.md`
