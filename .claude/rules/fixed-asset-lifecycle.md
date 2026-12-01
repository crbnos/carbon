---
paths:
  - "apps/erp/app/modules/accounting/**"
  - "apps/erp/app/routes/x+/fixed-asset+/**"
  - "apps/erp/app/routes/x+/depreciation-run+/**"
  - "apps/erp/app/routes/x+/accounting+/fleet.tsx"
  - "packages/database/supabase/migrations/*fixed-asset*"
  - "packages/database/supabase/migrations/*fleet-bridge*"
  - "packages/database/supabase/migrations/*asset-transfer*"
  - "packages/database/supabase/migrations/*job-to-asset*"
  - "apps/erp/app/modules/accounting/accounting.service.ts"
  - "apps/erp/app/modules/shared/shared.service.ts"
  - "apps/erp/app/modules/sales/sales.service.ts"
  - "apps/erp/app/modules/purchasing/purchasing.service.ts"
  - "packages/database/supabase/migrations/*rental-agreements*"
  - "packages/database/supabase/migrations/*lease-enum*"
  - "packages/database/supabase/migrations/*lessor-schedule*"
  - "apps/erp/app/modules/projects/project-cip.ts"
---

# Fixed asset lifecycle

How a fixed asset is acquired, built, depreciated, moved to and from inventory, rented, leased and disposed.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests; why a
function does what it does is in its doc comment. If this file and the code disagree, the code is right: fix
this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Depreciation math, capitalization cost, transfer lines, project CIP rows, sales-type lease lines
cd apps/erp && pnpm exec vitest list app/modules/accounting/accounting.utils.test.ts \
  app/modules/accounting/accounting.post-asset-transfer.test.ts app/modules/shared/shared.asset-transfer.test.ts \
  app/modules/projects/project-cip.test.ts app/modules/sales/sales.rental-lessor.test.ts
# Capitalization and cost adjustment, CIP across the cutover, the lessee purchase option
cd e2e && pnpm exec vitest list database/accounting/asset-capitalization.test.ts \
  database/accounting/activate-accounting/fixed-asset-cip.test.ts database/accounting/post-lease
# Depreciation and disposal journals
cd packages/database && pnpm exec vitest list src/run-journals.test.ts
```

- Make to Asset is proven in SQL: `e2e/database/sql/job-completion-to-asset.test.sql` (run with `psql -f`).
- Rental delivery and return of fleet units: `e2e/database/inventory/post-shipment/rental-agreement.test.ts`
  and `e2e/database/inventory/post-receipt/rental-agreement.test.ts`.
- The sales-type purchase option settlement: `apps/erp/app/modules/invoicing/invoicing.rental-posting.test.ts`.

Write a title as the rule ("an Average item's unit cannot be recosted"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- Registration posts its journal before it flips the asset, so no asset is capitalized without a GL entry
  (`registerFixedAsset`, `postAssetRegistration`).
- Return to Inventory is refused while the unit is on a Pending or On Rent rental line (`postAssetTransfer`).
- An asset On Rent, already out of service or Disposed cannot be taken out of service (`outOfServiceRefusal`).
- The sales invoice of a shipped asset clears the disposal clearing account and books the gain or loss
  (`postSalesInvoice`).
- Activating a sales-type lease line disposes its fleet asset at activation (`commenceSalesTypeLines`).
- A void of a receipt or purchase invoice that fed a CIP asset is refused once the asset left Under
  Construction (`reverseProjectCipRows` and the posting voids).

## Where to start reading

- Every inventory ↔ asset move: `postAssetTransfer` (`accounting.service.ts`).
- What a depreciation run holds: `buildDepreciationRunLines`; posting and reversal: the `postDepreciationRun`
  and `reverseDepreciationRun` operations (`accounting.server.ts`).
- Manual registration and scrap: `registerFixedAsset`, `disposeFixedAsset`.
- Capital projects: `writeProjectCipRows` (`project-cip.ts`), `ensureCapitalAssets`.
- Leases: `buildCommencementLines`, `netInvestmentAt` (sales); `purchaseLines` (purchasing).

## Domain terms

- **Journal source types** — `Asset Depreciation` for runs, `Asset Disposal` for the manual scrap,
  `Asset Transfer` for every inventory ↔ asset move and job → asset completion, `Lease` for lease events,
  `Manual` for registration. The two-step sale uses the shipment and invoice types.
- **post-asset-transfer** — the one writer of `fixedAssetTransfer`: capitalize, return, attachJob,
  capitalizeCip, adjustCost. Each call creates the transfer and posts it in one transaction, so its `status`
  is always Posted.
- **Fleet status** — derived by the `fleetAssets` view, first match wins: Returned to Stock, Sold, Under
  Construction, On Rent, In Maintenance, Reserved, Available. Any Disposed asset not returned to stock reads
  Sold. Reserved means a live Pending line, and every line of a Draft agreement is Pending.
- **Disposal clearing** — `writeOffAccountId` parks the net book value between shipment and invoice and nets to
  zero; the gain and loss accounts carry the gain or loss. `writeDownAccountId` is unused.
- **Construction in progress (CIP)** — a class with `isConstructionInProgress`. Its assets sit Under
  Construction and are not depreciated. Capitalization sums the `fixedAssetCipCost` rows, not
  `acquisitionCost`. The screens hide CIP while `CONSTRUCTION_IN_PROGRESS_ENABLED` is false; the server paths
  run regardless.
- **Capital projects** — a project with `costTreatment` Capitalize builds CIP assets. A cost posted after its
  asset went into service is a row with `postCapitalization`, and that asset then depreciates Straight Line
  over its remaining life. Other assets keep their schedule.
- **Make to Asset** — a job with `fixedAssetClassId` or `fixedAssetId` completes inside
  `complete_job_to_inventory`, so every completion path gets it. The units never enter stock.
- **purchase option** — two different things. On a lessee lease, `post-lease` purchase books the leased asset
  as a new Active fixed asset (`purchaseLines`). On a sales-type lease, the option invoice line settles the
  net investment and creates no asset (`purchaseOptionSettlement`).
- **Sales-type lease** — disposes the fleet asset at activation. A residual return to the fleet creates a new
  asset; it never revives the disposed one.
- **Out of service** — changes the fleet status only; the asset keeps depreciating.

## Never

- Move a unit between inventory and the books, or raise an asset's cost, outside `postAssetTransfer`.
- Reverse an `Asset Depreciation` journal on its own. Reverse the run.
- Put cost on a CIP asset without a `fixedAssetCipCost` row: capitalization drops it.
- Build a Draft review on `fixedAssetTransfer.status` without adding the poster.
- Schedule depreciation. A user creates and posts each run; the close task flags a missing one.

## How it connects

- **purchasing** — Fixed Asset PO lines acquire through `postReceipt` and `postPurchaseInvoice`; a lessee
  lease's purchase option creates an asset.
- **sales** — rental agreements rent fleet units; a sales-type lease disposes them. See
  `apps/erp/app/modules/sales/AGENTS.md` (Rentals).
- **inventory** — capitalize from stock and return to stock; `postShipment` disposes a sold asset.
- **production** — Make to Asset (`makeToAssetItemError` on the job).
- **projects** — Capitalize projects write CIP rows and place assets in service (`placeProjectAssetsInService`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Fleet, rentals, sales-type leases: `.ai/specs/implemented/2026-09-22-revenue-recognition-rentals-and-contracts.md`
- Lessee leases: `.ai/specs/2026-10-11-lessee-leases.md`
- Module guides: `apps/erp/app/modules/accounting/AGENTS.md`, `apps/erp/app/modules/purchasing/AGENTS.md`
- Capital projects: `.claude/rules/projects-system.md`
- A returned unit's cost layer: `.claude/rules/inventory-system.md`
