// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * The Carbon glossary — one source of truth for term definitions, used by both
 * the docs site's inline <Term> popovers and the ERP/MES field-help affordance.
 *
 * Keys are slugs (lowercase, hyphenated). Author usage in docs MDX:
 *   <Term>purchase to order</Term>          — slugifies the text to find the entry
 *   <Term id="purchase-to-order">bought</Term> — explicit key when display text differs
 *
 * `term` and `definition` are Lingui `msg` descriptors so the extractor picks
 * them up and ERP/MES translate them at render via `i18n._()`. Consumers
 * without a Lingui runtime (docs Next.js) read the source English off
 * `descriptor.message` — see `getTermText` / `getDefinitionText` in `helpers.ts`.
 *
 * Definitions are deliberately short: one crisp, grounded sentence to identify the
 * term — the full story lives behind the "Learn more" link. `href` (optional) points
 * that link at the exact section that explains the term, not just the page top; omit
 * it for terms with no home yet (popover still shows the definition). Anchors are
 * grounded against real headings in docs/content — fix them if a heading is renamed.
 * Enum values verified:
 *   methodType            → "Make to Order" | "Purchase to Order" | "Pull from Inventory"
 *                           (packages/database/.../20260321143847_method-type-migration.sql)
 *   itemReplenishmentSystem → "Buy" | "Make" | "Buy and Make"
 *                           (packages/database/.../20230330024716_parts.sql)
 */
import { msg } from "@lingui/core/macro";
import type { GlossaryEntry } from "./types";

export const terms = {
  oem: {
    term: msg`OEM (original equipment manufacturer)`,
    definition: msg`A company that designs and builds its own finished products end to end (here, the shop building humanoid robots) rather than making parts to another company's specification.`
  },
  "company-group": {
    term: msg`Company group`,
    definition: msg`A set of companies under one owner that share group-scoped configuration — the chart of accounts, currencies, and dimensions — so the same accounting setup spans every company in the group.`
  },
  "method-type": {
    term: msg`Method type`,
    definition: msg`How an item is sourced when added to a method or BOM line.`,
    href: "/docs/reference/methods#method-type"
  },
  "make-to-order": {
    term: msg`Make to Order`,
    definition: msg`The part is manufactured as its own job when the parent that needs it is built.`,
    href: "/docs/reference/methods#method-type"
  },
  "purchase-to-order": {
    term: msg`Purchase to Order`,
    definition: msg`The material is purchased from a supplier for that specific order, rather than made or pulled from stock.`,
    href: "/docs/reference/methods#method-type"
  },
  "pull-from-inventory": {
    term: msg`Pull from Inventory`,
    definition: msg`The part is taken from existing stock when its parent is built — no new job or purchase order.`,
    href: "/docs/reference/methods#method-type"
  },
  "replenishment-system": {
    term: msg`Replenishment system`,
    definition: msg`How an item is replenished overall (Buy, Make, or Buy and Make), set per item, unlike the per-line method type.`,
    href: "/docs/reference/methods#method-type-vs-replenishment-system"
  },
  method: {
    term: msg`Method`,
    definition: msg`Carbon's name for a bill of material and bill of process (routing): the components plus the operations that make a part.`,
    href: "/docs/reference/methods"
  },
  bom: {
    term: msg`Bill of materials`,
    definition: msg`Called a method in Carbon — the components plus operations that produce a part.`,
    href: "/docs/reference/methods"
  },
  "operation-type": {
    term: msg`Operation Type`,
    definition: msg`Classifies a routing operation: Process, Assembly, and Inspection operations run on your own shop floor in the MES — Assembly gets the guided assembly view and Inspection a quality check — while an Outside Processing operation is subcontracted to a supplier and creates a purchase order; the process carries the same type and defaults it on new operations.`
  },
  "change-order": {
    term: msg`Change notice`,
    definition: msg`An engineering change: the affected items whose methods are revised on a draft and released together, superseding the versions they replace.`
  },
  wip: {
    term: msg`Work in process (WIP)`,
    definition: msg`Not a table but a general-ledger balance: cost accumulates as job materials are issued and clears when the job is received to stock.`,
    href: "/guides/job-costing#wip-isnt-a-table"
  },
  "outside-operation": {
    term: msg`Outside operation`,
    definition: msg`An operation done by an outside supplier rather than an in-house work center, covered by a subcontracting purchase order.`
  },
  subassembly: {
    term: msg`Subassembly`,
    definition: msg`A Make to Order component that gets its own job and routing inside the parent's build.`,
    href: "/docs/reference/methods#kit-or-subassembly"
  },
  "assembly-step-motion": {
    term: msg`Motion`,
    definition: msg`The path this step's components travel into place during playback; worked out from the model, or drawn by hand with Edit Path, where a part can also be turned at any waypoint.`,
    href: "/docs/reference/assembly-instructions#playback-settings"
  },
  "assembly-sub-assembly-path": {
    term: msg`Sub-assembly path`,
    definition: msg`The path a finished sub-assembly travels as one piece when it joins the build. It arrives before the step's own parts; until you draw one with Edit Path, it slides in from beside the build.`,
    href: "/docs/reference/assembly-instructions#playback-settings"
  },
  "assembly-step-camera": {
    term: msg`Camera`,
    definition: msg`The view a step plays from; without a saved view the step frames its own components.`,
    href: "/docs/reference/assembly-instructions#playback-settings"
  },
  "assembly-build-orientation": {
    term: msg`Orientation`,
    definition: msg`How the whole build is turned on a step, such as flipped to fit parts on its underside. Later steps of the same build keep it until a step turns the build again.`,
    href: "/docs/reference/assembly-instructions#playback-settings"
  },
  "assembly-sub-assembly": {
    term: msg`Sub-assembly`,
    definition: msg`Steps built on their own, then fitted as one piece: in the step that uses it, or, when nothing uses it, right after its own steps.`,
    href: "/docs/reference/assembly-instructions#sub-assemblies"
  },
  "assembly-step-hidden-components": {
    term: msg`Hidden on this step`,
    definition: msg`Components hidden only while this step plays, such as a fixture in the way; use the eye in the Components tab to hide one.`,
    href: "/docs/reference/assembly-instructions#components-and-hidden-parts"
  },
  kit: {
    term: msg`Kit`,
    definition: msg`A Make to Order component whose parts are issued together into the parent job — no separate build.`,
    href: "/docs/reference/methods#kit-or-subassembly"
  },
  "lead-time": {
    term: msg`Lead time`,
    definition: msg`Days from ordering a part to having it available; planning offsets demand backward by this much.`,
    href: "/docs/reference/reordering#fields"
  },
  "reorder-point": {
    term: msg`Reorder point`,
    definition: msg`The on-hand level that triggers a new replenishment order under the quantity-based policies.`,
    href: "/docs/reference/reordering#policies"
  },
  "reordering-policy": {
    term: msg`Reordering policy`,
    definition: msg`How an item is replenished: Manual Reorder, Demand-Based Reorder, Fixed Reorder Quantity, or Maximum Quantity.`,
    href: "/docs/reference/reordering#policies"
  },

  // ── Production & the floor ──────────────────────────────────────────────
  job: {
    term: msg`Job`,
    definition: msg`Carbon's production order — one job builds a quantity of one item from its own copied method and routing.`,
    href: "/docs/reference/jobs"
  },
  routing: {
    term: msg`Routing`,
    definition: msg`The ordered sequence of operations a job runs through, copied from the method's bill of process.`,
    href: "/docs/reference/routings"
  },
  operation: {
    term: msg`Operation`,
    definition: msg`One step in a job's routing, naming a process and a work center and carrying its own setup, labor, and machine times and rates.`,
    href: "/docs/reference/routings"
  },
  "job-operation": {
    term: msg`Job operation`,
    definition: msg`A routing step on a released job, the job's own copy of an operation, carrying a status the floor drives from Todo through Done.`,
    href: "/docs/reference/jobs#operations"
  },
  "production-event": {
    term: msg`Production event`,
    definition: msg`A timed record of Setup, Labor, or Machine work logged against a job operation, whose duration rolls up into the operation's actual cost.`,
    href: "/docs/reference/jobs#operations"
  },
  procedure: {
    term: msg`Procedure`,
    definition: msg`A reusable, versioned set of work instructions attached to a process, giving an operation its ordered steps to record and check plus the parameters it runs at.`,
    href: "/docs/reference/jobs#procedures"
  },
  "standard-factor": {
    term: msg`Standard factor`,
    definition: msg`The unit a routing time is expressed in, such as Hours/Piece or Total Hours, telling Carbon whether the time scales with quantity or is fixed per run.`,
    href: "/docs/reference/routings"
  },
  "work-center": {
    term: msg`Work center`,
    definition: msg`Where an operation runs; carries labor and quoting rates, with overhead the difference between them.`,
    href: "/docs/reference/work-centers"
  },
  "operation-batch": {
    term: msg`Operation batch`,
    definition: msg`Unstarted job operations on one batchable process grouped to run together at a work center, sharing one setup and one timer whose time splits back per job in proportion to quantity.`,
    href: "/docs/reference/batching"
  },
  backflush: {
    term: msg`Backflush`,
    definition: msg`Automatic, prorated consumption of a job's untracked materials when output is reported — tracked materials are issued manually.`,
    href: "/guides/job-costing#issued-or-backflushed"
  },
  "material-issue": {
    term: msg`Issue (material)`,
    definition: msg`Consuming material from inventory into a job, which writes a Consumption entry to the item ledger.`,
    href: "/docs/reference/jobs"
  },
  "get-method": {
    term: msg`Get Method`,
    definition: msg`The action that copies a saved method (its materials, operations, and work instructions) onto a job or quote line.`,
    href: "/docs/reference/methods#get-method"
  },
  scrap: {
    term: msg`Scrap`,
    definition: msg`Units reported as unrecoverable at an operation, with a reason — the alternative to rework.`
  },
  rework: {
    term: msg`Rework`,
    definition: msg`Sending defective units back to an earlier operation to be corrected instead of scrapping them.`
  },

  // ── Sales & purchasing ──────────────────────────────────────────────────
  "sales-order": {
    term: msg`Sales order`,
    definition: msg`A firm customer commitment to deliver; fulfillment status splits across ship and invoice before reaching Completed.`,
    href: "/docs/reference/sales-orders"
  },
  "purchase-order": {
    term: msg`Purchase order`,
    definition: msg`A firm order to a supplier; status moves through receive and invoice before Completed as goods and bills arrive.`,
    href: "/docs/reference/purchase-orders"
  },
  quote: {
    term: msg`Quote`,
    definition: msg`A priced sales quotation; Draft → Sent → Ordered, or ends Lost, Expired, or Cancelled.`,
    href: "/docs/reference/quotes"
  },
  "drop-shipment": {
    term: msg`Drop shipment`,
    definition: msg`A sales order shipped straight to a different customer and location than the ordering customer's header address; the shipment's destination overrides the header's.`
  },
  rfq: {
    term: msg`RFQ (request for quote)`,
    definition: msg`A sales RFQ (a customer asks you to quote) or a purchasing RFQ (you ask suppliers); both feed the opportunity thread.`,
    href: "/guides/quote-to-cash#one-opportunity-many-documents"
  },
  opportunity: {
    term: msg`Opportunity`,
    definition: msg`The thread linking a sales RFQ, its quote, and the resulting sales order — a join, not a document with its own status.`,
    href: "/guides/quote-to-cash#one-opportunity-many-documents"
  },
  "quote-to-cash": {
    term: msg`Quote to cash`,
    definition: msg`The end-to-end commercial flow from quoting a customer to collecting payment: RFQ to quote to sales order, then shipment, invoice, and settled payment.`,
    href: "/guides/quote-to-cash"
  },
  "drop-ship": {
    term: msg`Drop-ship`,
    definition: msg`A shipment line sent straight from supplier to customer, bypassing your warehouse — set per line, not on the header.`,
    href: "/docs/reference/sales-orders#line-fields"
  },
  "three-way-match": {
    term: msg`Three-way match`,
    definition: msg`Reconciling a purchase order against what was received and invoiced — implicit in Carbon, via the line quantities and GR/IR balance.`,
    href: "/guides/receive-and-bill#match-and-post"
  },
  "gr-ir": {
    term: msg`GR/IR (goods received, not invoiced)`,
    definition: msg`A clearing account holding the value of goods received but not yet billed; the supplier invoice clears it.`,
    href: "/docs/reference/accounting"
  },

  // ── Inventory, tracking & costing ───────────────────────────────────────
  "tracked-entity": {
    term: msg`Tracked entity`,
    definition: msg`One serial unit or one batch that Carbon follows individually, carrying its own status and attributes such as an expiry date.`,
    href: "/docs/reference/traceability#tracked-entities"
  },
  serial: {
    term: msg`Serial tracking`,
    definition: msg`Each physical unit gets its own tracked entity and unique number — one entity, one unit.`,
    href: "/docs/reference/traceability#tracked-entities"
  },
  batch: {
    term: msg`Batch tracking`,
    definition: msg`A quantity of identical units shares one tracked entity and batch number — one entity, many units.`,
    href: "/docs/reference/traceability#tracked-entities"
  },
  traceability: {
    term: msg`Traceability`,
    definition: msg`The recorded genealogy of tracked entities — which inputs were consumed to produce which outputs, receipt through shipment.`,
    href: "/docs/reference/traceability"
  },
  genealogy: {
    term: msg`Genealogy`,
    definition: msg`The parent-child chain of tracked entities — what a unit was built from and what it became.`,
    href: "/docs/reference/traceability#genealogy"
  },
  "costing-method": {
    term: msg`Costing method`,
    definition: msg`How an item's unit cost is valued: Standard, Average, FIFO, or LIFO. Set per item.`,
    href: "/docs/reference/items#fields"
  },
  cogs: {
    term: msg`Cost of goods sold (COGS)`,
    definition: msg`The inventory cost recognized when a shipment posts, valued by the item's costing method.`,
    href: "/docs/reference/accounting",
    aliases: ["cost-of-goods-sold"]
  },
  "conversion-factor": {
    term: msg`Conversion factor`,
    definition: msg`Converts a supplier's purchase unit to your inventory unit on a PO, receipt, or bill line — buy in cartons of 12, stock in eaches.`,
    href: "/guides/receive-and-bill#buy-by-the-box-stock-by-the-each"
  },
  posting: {
    term: msg`Posting`,
    definition: msg`Committing a receipt, shipment, or invoice: quantities move, journal entries hit the ledger, and status becomes Posted.`,
    href: "/docs/reference/accounting"
  },
  receipt: {
    term: msg`Receipt`,
    definition: msg`The inbound posting document that takes goods into stock (from a PO, transfer, or job output) and creates any tracked entities.`,
    href: "/docs/reference/receipts"
  },
  shipment: {
    term: msg`Shipment`,
    definition: msg`The outbound posting document that takes goods out of stock to a customer, posting COGS as it goes.`,
    href: "/docs/reference/shipments"
  },

  // ── Planning, quality & accounting ──────────────────────────────────────
  "demand-forecast": {
    term: msg`Demand forecast`,
    definition: msg`Expected future demand for an item, bucketed by period, populated by the planning run alongside actual demand.`,
    href: "/docs/reference/planning#what-feeds-it"
  },
  mrp: {
    term: msg`MRP (planning)`,
    definition: msg`Carbon's planning run nets supply against demand and explodes methods, surfacing shortfalls — but it creates no orders itself.`,
    href: "/docs/reference/planning"
  },
  nonconformance: {
    term: msg`Non-conformance (issue)`,
    definition: msg`A quality issue — a logged deviation or defect with a configurable workflow of investigation and action tasks.`,
    href: "/docs/reference/quality#issues"
  },
  "8d": {
    term: msg`8D`,
    definition: msg`The eight-disciplines quality method, modeled with the nonconformance workflow's tasks rather than hard-coded.`,
    href: "/docs/reference/quality#workflows-and-actions"
  },
  "corrective-action": {
    term: msg`Corrective action`,
    definition: msg`A nonconformance task that fixes a confirmed root cause — as opposed to a preventive or immediate containment action.`,
    href: "/docs/reference/quality#workflows-and-actions"
  },
  "preventive-action": {
    term: msg`Preventive action`,
    definition: msg`A nonconformance task that stops the problem recurring elsewhere — distinct from the corrective fix and containment.`,
    href: "/docs/reference/quality#workflows-and-actions"
  },
  "containment-action": {
    term: msg`Containment action`,
    definition: msg`The immediate nonconformance task that quarantines affected stock or work before the root cause is known.`,
    href: "/docs/reference/quality#workflows-and-actions"
  },
  journal: {
    term: msg`Journal`,
    definition: msg`A posted accounting entry: a header plus balanced debit and credit lines against GL accounts.`,
    href: "/docs/reference/accounting#the-journal"
  },
  "general-ledger": {
    term: msg`General ledger`,
    definition: msg`The book of all posted journal lines, summed by account. Provisional journals from before the company sets up accounting are not in it.`,
    href: "/docs/reference/accounting"
  },
  "accounting-period": {
    term: msg`Accounting period`,
    definition: msg`A dated window postings fall into; its close status moves Open → Locked → Closed, and a closed period is frozen against new postings.`,
    href: "/docs/reference/period-close"
  },
  "accounting-cutover": {
    term: msg`Accounting cutover`,
    definition: msg`The first day a company keeps its books in Carbon, set once when accounting is set up and never changed; from then on every posting writes a Posted journal.`,
    href: "/docs/reference/accounting#setting-up-accounting",
    aliases: ["cutover-date"]
  },
  "provisional-journal": {
    term: msg`Provisional journal`,
    definition: msg`An automatic journal written before the company sets up accounting: it records the document's accounting but has no accounting period and counts in no balance or report.`,
    href: "/docs/reference/accounting#the-journal",
    aliases: ["provisional"]
  },
  "superseded-journal": {
    term: msg`Before cutover (journal)`,
    definition: msg`A Provisional journal dated before the cutover date; setting up accounting replaces it with the opening journal, and it can never change again.`,
    href: "/docs/reference/accounting#the-journal",
    aliases: ["before-cutover"]
  },

  // ── Cost centers ────────────────────────────────────────────────────────
  "cost-center": {
    term: msg`Cost center`,
    definition: msg`An accounting bucket that groups expenses by department or function so the GL can report spend by group, not just by account.`,
    href: "/docs/reference/accounting"
  },
  "parent-cost-center": {
    term: msg`Parent cost center`,
    definition: msg`Another cost center this one rolls up into, letting you nest a sub-department under its parent for hierarchical cost reporting.`,
    href: "/docs/reference/accounting"
  },
  "cost-center-owner": {
    term: msg`Owner (cost center)`,
    definition: msg`The employee accountable for this cost center — when purchase order approvals are on, they're the approver for spend posted against it.`,
    href: "/docs/reference/accounting"
  },

  // ── Documents & variances ───────────────────────────────────────────────
  "supplier-quote": {
    term: msg`Supplier quote`,
    definition: msg`A supplier's priced response to a purchasing RFQ — one per supplier; Draft → Active when they submit, or Declined.`,
    href: "/guides/rfq-to-po#suppliers-quote-back"
  },
  invoice: {
    term: msg`Invoice`,
    definition: msg`A sales invoice (you bill a customer) or purchase invoice (a supplier bills you), settled by applying payments and credit or debit memos.`,
    href: "/docs/reference/invoices"
  },
  payment: {
    term: msg`Payment`,
    definition: msg`A posted cash transaction — a Receipt from a customer or a Disbursement to a supplier — applied to invoices through settlements, moving Draft → Posted → Voided.`,
    href: "/docs/reference/payments"
  },
  "credit-memo": {
    term: msg`Credit / debit memo`,
    definition: msg`A non-cash document that settles an invoice against a reason account: a credit lowers what's owed, a debit raises it.`,
    href: "/docs/reference/payments"
  },
  "invoice-settlement": {
    term: msg`Invoice settlement`,
    definition: msg`The record that applies a payment or memo to an invoice, carrying the applied, discount, and write-off amounts.`,
    href: "/docs/reference/invoices#settling-an-invoice"
  },
  "tax-code": {
    term: msg`Tax code`,
    definition: msg`A named tax treatment, such as "TX – Houston", made of one or more tax components; a document line takes the combined rate of the components in force on its date.`,
    href: "/docs/reference/accounting#tax-codes"
  },
  "tax-component": {
    term: msg`Tax component`,
    definition: msg`One rate inside a tax code, such as a state rate or a city rate, with its own tax authority, recoverable percent and effective dates.`,
    href: "/docs/reference/accounting#tax-codes"
  },
  "recoverable-percent": {
    term: msg`Recoverable percent`,
    definition: msg`The share of a tax component's purchase tax the company can reclaim: it posts to Tax Paid, and the rest stays in the cost of what was bought.`,
    href: "/docs/reference/accounting#recoverable-purchase-tax"
  },
  "tax-calculation-type": {
    term: msg`Calculation type`,
    definition: msg`How a tax code charges tax: Normal adds it to the line; Reverse Charge charges none, and on a purchase Carbon self-assesses the tax and credits the Reverse Charge Sales Tax account.`,
    href: "/docs/reference/accounting#recoverable-purchase-tax"
  },
  "tax-reporting-category": {
    term: msg`Reporting category`,
    definition: msg`How a tax code's lines are classed on a tax return: Standard, Reduced, Zero-Rated, Exempt, Reverse Charge, Export or Out of Scope.`,
    href: "/docs/reference/accounting#tax-codes"
  },
  "tax-code-region": {
    term: msg`Country and state (tax code)`,
    definition: msg`Where a tax code applies: a customer's or supplier's Tax tab suggests the codes of its country and state, and a code with no state fits the whole country.`,
    href: "/docs/reference/accounting#tax-codes"
  },
  "tax-invoice-message": {
    term: msg`Invoice message`,
    definition: msg`Text that prints on a sales invoice that uses the tax code, such as the reason a sale is exempt.`,
    href: "/docs/reference/accounting#tax-codes"
  },
  "taxes-shipping": {
    term: msg`Taxes shipping`,
    definition: msg`When on, a line's share of the document's header shipping joins its taxable amount, so the tax code taxes it at the same rate as the goods. A line's own shipping charge is always taxed.`,
    href: "/docs/reference/accounting#tax-codes"
  },
  "tax-authority": {
    term: msg`Tax authority`,
    definition: msg`The government body a tax component's tax is owed to, such as a state comptroller; the Tax Liability report totals the tax due to each one.`,
    href: "/docs/reference/accounting#tax-codes"
  },
  "compound-tax": {
    term: msg`Compound tax`,
    definition: msg`A tax component charged on the line amount plus the tax of the components before it, instead of on the line amount alone.`,
    href: "/docs/reference/accounting#tax-codes"
  },
  "tax-component-effective-date": {
    term: msg`Effective (tax component)`,
    definition: msg`The first day a tax component applies; empty means it has always applied. A document takes the components in force on its own date.`,
    href: "/docs/reference/accounting#tax-codes"
  },
  "tax-component-expiration-date": {
    term: msg`Expires (tax component)`,
    definition: msg`The last day a tax component applies. To change a rate, set the old component to expire the day before the new one takes effect, then add the new one. Two components with the same name and authority cannot be in force on the same day.`,
    href: "/docs/reference/accounting#tax-codes"
  },
  "tax-component-received-account": {
    term: msg`Tax Received Account (component)`,
    definition: msg`The account this component's sales tax is credited to; empty uses the Tax Received default account.`,
    href: "/docs/reference/accounting#tax-codes"
  },
  "tax-component-paid-account": {
    term: msg`Tax Paid Account (component)`,
    definition: msg`The account this component's recoverable purchase tax is debited to; empty uses the Tax Paid default account.`,
    href: "/docs/reference/accounting#recoverable-purchase-tax"
  },
  "tax-ledger": {
    term: msg`Tax ledger`,
    definition: msg`The tax record every posted invoice and memo writes with its journal: one row per line and tax component, with the taxable base, the tax and the recoverable tax.`,
    href: "/docs/reference/accounting#the-tax-ledger"
  },
  "finished-goods": {
    term: msg`Finished goods`,
    definition: msg`A completed job's output, received into inventory at the job's actual accumulated WIP cost.`,
    href: "/guides/job-finish-close#finish-into-inventory"
  },
  "production-variance": {
    term: msg`Production variance`,
    definition: msg`The residual WIP a job has left at close, swept to a Production Variance account — the only variance Carbon books for a job.`,
    href: "/guides/job-finish-close#close-the-job"
  },
  "purchase-price-variance": {
    term: msg`Purchase price variance`,
    definition: msg`The gap between a purchase order's price and the supplier's bill, posted to a variance account when the invoice posts.`,
    href: "/guides/receive-and-bill#match-and-post"
  },

  // ── Fixed assets ────────────────────────────────────────────────────────
  "fixed-asset": {
    term: msg`Fixed asset`,
    definition: msg`An accounting record for a capitalized item you depreciate rather than expense; Draft → Active → Fully Depreciated → Disposed.`,
    href: "/docs/reference/fixed-assets"
  },
  "asset-class": {
    term: msg`Asset class`,
    definition: msg`The category a fixed asset belongs to, carrying the GL accounts every asset of that kind posts to.`,
    href: "/docs/reference/fixed-assets"
  },
  depreciation: {
    term: msg`Depreciation`,
    definition: msg`Writing an asset's value down over its life — a monthly batch you create, review as a draft, then post.`,
    href: "/docs/reference/fixed-assets#depreciating"
  },
  "net-book-value": {
    term: msg`Net book value`,
    definition: msg`An asset's acquisition cost minus accumulated depreciation — what it's still worth on the books, and the figure it's disposed at.`,
    href: "/docs/reference/fixed-assets#selling-vs-disposing"
  },
  "straight-line": {
    term: msg`Straight line`,
    definition: msg`A depreciation method that charges an equal amount each period across the asset's useful life.`,
    href: "/docs/reference/fixed-assets#depreciating"
  },
  "declining-balance": {
    term: msg`Declining balance`,
    definition: msg`A depreciation method that charges a fixed percentage of remaining book value each period — heavier early, lighter later.`,
    href: "/docs/reference/fixed-assets#depreciating"
  },
  "residual-value": {
    term: msg`Residual value`,
    definition: msg`The floor an asset depreciates down to; when net book value reaches it, the asset flips to Fully Depreciated.`,
    href: "/docs/reference/fixed-assets#depreciating"
  },
  macrs: {
    term: msg`MACRS`,
    definition: msg`The US tax depreciation system with IRS property-class tables, run as a separate tax schedule alongside the book schedule.`,
    href: "/docs/reference/fixed-assets#depreciating"
  },
  disposal: {
    term: msg`Disposal`,
    definition: msg`Retiring an asset from service by scrapping or sale, booking any gain or loss against net book value and setting its status to Disposed.`,
    href: "/docs/reference/fixed-assets#selling-vs-disposing"
  },
  "rental-fleet": {
    term: msg`Rental fleet`,
    definition: msg`The seeded asset class for units you build or capitalize to rent out rather than sell; it posts to its own Rental Fleet asset and accumulated-depreciation accounts, and every asset tied to an item appears in the Fleet register.`,
    href: "/docs/reference/fixed-assets#fleet-register"
  },
  "make-to-asset": {
    term: msg`Make to Asset`,
    definition: msg`A job that completes to a fixed asset class instead of inventory: each finished unit becomes an asset priced at its WIP cost and never enters stock.`,
    href: "/docs/reference/fixed-assets#acquiring"
  },
  "out-of-service": {
    term: msg`Out of service`,
    definition: msg`A fleet asset taken out of availability with a date and reason; it keeps depreciating, reads In Maintenance in the Fleet register, and comes back with Return to Service.`,
    href: "/docs/reference/fixed-assets#fleet-register"
  },

  // ── Rentals ─────────────────────────────────────────────────────────────
  "rental-agreement": {
    term: msg`Rental agreement`,
    definition: msg`A sales document that rents serialized fleet units to a customer, each at its own day, week, or month rate, cutting billing periods and drafting their invoices until every unit is returned and the agreement is closed.`,
    href: "/docs/reference/rental-agreements"
  },
  "on-rent": {
    term: msg`On rent`,
    definition: msg`A fleet unit delivered to the customer on an active rental agreement; before delivery it reads Reserved, and after its return it is Available again or In Maintenance.`,
    href: "/docs/reference/rental-agreements#units-and-the-fleet"
  },
  "fleet-unit": {
    term: msg`Fleet unit`,
    definition: msg`A fixed asset tied to a serialized item that you rent out; only units that read Available in the Fleet register can be added to a rental agreement.`,
    href: "/docs/reference/rental-agreements#units-and-the-fleet"
  },
  "rate-frequency": {
    term: msg`Rate frequency`,
    definition: msg`What a rental unit's rate is charged per: a day, a week, or a month. Each billing period bills the whole days, weeks, or months it covers, except a monthly rate on a calendar-month agreement, which is prorated for a partial month.`,
    href: "/docs/reference/rental-agreements#rates"
  },
  "cycle-billing": {
    term: msg`Cycle billing`,
    definition: msg`Billing a rental in fixed periods, either months from the start date, calendar months, or consecutive 28-day periods, each invoiced on its first day (Advance) or its last day (Arrears).`,
    href: "/docs/reference/rental-agreements#billing"
  },
  "billing-cycle": {
    term: msg`Billing cycle`,
    definition: msg`How a rental agreement cuts billing periods from its start date: Monthly cuts one month from the start date's day (a start on the 7th bills the 7th to the 6th), Calendar Month (Monthly, aligned to calendar periods) cuts calendar months, and 28 Days cuts consecutive 28-day periods. Each unit bills one rate at its own frequency for the whole days, weeks, or months a period covers; a monthly rate in a part period is prorated by days.`,
    href: "/docs/reference/rental-agreements#billing"
  },
  "billing-timing": {
    term: msg`Billing timing`,
    definition: msg`When each billing period of a rental agreement or contract falls due for invoicing: Advance on its first day, before the period is used, or Arrears on its last day, after it is earned.`,
    href: "/docs/reference/contracts#the-invoice-schedule"
  },
  "customer-deposit": {
    term: msg`Customer deposit`,
    definition: msg`A customer receipt recorded against a sales order or rental agreement, whose unapplied cash is held on the Customer Prepayments liability until it is applied to an invoice or refunded.`,
    href: "/docs/reference/rental-agreements#deposits"
  },
  "contract-asset": {
    term: msg`Contract asset`,
    definition: msg`Revenue earned but not yet invoiced, such as rent for days a unit has already been on rent; the recognition run accrues it and the invoice for that period clears it.`,
    href: "/docs/reference/rental-agreements#what-posts-to-the-ledger"
  },
  "deferred-revenue": {
    term: msg`Deferred revenue`,
    definition: msg`Revenue invoiced before it is earned, held as a liability and released to revenue by the recognition run as the service period passes.`,
    href: "/docs/reference/rental-agreements#what-posts-to-the-ledger"
  },
  "sales-type-lease": {
    term: msg`Sales-type lease`,
    definition: msg`A rental that meets any of the five ASC 842 lease tests, booked as a sale when its agreement activates: the unit leaves the fleet, lease revenue and cost of goods sold post, and a net investment in the lease takes its place.`,
    href: "/docs/reference/rental-agreements#sales-type-leases"
  },
  "net-investment-in-leases": {
    term: msg`Net investment in leases`,
    definition: msg`The lessor's asset on a sales-type lease: the present value of the lease payments and the unguaranteed residual, grown each month by lease interest and reduced by each rent and purchase option invoice.`,
    href: "/docs/reference/rental-agreements#commencement"
  },
  "purchase-option": {
    term: msg`Purchase option`,
    definition: msg`A price on a rental agreement at which the customer can buy the unit, counted as a lease payment that makes the lease sales-type when its exercise is reasonably certain, and billed by Sell to Customer.`,
    href: "/docs/reference/rental-agreements#end-of-the-term"
  },

  // ── Leases (lessee) ─────────────────────────────────────────────────────
  "lessee-lease": {
    term: msg`Lease (lessee)`,
    definition: msg`An asset the company rents from a supplier, accounted for under ASC 842: activation classifies it as Operating, Finance or Short-Term and books its right-of-use asset and lease liability, its payment rows are drafted as purchase invoices, and the lease run posts its monthly interest and amortization.`,
    href: "/docs/reference/leases"
  },
  "right-of-use-asset": {
    term: msg`Right-of-use asset`,
    definition: msg`The lessee's asset for the right to use a leased asset, booked at the present value of the lease payments when an operating or finance lease is activated and amortized each month by the lease run.`,
    href: "/docs/reference/leases#what-posts-to-the-ledger"
  },
  "lease-liability": {
    term: msg`Lease liability`,
    definition: msg`What the lessee owes on a lease: the present value of the payments not yet made, grown each month by interest at the lease's discount rate and reduced by each lease invoice that bills a payment.`,
    href: "/docs/reference/leases#what-posts-to-the-ledger"
  },
  "lease-run": {
    term: msg`Lease run`,
    definition: msg`The monthly period run that posts lease entries: lessee lease interest and right-of-use amortization, rental rent to defer or accrue, and sales-type lease interest, as Lease Run journals.`,
    href: "/docs/reference/accounting#revenue-recognition-and-lease-runs"
  },
  contract: {
    term: msg`Contract`,
    definition: msg`A sales document that bills a customer for Service items under an agreement: one-time fees and recurring charges, invoiced on a planned schedule from its confirmation until it ends or is cancelled.`,
    href: "/docs/reference/contracts"
  },
  "contract-type": {
    term: msg`Contract type`,
    definition: msg`How a contract or an amendment is classified for recurring-revenue reporting: New Sales, Existing, Expansion, Reactivation, or Contraction. Carbon suggests it and you can change it.`,
    href: "/docs/reference/contracts#contract-types"
  },
  "invoice-schedule": {
    term: msg`Invoice schedule`,
    definition: msg`The planned invoices of a contract, cut from its lines by the billing frequency, alignment, and timing; while the contract is a draft you can change, add, and delete invoices, as long as each line still bills its full amount.`,
    href: "/docs/reference/contracts#the-invoice-schedule"
  },
  "contract-close-date": {
    term: msg`Contract close date`,
    definition: msg`The date the customer agreed to the contract — when the deal was won. It records the booking for reporting; billing and revenue start from the contract's start date, not its close date.`,
    href: "/docs/reference/contracts#setting-up-a-contract"
  },
  "revenue-method": {
    term: msg`Revenue method`,
    definition: msg`How a contract line earns its revenue: Daily or Even Period spread it over the line's revenue dates, Right to Invoice follows the billable items, and Percent Complete follows cost to date over the estimate at completion.`,
    href: "/docs/reference/contracts#revenue"
  },
  "billed-through": {
    term: msg`Billed through`,
    definition: msg`A date on a contract moved into Carbon mid-term: billing periods that end on or before it were invoiced elsewhere, so they read Billed Externally and are never invoiced.`,
    href: "/docs/reference/contracts#the-invoice-schedule"
  },
  amendment: {
    term: msg`Amendment`,
    definition: msg`A dated change to an active contract, with a reason and a contract type: changed lines end and their replacements start from the change date, prorated by day, or from the next billing period.`,
    href: "/docs/reference/contracts#amendments"
  },

  // ── Inventory ledger ────────────────────────────────────────────────────
  "item-ledger": {
    term: msg`Item ledger`,
    definition: msg`The append-only record of every stock movement; on-hand is the sum of its signed entries and the source of truth.`,
    href: "/docs/reference/inventory#on-hand-is-a-ledger"
  },

  // ── Shelf life ──────────────────────────────────────────────────────────
  "shelf-life": {
    term: msg`Shelf life`,
    definition: msg`When a serial or batch expires, and what happens if used after — a company policy can Warn, Block, or BlockWithOverride.`,
    href: "/docs/reference/shelf-life"
  },
  fefo: {
    term: msg`FEFO (first-expiry-first-out)`,
    definition: msg`Picking offers tracked entities earliest-expiry-first, so the soonest-to-expire stock leaves first by default.`,
    href: "/docs/reference/shelf-life"
  },

  // ──────────────────────────────────────────────────────────────────────────
  // Accounting sweep (plan 02): field-specific entries for the ERP accounting
  // module's input forms. Account-default entries describe the GL posting that
  // each default drives; per-asset / per-line entries describe the field's role
  // on its parent form. Umbrella terms (depreciation, macrs, disposal, posting)
  // remain above for docs <Term> use only — field labels now point at these
  // field-specific slugs instead.
  // ──────────────────────────────────────────────────────────────────────────

  // ── Account defaults (AccountDefaultsForm) ──────────────────────────────
  "account-default-bank-cash": {
    term: msg`Bank — Cash (default)`,
    definition: msg`Default GL account used for cash transactions when no specific bank account is selected.`
  },
  "account-default-bank-local-currency": {
    term: msg`Bank — Local Currency (default)`,
    definition: msg`Default cash account for transactions in your base currency.`
  },
  "account-default-bank-foreign-currency": {
    term: msg`Bank — Foreign Currency (default)`,
    definition: msg`Default cash account for transactions in non-base currencies.`
  },
  "account-default-receivables": {
    term: msg`Receivables (default)`,
    definition: msg`GL account debited when a customer invoice posts; cleared when the customer pays.`
  },
  "account-default-prepayments": {
    term: msg`Prepayments (default)`,
    definition: msg`GL account used when a customer pays before an invoice is issued; cleared when the invoice posts.`
  },
  "account-default-raw-materials": {
    term: msg`Raw Materials (default)`,
    definition: msg`GL account that holds the value of purchased stock and components (Buy items); debited on receipt, credited on issue/shipment.`
  },
  "account-default-finished-goods": {
    term: msg`Finished Goods (default)`,
    definition: msg`GL account that holds the value of manufactured goods (Make items); debited on job completion, credited on shipment.`
  },
  "account-default-wip": {
    term: msg`Work in Progress (default)`,
    definition: msg`GL account that holds the value of jobs in production until they post to finished goods.`
  },
  "account-default-asset-acquisition-cost": {
    term: msg`Asset Acquisition Cost (default)`,
    definition: msg`GL account debited when a fixed asset is acquired (purchase or capitalized cost).`
  },
  "account-default-asset-cost-on-disposal": {
    term: msg`Asset Cost on Disposal (default)`,
    definition: msg`GL account credited to remove the asset's original cost when it is disposed.`
  },
  "account-default-accumulated-depreciation": {
    term: msg`Accumulated Depreciation (default)`,
    definition: msg`GL contra-asset account that accumulates depreciation booked against fixed assets.`
  },
  "account-default-accumulated-depreciation-on-disposal": {
    term: msg`Accumulated Depreciation on Disposal (default)`,
    definition: msg`GL account debited to clear accumulated depreciation when an asset is disposed.`
  },
  "account-default-payables": {
    term: msg`Payables (default)`,
    definition: msg`GL account credited when a supplier invoice is posted (AP balance).`
  },
  "account-default-gr-ir": {
    term: msg`GR/IR Clearing (default)`,
    definition: msg`Clearing account between goods receipt and supplier invoice; balances when both have posted.`
  },
  "account-default-tax-received": {
    term: msg`Tax Received (default)`,
    definition: msg`GL liability account credited with tax collected from customers.`
  },
  "account-default-tax-paid": {
    term: msg`Tax Paid (default)`,
    definition: msg`GL asset account debited with the recoverable share of tax paid to suppliers.`
  },
  "account-default-reverse-charge-sales-tax": {
    term: msg`Reverse Charge Sales Tax (default)`,
    definition: msg`GL account for tax accrued under reverse-charge rules where the buyer self-assesses.`
  },
  "account-default-deferred-tax-liability": {
    term: msg`Deferred Tax Liability (default)`,
    definition: msg`GL account for tax timing differences (e.g. accelerated tax depreciation vs. book depreciation).`
  },
  "account-default-retained-earnings": {
    term: msg`Retained Earnings (default)`,
    definition: msg`GL equity account where net income closes at fiscal year-end.`
  },
  "account-default-currency-translation": {
    term: msg`Currency Translation (default)`,
    definition: msg`GL equity account (CTA reserve) that holds unrealized FX differences from re-translating foreign-currency balances at period-end; separate from realized FX gain/loss in P&L.`
  },
  "account-default-migration-clearing": {
    term: msg`Migration Clearing (default)`,
    definition: msg`Equity account the opening journal posts against when accounting is set up; it holds any difference between the prior trial balance and Carbon's records, and must total zero before you can enable.`,
    href: "/docs/reference/accounting#setting-up-accounting",
    aliases: ["migration-clearing"]
  },
  "account-default-sales": {
    term: msg`Sales (default)`,
    definition: msg`Default revenue GL account credited when a sales invoice posts.`
  },
  "account-default-sales-shipping-revenue": {
    term: msg`Shipping Revenue (default)`,
    definition: msg`Revenue GL account credited for shipping charged to customers, posted on its own line; it must be a different account from the Sales default.`
  },
  "account-default-deferred-revenue": {
    term: msg`Deferred Revenue (default)`,
    definition: msg`Liability GL account credited when an invoice line with service dates, or a rental line, is billed before the revenue is earned; a recognition run releases it to revenue.`
  },
  "account-default-contract-assets": {
    term: msg`Contract Assets (default)`,
    definition: msg`Asset GL account for revenue earned before it is invoiced, for rentals and contracts; cleared when the invoice posts.`
  },
  "account-default-net-investment-in-leases": {
    term: msg`Net Investment in Leases (default)`,
    definition: msg`Asset GL account recognized when a sales-type lease starts, holding the present value of the payments and residual; each rental payment reduces it.`
  },
  "account-default-rental-income": {
    term: msg`Rental Income (default)`,
    definition: msg`Revenue GL account for operating rental income recognized straight-line over the rental period, and for variable rental charges.`
  },
  "account-default-lease-revenue": {
    term: msg`Lease Revenue (default)`,
    definition: msg`Revenue GL account credited at commencement of a sales-type lease for the present value of the lease payments.`
  },
  "account-default-lease-interest-income": {
    term: msg`Interest Income – Leases (default)`,
    definition: msg`Other Income GL account for the monthly interest earned on the net investment in sales-type leases.`
  },
  "account-default-sales-discounts": {
    term: msg`Sales Discounts (default)`,
    definition: msg`Contra-revenue GL account for discounts given on customer invoices.`
  },
  "account-default-cogs": {
    term: msg`Cost of Goods Sold (default)`,
    definition: msg`Expense GL account debited when inventory is shipped/issued against a sale.`
  },
  "account-default-indirect-materials-services": {
    term: msg`Indirect Materials & Services (default)`,
    definition: msg`GL expense account for non-inventory purchases (supplies, services).`
  },
  "account-default-labor-machine-absorption": {
    term: msg`Labor & Machine Absorption (default)`,
    definition: msg`GL account credited when labor or machine cost is absorbed into a production job.`
  },
  "account-default-overhead-absorption": {
    term: msg`Overhead Absorption (default)`,
    definition: msg`GL account credited when manufacturing overhead is absorbed into a production job.`
  },
  "account-default-purchase-price-variance": {
    term: msg`Purchase Price Variance (default)`,
    definition: msg`GL account that captures the difference between standard cost and actual purchase cost.`
  },
  "account-default-inventory-adjustment": {
    term: msg`Inventory Adjustment (default)`,
    definition: msg`GL account hit when physical counts differ from system inventory.`
  },
  "account-default-material-usage-variance": {
    term: msg`Material Usage Variance (default)`,
    definition: msg`GL account capturing differences between BOM-expected and actual material consumed.`
  },
  "account-default-labor-machine-variance": {
    term: msg`Labor & Machine Variance (default)`,
    definition: msg`GL account capturing differences between routing-expected and actual labor/machine time.`
  },
  "account-default-overhead-variance": {
    term: msg`Overhead Variance (default)`,
    definition: msg`GL account capturing differences between applied and actual manufacturing overhead.`
  },
  "account-default-lot-size-variance": {
    term: msg`Lot Size Variance (default)`,
    definition: msg`GL account capturing fixed-cost differences when actual lot size differs from planned.`
  },
  "account-default-subcontracting-variance": {
    term: msg`Subcontracting Variance (default)`,
    definition: msg`GL account capturing cost differences on outside-processing operations.`
  },
  "account-default-maintenance-expense": {
    term: msg`Maintenance Expense (default)`,
    definition: msg`Default GL expense account for equipment and facility maintenance.`
  },
  "account-default-depreciation-expense": {
    term: msg`Depreciation Expense (default)`,
    definition: msg`Default GL expense account for periodic depreciation runs.`
  },
  "account-default-gain-on-disposal": {
    term: msg`Gain on Disposal (default)`,
    definition: msg`Default GL account credited when a fixed-asset disposal results in a gain.`
  },
  "account-default-loss-on-disposal": {
    term: msg`Loss on Disposal (default)`,
    definition: msg`Default GL account debited when a fixed-asset disposal results in a loss.`
  },
  "account-default-service-charges": {
    term: msg`Service Charges (default)`,
    definition: msg`GL account for bank service charges and similar fees.`
  },
  "account-default-interest": {
    term: msg`Interest (default)`,
    definition: msg`GL account for interest income or expense.`
  },
  "account-default-supplier-payment-discounts": {
    term: msg`Supplier Payment Discounts (default)`,
    definition: msg`GL account where early-payment discounts taken from suppliers are recorded.`
  },
  "account-default-customer-payment-discounts": {
    term: msg`Customer Payment Discounts (default)`,
    definition: msg`GL account where early-payment discounts given to customers are recorded.`
  },
  "account-default-rounding-account": {
    term: msg`Rounding Account (default)`,
    definition: msg`GL account that absorbs sub-cent rounding differences on posting.`
  },
  "account-default-deferred-tax-expense": {
    term: msg`Deferred Tax Expense (default)`,
    definition: msg`Expense side of deferred tax movements (paired with deferred tax liability).`
  },

  // ── Chart of Accounts / Group Accounts ──────────────────────────────────
  "chart-of-account-group": {
    term: msg`Group`,
    definition: msg`The group account this account rolls up to; determines its type, class, and statement placement.`
  },
  "chart-of-account-account-type-inherited": {
    term: msg`Account Type (inherited)`,
    definition: msg`Inherited from the group: where this account appears on financial statements.`
  },
  "chart-of-account-income-balance-inherited": {
    term: msg`Income / Balance (inherited)`,
    definition: msg`Inherited from the group: whether this account closes to retained earnings (income) or carries forward (balance).`
  },
  "chart-of-account-class-inherited": {
    term: msg`Class (inherited)`,
    definition: msg`Inherited from the group: top-level classification (asset, liability, equity, revenue, expense).`
  },
  "group-account-account-type": {
    term: msg`Account Type`,
    definition: msg`The statement bucket all accounts under this group will use.`
  },
  "group-account-class": {
    term: msg`Class`,
    definition: msg`Top-level classification (asset / liability / equity / revenue / expense); set only on root groups, inherited by children.`
  },
  "group-account-income-balance-inherited": {
    term: msg`Income / Balance (inherited)`,
    definition: msg`Inherited from the parent group.`
  },
  "group-account-class-inherited": {
    term: msg`Class (inherited)`,
    definition: msg`Inherited from the parent group.`
  },

  // ── Dimensions ──────────────────────────────────────────────────────────
  "dimension-entity-type": {
    term: msg`Entity Type`,
    definition: msg`What source this dimension pulls its allowed values from (custom list or an existing entity like customer, location, employee).`
  },
  "dimension-values": {
    term: msg`Values`,
    definition: msg`The allowed values users can pick when tagging postings with this dimension.`
  },

  // ── Exchange rates ──────────────────────────────────────────────────────
  "decimal-places-currency": {
    term: msg`Decimal Places`,
    definition: msg`How many fractional digits to keep when rounding amounts in this currency.`
  },
  "exchange-rate": {
    term: msg`Exchange Rate`,
    definition: msg`Units of base currency per one unit of this currency; used to translate amounts on posting.`
  },
  "historical-exchange-rate": {
    term: msg`Historical Rate (equity)`,
    definition: msg`Optional fixed rate used when translating equity balances per IAS 21 (instead of the period rate).`
  },

  // ── Fiscal year ─────────────────────────────────────────────────────────
  "fiscal-year-start": {
    term: msg`Start of Fiscal Year`,
    definition: msg`The month your financial year begins; periods are numbered from this month.`
  },
  "fiscal-year-tax-start": {
    term: msg`Start of Tax Year`,
    definition: msg`The month your tax year begins; may differ from the fiscal year in some jurisdictions.`
  },

  // ── Fixed assets (field-specific replacements for the depreciation / macrs umbrellas) ──
  "fixed-asset-depreciation-method": {
    term: msg`Depreciation Method`,
    definition: msg`The schedule used to spread this asset's cost over its useful life (straight-line, declining balance, units of production).`
  },
  "fixed-asset-useful-life": {
    term: msg`Useful Life (months)`,
    definition: msg`The number of months over which this asset will be depreciated.`
  },
  "fixed-asset-lifetime-usage": {
    term: msg`Lifetime Usage (units)`,
    definition: msg`Total expected production units for units-of-production depreciation; cost is spread per unit produced.`
  },
  "fixed-asset-tax-depreciation-method": {
    term: msg`Tax Depreciation Method`,
    definition: msg`A separate schedule for tax reporting when tax rules require a method different from book depreciation.`
  },
  "macrs-property-class": {
    term: msg`MACRS Property Class`,
    definition: msg`The IRS recovery-period class for this asset under MACRS (3, 5, 7, 10, 15, 20, 27.5, 39-year).`
  },
  "macrs-convention": {
    term: msg`MACRS Convention`,
    definition: msg`Mid-month / mid-quarter / half-year convention that determines the first-year deduction.`
  },
  "bonus-depreciation": {
    term: msg`Bonus Depreciation %`,
    definition: msg`First-year additional deduction taken before the regular MACRS schedule begins.`
  },
  "fixed-asset-tax-useful-life": {
    term: msg`Tax Useful Life (months)`,
    definition: msg`Months over which this asset depreciates for tax purposes (when not using MACRS).`
  },

  // ── Asset class defaults ────────────────────────────────────────────────
  "asset-class-default-depreciation-method": {
    term: msg`Depreciation Method (default)`,
    definition: msg`Default method that pre-fills on new assets in this class (still editable per asset).`
  },
  "asset-class-default-useful-life": {
    term: msg`Useful Life (default)`,
    definition: msg`Default useful life that pre-fills on new assets in this class.`
  },
  "asset-class-asset-account": {
    term: msg`Asset Account`,
    definition: msg`GL account that carries an asset's original acquisition cost — debited when acquired and credited at full gross cost when it is disposed or sold.`
  },
  "asset-class-accumulated-depreciation-account": {
    term: msg`Accumulated Depreciation Account`,
    definition: msg`GL contra-asset account credited as depreciation posts each period and debited in full when the asset is sold or scrapped.`
  },
  "asset-class-depreciation-expense-account": {
    term: msg`Depreciation Expense Account`,
    definition: msg`GL expense account debited each period when depreciation posts.`
  },
  "asset-class-write-off-account": {
    term: msg`Write-Off Account`,
    definition: msg`Temporary disposal-clearing account debited for an asset's net book value on shipment and credited for its net book value on invoicing, netting to zero over the sale cycle.`
  },
  "asset-class-write-down-account": {
    term: msg`Write-Down Account`,
    definition: msg`GL expense account debited when an asset's carrying value is reduced by impairment, i.e. when its recoverable amount falls below net book value.`
  },
  "asset-class-gain-on-disposal-account": {
    term: msg`Gain on Disposal Account`,
    definition: msg`Non-operating income account credited when an asset in this class is sold for more than its net book value.`
  },
  "asset-class-loss-on-disposal-account": {
    term: msg`Loss on Disposal Account`,
    definition: msg`Non-operating expense account debited when an asset in this class is sold or scrapped below its net book value.`
  },
  "asset-class-default-tax-method": {
    term: msg`Tax Method (default)`,
    definition: msg`Default tax depreciation method for new assets in this class.`
  },
  "asset-class-default-tax-useful-life": {
    term: msg`Tax Useful Life (default)`,
    definition: msg`Default tax-book life for new assets in this class.`
  },

  // ── Fixed-asset register / disposal ─────────────────────────────────────
  "fixed-asset-acquisition-cost": {
    term: msg`Acquisition Cost`,
    definition: msg`Total capitalized cost of the asset (purchase price plus freight, install, and other costs that become part of book value).`
  },
  "fixed-asset-opening-accumulated-depreciation": {
    term: msg`Accumulated Depreciation (opening)`,
    definition: msg`Opening balance of depreciation already booked before this asset was added to Carbon (use 0 for new acquisitions).`
  },
  "fixed-asset-depreciation-start-date": {
    term: msg`Depreciation Start Date`,
    definition: msg`The date depreciation begins for this asset; usually the in-service date.`
  },
  "fixed-asset-disposal-date": {
    term: msg`Disposal Date`,
    definition: msg`The date this asset is retired from service; depreciation stops on this date and remaining net book value is booked to the disposal account.`
  },

  // ── Intercompany ────────────────────────────────────────────────────────
  "intercompany-debit-account": {
    term: msg`Debit Account`,
    definition: msg`GL account in the source company to debit for this intercompany transaction.`
  },
  "intercompany-credit-account": {
    term: msg`Credit Account`,
    definition: msg`GL account in the target company to credit for this intercompany transaction.`
  },
  "intercompany-posting-date": {
    term: msg`Posting Date`,
    definition: msg`The date this intercompany transaction hits both companies' ledgers.`
  },

  // ── Journal entries ─────────────────────────────────────────────────────
  "journal-entry-source": {
    term: msg`Source`,
    definition: msg`Where this entry originated (manual entry, posting from sales/purchasing, recurring template, etc.).`
  },
  "journal-entry-posting-date": {
    term: msg`Posting Date`,
    definition: msg`The date this entry hits the ledger; determines the accounting period it falls in.`
  },
  "journal-line-debit": {
    term: msg`Debit`,
    definition: msg`Amount that increases assets/expenses or decreases liabilities/equity/revenue on this line.`
  },
  "journal-line-credit": {
    term: msg`Credit`,
    definition: msg`Amount that increases liabilities/equity/revenue or decreases assets/expenses on this line.`
  },

  // ── Payment terms ───────────────────────────────────────────────────────
  "payment-term-calculation-method": {
    term: msg`After (calculation method)`,
    definition: msg`What the due-date countdown starts from (invoice date, end of month, etc.).`
  },
  "payment-term-due-days": {
    term: msg`Due Days`,
    definition: msg`How many days after the calculation date the full amount is due.`
  },
  "payment-term-discount-days": {
    term: msg`Discount Days`,
    definition: msg`How many days after the calculation date the early-payment discount is still available.`
  },
  "payment-term-discount-percent": {
    term: msg`Discount Percent`,
    definition: msg`The cash discount the customer can take if they pay within the discount window.`
  },

  // ── Documents (plan 03) ─────────────────────────────────────────────────
  "document-view-permissions": {
    term: msg`View permissions`,
    definition: msg`Users and groups allowed to open or download this document; the uploader is always included.`
  },
  "document-edit-permissions": {
    term: msg`Edit permissions`,
    definition: msg`Users and groups allowed to rename, replace, or re-label this document; the uploader is always included, and edit access implies view access.`
  },

  // ──────────────────────────────────────────────────────────────────────────
  // Inventory sweep (plan 04): field-specific entries for the ERP inventory
  // module. Topic-of umbrellas (`shelf-life`) remain above for docs <Term> use;
  // field labels now point at these field-specific slugs instead. Broken
  // termIds (`receipt`/`serial`/`batch`) at field-label call sites are replaced
  // with the corresponding entity-prefixed slugs.
  // ──────────────────────────────────────────────────────────────────────────

  // ── Kanbans (KanbanForm) ────────────────────────────────────────────────
  // Note: `conversion-factor` already exists above (shared across PO/receipt/
  // bill lines too); the Kanban form reuses it. `purchase-unit-of-measure`
  // is new because no shared definition existed.
  "purchase-unit-of-measure": {
    term: msg`Purchase Unit of Measure`,
    definition: msg`The unit suppliers price and ship this item in, when different from the inventory unit (e.g. case vs each).`
  },
  "kanban-auto-release": {
    term: msg`Auto Release`,
    definition: msg`When the kanban card is scanned, the job is automatically moved out of draft and released to the floor.`
  },
  "kanban-replenishment-level": {
    term: msg`Replenishment Level`,
    definition: msg`On a transfer kanban, the minimum quantity for the To storage unit. When on-hand plus open inbound transfers drops below it, Carbon creates a Released stock transfer for the kanban quantity.`,
    href: "/docs/reference/kanban"
  },
  "kanban-auto-start-job": {
    term: msg`Auto Start Job`,
    definition: msg`Skip the released-but-not-started state — the job starts immediately on scan.`
  },
  "kanban-completion-barcode": {
    term: msg`Completion Barcode`,
    definition: msg`The code printed on the kanban card that operators scan to mark the job complete; auto-generated when left blank.`
  },

  // ── Dangerous goods (DangerousGoodsForm, the item Details tab) ──────────
  // Rules verified in packages/utils/src/dangerous-goods.ts: the UN number
  // pattern (`isUnNumber`), the classes with no packing group
  // (`allowsPackingGroup`) and the printed order
  // (`formatDangerousGoodsDescription`).
  "dangerous-goods": {
    term: msg`Dangerous Goods`,
    definition: msg`An item regulated for transport. Its classification on the item builds the description a packing slip prints, such as UN1263, Paint, 3, PG II.`,
    href: "/docs/reference/items#dangerous-goods"
  },
  "un-number": {
    term: msg`UN Number`,
    definition: msg`The number that identifies a dangerous good for transport: UN, NA or ID and four digits, such as UN1263. It is the first element of the printed description.`,
    href: "/docs/reference/items#dangerous-goods"
  },
  "proper-shipping-name": {
    term: msg`Proper Shipping Name`,
    definition: msg`The name the transport regulations list for a dangerous good, such as Paint. It prints after the UN number, with any technical name in parentheses.`,
    href: "/docs/reference/items#dangerous-goods"
  },
  "packing-group": {
    term: msg`Packing Group`,
    definition: msg`I, II or III on a dangerous good, printed as PG II. Class 1, Class 2, Division 6.2 and Class 7 have no packing group.`,
    href: "/docs/reference/items#dangerous-goods"
  },

  // ── Shipping methods (ShippingMethodForm) ───────────────────────────────
  "shipping-method": {
    term: msg`Shipping Method`,
    definition: msg`The carrier and service a shipment goes out on, supplying the tracking-URL template that turns a tracking number into a link and the account freight charges post to.`
  },
  "shipping-method-carrier-account": {
    term: msg`Carrier Account`,
    definition: msg`The GL account charges for this carrier post to (freight expense, freight in/out).`
  },
  "shipping-method-tracking-url": {
    term: msg`Tracking URL`,
    definition: msg`The carrier's tracking-page URL with {trackingNumber} as a placeholder — Carbon substitutes the actual number when generating links on shipments.`
  },

  // ── Warehouse transfers (WarehouseTransferForm) ─────────────────────────
  "warehouse-transfer-expected-receipt-date": {
    term: msg`Expected Receipt Date`,
    definition: msg`When the receiving location expects the stock to arrive; drives MRP availability at the destination.`
  },

  // ── Storage units (StorageUnitForm) ─────────────────────────────────────
  "storage-unit-parent": {
    term: msg`Parent Storage Unit`,
    definition: msg`Another storage unit this one nests inside (e.g. a bin within a rack); must be in the same location.`
  },
  "storage-unit-storage-types": {
    term: msg`Storage Types`,
    definition: msg`The categories of stock allowed in this unit; used to enforce putaway rules (e.g. cold chain, hazardous).`
  },
  "storage-unit-work-center": {
    term: msg`Work Center`,
    definition: msg`Assigns this unit to a work center for lineside material, so operators see it on the production view; inherited from the parent unit when set there.`
  },
  "non-nettable": {
    term: msg`Non-nettable`,
    definition: msg`Stock in this storage unit is not supply. MRP and the planning screens do not count it, and picking does not take from it. A unit is also non-nettable when its parent unit or one of its storage types is. Use it for quarantine and hold areas. A stock transfer moves the stock out again.`
  },

  // ── Receipts (ReceiptForm) ──────────────────────────────────────────────
  "receipt-source-document": {
    term: msg`Source Document`,
    definition: msg`What this receipt is fulfilling — a purchase order, a return, an inbound transfer, or a manual receipt with no parent.`
  },
  "receipt-source-document-id": {
    term: msg`Source Document ID`,
    definition: msg`The specific PO, return, or transfer this receipt posts against; available IDs depend on the source document type above.`
  },
  "receipt-external-reference": {
    term: msg`External Reference`,
    definition: msg`The supplier's packing-slip or shipment number, recorded for audit; not used by any posting logic.`
  },

  // ── Shipments (ShipmentForm) ────────────────────────────────────────────
  "shipment-source-document": {
    term: msg`Source Document`,
    definition: msg`What this shipment is fulfilling — a sales order, an outbound transfer, an RMA return, or a manual shipment.`
  },
  "shipment-source-document-id": {
    term: msg`Source Document ID`,
    definition: msg`The specific SO, transfer, or RMA this shipment posts against; available IDs depend on the source document type above.`
  },

  // ── Inventory adjustment modal (InventoryStorageUnits) ──────────────────
  "inventory-adjustment-type": {
    term: msg`Adjustment Type`,
    definition: msg`Why stock is changing — Positive (found), Negative (lost/scrap), or Set (replace count with a measured value).`
  },
  "inventory-adjustment-serial-number": {
    term: msg`Serial Number`,
    definition: msg`The unique identifier on this physical unit; one row per serial, quantity is always 1.`
  },
  "inventory-adjustment-batch-number": {
    term: msg`Batch Number`,
    definition: msg`The lot identifier for this stock; one row per batch, quantity is the on-hand for that lot.`
  },
  "inventory-adjustment-expiration-date": {
    term: msg`Expiration Date`,
    definition: msg`When this specific lot/serial expires; drives FEFO picking and the shelf-life policy on consumption.`
  },

  // ── Traceability (EditExpiryModal) ──────────────────────────────────────
  "traceability-expiration-edit-date": {
    term: msg`New expiration date`,
    definition: msg`The corrected expiration for this lot/serial; existing on-hand stock is re-evaluated against shelf-life policy after the change.`
  },

  // ── Items: core (Part/Tool/Material/Consumable/Item forms) ──────────────
  item: {
    term: msg`Item`,
    definition: msg`Carbon's single record for anything with a part number — Part, Material, Tool, Service, Consumable, or Fixture — that jobs, methods, orders, and inventory all point at.`
  },
  "item-tracking-type": {
    term: msg`Tracking Type`,
    definition: msg`Whether Carbon follows each unit (Serial), each lot (Batch), the quantity (Inventory), or no tracking (Non-Inventory).`
  },
  "item-default-method-type": {
    term: msg`Default Method Type`,
    definition: msg`How an item is sourced when added to a method or BOM line.`
  },
  "item-group": {
    term: msg`Item Group`,
    definition: msg`The accounting dimension that categorizes items for reporting and analysis.`
  },
  "part-batch-size": {
    term: msg`Batch Size`,
    definition: msg`The default run quantity when this part is made; planning rounds replenishment up to multiples of this.`
  },
  "material-sizes": {
    term: msg`Sizes`,
    definition: msg`The stock sizes this material is purchased and held in; each size becomes a separate selectable variant on jobs and POs.`
  },

  // ── Items: Customer/Supplier cross-references ───────────────────────────
  "customer-part-id": {
    term: msg`Customer Part ID`,
    definition: msg`The identifier the customer uses for this part on their POs; Carbon resolves it to our internal Part ID on order import.`
  },
  "customer-part-revision": {
    term: msg`Customer Part Revision`,
    definition: msg`The customer's revision tag for their Part ID, when it differs from ours; pinned at the cross-reference level, not on our revision.`
  },
  "supplier-part-id": {
    term: msg`Supplier Part ID`,
    definition: msg`The identifier the supplier uses for this part on their quotes and invoices; Carbon resolves it to our internal Part ID.`
  },
  "supplier-part-moq": {
    term: msg`Minimum Order Quantity`,
    definition: msg`The smallest quantity this supplier will accept on a PO line for this part; planning rounds up to it.`
  },
  "supplier-part-order-multiple": {
    term: msg`Order Multiple`,
    definition: msg`Order quantities must be whole multiples of this number (a multiple of 12 → 12, 24, 36 …).`
  },

  // ── Items: Manufacturing (ItemManufacturingForm) ────────────────────────
  "item-scrap-percent": {
    term: msg`Scrap Percent`,
    definition: msg`The expected percentage of this item's output lost during production; planning multiplies demand by 1 / (1 − scrap) to compensate.`
  },
  "item-manufacturing-lead-time": {
    term: msg`Lead Time (Days)`,
    definition: msg`The number of days to build one batch of this item, measured from job release to completion; planning offsets demand backward by this much.`
  },
  "item-configured": {
    term: msg`Configured`,
    definition: msg`This item is built via a configurator and resolves its components per-order; jobs created for it inherit the configurator's resolved BOM.`
  },

  // ── Items: Purchasing (ItemPurchasingForm) ──────────────────────────────
  "item-preferred-supplier": {
    term: msg`Preferred Supplier`,
    definition: msg`The supplier planning suggests first when this item needs to be bought; other suppliers stay available in the dropdown on each PO line.`
  },
  "item-purchasing-lead-time": {
    term: msg`Lead Time (Days)`,
    definition: msg`The number of days between placing a PO with the preferred supplier and the goods arriving on the dock; planning offsets demand backward by this much.`
  },
  "item-purchasing-uom": {
    term: msg`Purchasing Unit of Measure`,
    definition: msg`The unit suppliers price and ship this item in, when different from the inventory unit (e.g. case vs each); paired with Conversion Factor.`
  },

  // ── Items: Planning (ItemPlanningForm) ──────────────────────────────────
  "item-max-inventory-quantity": {
    term: msg`Maximum Inventory Quantity`,
    definition: msg`Under Maximum Quantity policy, planning orders up to this on-hand level when the reorder point trips.`
  },
  "item-accumulation-period-weeks": {
    term: msg`Accumulation Period (Weeks)`,
    definition: msg`Under Demand-Based Reorder, planning sums demand inside this rolling window when computing a replenishment quantity.`
  },
  "item-safety-stock": {
    term: msg`Safety Stock`,
    definition: msg`Buffer stock the demand-based policy holds back to absorb consumption spikes within the accumulation period.`
  },
  "item-reorder-quantity": {
    term: msg`Reorder Quantity`,
    definition: msg`Under Fixed Reorder Quantity, the exact quantity planning orders each time the reorder point trips.`
  },
  "item-planning-order-multiple": {
    term: msg`Order Multiple`,
    definition: msg`Planning rounds suggested replenishment up to a whole multiple of this number.`
  },
  "item-planning-moq": {
    term: msg`Minimum Order Quantity`,
    definition: msg`Planning's lower bound on a suggested replenishment quantity; distinct from a supplier's MOQ, which lives on the supplier-part record.`
  },
  "item-planning-max-order-quantity": {
    term: msg`Maximum Order Quantity`,
    definition: msg`Planning's upper bound on a single suggested replenishment; quantities above this are split into multiple orders.`
  },
  "planning-horizon": {
    term: msg`Planning horizon`,
    definition: msg`How many days ahead the planning pages show actions and suggested orders. It only hides later ones from view: MRP still plans them. Leave empty, or enter 0, to show everything.`,
    href: "/docs/reference/planning#planning-horizon"
  },
  "item-planning-horizon": {
    term: msg`Planning Horizon (Days)`,
    definition: msg`How many days ahead the planning pages show this item's actions and suggested orders. It only hides later ones from view: MRP still plans them. Leave empty to use the company default, or enter 0 to show everything for this item.`,
    href: "/docs/reference/planning#planning-horizon"
  },
  "planning-time-fence": {
    term: msg`Planning time fence`,
    definition: msg`How many days from today MRP leaves its planned orders as they are, because that work is already being prepared. A new need that would have to start sooner is planned to start when the fence ends, with an Expedite you can apply to rush it. Enter 0 for no fence.`,
    href: "/docs/reference/planning#the-planning-time-fence"
  },
  "item-planning-time-fence": {
    term: msg`Planning time fence (days)`,
    definition: msg`How many days from today MRP leaves this item's planned orders as they are, because that work is already being prepared. A new need that would have to start sooner is planned to start when the fence ends, with an Expedite you can apply to rush it. Leave empty to use the location's fence, or enter 0 for no fence on this item.`,
    href: "/docs/reference/planning#the-planning-time-fence"
  },
  "planned-order": {
    term: msg`Planned Order`,
    definition: msg`Supply MRP suggests for one item at one location and week: a job to make or a purchase to buy, sized by the item's reorder policy. MRP may change or delete it on each run until a person firms or converts it. It is not a Planned job or Planned purchase order, which are documents.`,
    href: "/docs/reference/planning#planned-orders"
  },
  "firm-planned-order": {
    term: msg`Firm`,
    definition: msg`A planned order a person has locked: MRP no longer changes its quantity or dates, still counts it as supply, and raises an action when it disagrees. Firm keeps the quantity and due date shown; Unfirm gives it back to MRP.`,
    href: "/docs/reference/planning#firm-unfirm-and-edit"
  },
  "convert-planned-order": {
    term: msg`Convert`,
    definition: msg`Turn planned orders into documents: ordering a week's Order or Make suggestion creates Planned jobs or Planned purchase order lines and marks that week's planned orders Converted, one per job or line created. Not the same as Release, which moves a Planned job or purchase order to its next status.`,
    href: "/docs/reference/planning#ordering-converts-planned-orders"
  },
  "delivery-date-check": {
    term: msg`Delivery Date Check`,
    definition: msg`Warns when a sales order line's promised date can't be met, and suggests the earliest date that can.`,
    href: "/docs/reference/sales-orders#delivery-date-check"
  },
  "planning-action": {
    term: msg`Planning action`,
    definition: msg`A suggestion MRP writes after each run: Order or Make new supply; Expedite, Defer, Increase, Decrease or Cancel an open purchase order line, job or planned order; Overdue for an open order that is late and still needed; Release a planned document; Transfer or Borrow stock between owners. Apply it from the planning page, dismiss it, or assign it.`,
    href: "/docs/reference/planning#planning-actions"
  },
  "reschedule-tolerance": {
    term: msg`Reschedule tolerance`,
    definition: msg`How many days an existing order's date may be off from when it is needed before MRP suggests moving it (an Expedite or a Defer). Smaller differences are left alone. The default is 7 days; 0 suggests a move for any difference.`,
    href: "/docs/reference/planning#reschedule-tolerance"
  },
  "pull-in-limit": {
    term: msg`Pull-in limit`,
    definition: msg`How many days earlier MRP may move an existing order to cover a need. Further than that, MRP plans a new order and matches the existing one to later needs, unless no new order could arrive sooner. The default is 14 days; leave empty for no limit.`,
    href: "/docs/reference/planning#pull-in-limit"
  },
  "responsible-employee": {
    term: msg`Responsible employee`,
    definition: msg`The person a planning action is assigned to: the item's owner at that location, else the item group's, else the location's, else the company default.`,
    href: "/docs/reference/planning#planning-ownership"
  },
  "forecast-consumption": {
    term: msg`Forecast consumption`,
    definition: msg`Real orders use up the demand forecast for their own week first, then earlier and later weeks within the company's window, so forecast and actual demand are never both planned for the same units.`,
    href: "/docs/reference/forecast"
  },

  // ── Items: Supersession (ItemSupersessionForm) ──────────────────────────
  supersession: {
    term: msg`Supersession`,
    definition: msg`Phasing out an item in favor of a successor part, so planning redirects the old item's demand — times a conversion factor — to the new one.`
  },
  "supersession-mode": {
    term: msg`Supersession Mode`,
    definition: msg`Controls how planning handles a discontinued item: Consume First exhausts on-hand before switching to the successor, Prefer New redirects new demand to the successor once it is effective, Stock Only redirects new demand and keeps a minimum service reserve of the old item, and No Stock drops the item from planning entirely.`,
    aliases: ["phase-out", "spares-only", "obsolete"]
  },
  "change-order-change-type": {
    term: msg`Change Type`,
    definition: msg`What kind of change this is: Version updates how the part is made, Revision revises its details and documents, Replacement Part swaps in a new part number that supersedes the old one, and New Part introduces a net-new part with no predecessor.`,
    aliases: ["version", "revision", "replacement-part", "new-part"]
  },

  // ── Items: Pick method / shelf life (PickMethodForm) ────────────────────
  "item-default-storage-unit": {
    term: msg`Default Storage Unit`,
    definition: msg`Where new stock of this item lands by default on receipt; per-line storage selections on a receipt override it.`
  },
  "item-pick-order": {
    term: msg`Pick Order`,
    definition: msg`The default order picking uses to offer tracked entities: FEFO (earliest-expiry first), FIFO (oldest first), or LIFO (newest first).`
  },
  "item-shelf-life-days": {
    term: msg`Shelf Life (Days)`,
    definition: msg`How many days a serial or batch of this item stays usable after its start event; the shelf-life policy decides what happens past this date.`
  },
  "item-shelf-life-start-process": {
    term: msg`Shelf Life Start Process`,
    definition: msg`Which manufacturing event starts the shelf-life clock — for example, fill, seal, or final QC.`
  },
  "item-shelf-life-start-timing": {
    term: msg`Start Expiration`,
    definition: msg`Whether the clock starts when the chosen process begins or when it completes.`
  },
  "item-calculate-from-bom": {
    term: msg`Calculate from BOM`,
    definition: msg`Derive this item's shelf life from the shortest shelf life of its components, ignoring the Days field above.`
  },

  // ── People (Departments / Attributes) ───────────────────────────────────
  "department-parent": {
    term: msg`Parent Department`,
    definition: msg`The department this one rolls up under for reporting and headcount hierarchies; leave empty for a top-level department.`
  },
  "attribute-category-public": {
    term: msg`Public`,
    definition: msg`When on, attributes in this category show up on a person's public profile; otherwise they're visible to admins only.`
  },
  "attribute-data-type": {
    term: msg`Data Type`,
    definition: msg`The kind of value this attribute accepts (text, number, date, boolean, list); locked after the attribute has any recorded values.`
  },
  "attribute-list-options": {
    term: msg`List Options`,
    definition: msg`The allowed values for a list-type attribute; users pick from these rather than free-typing.`
  },
  "attribute-self-managed": {
    term: msg`Self Managed`,
    definition: msg`When on, employees can edit this attribute's value on their own profile; otherwise only admins can.`
  },

  // ── Quality: Calibration (GaugeCalibrationRecordForm) ───────────────────
  "calibration-requires-action": {
    term: msg`Requires Action`,
    definition: msg`Recorded that follow-up is needed after this calibration; surfaces this gauge on the open-actions queue.`
  },
  "calibration-requires-adjustment": {
    term: msg`Requires Adjustment`,
    definition: msg`Recorded that the gauge was adjusted during this calibration; affects how the calibration interval recalculates.`
  },
  "calibration-requires-repair": {
    term: msg`Requires Repair`,
    definition: msg`Recorded on a calibration that the gauge needs repair before its readings can be trusted.`
  },
  "calibration-measurement-standard": {
    term: msg`Measurement Standard`,
    definition: msg`The traceable reference (e.g. NIST standard, master gauge serial) the calibration values were compared against.`
  },

  // ── Quality: Documents (QualityDocumentForm) ────────────────────────────
  "quality-document-version": {
    term: msg`Version`,
    definition: msg`The version stamp for this document; new versions create a copy that supersedes the previous one without deleting it.`
  },

  // ── Quality: Gauge (GaugeForm) ──────────────────────────────────────────
  "gauge-role": {
    term: msg`Role`,
    definition: msg`How this gauge is used — Standard (regular checks) or Master (calibrates other gauges).`
  },
  "gauge-last-calibration-date": {
    term: msg`Last Calibration Date`,
    definition: msg`When this gauge was last successfully calibrated; the next-calibration date recomputes from this value plus the interval.`
  },
  "gauge-next-calibration-date": {
    term: msg`Next Calibration Date`,
    definition: msg`When this gauge becomes due for calibration; once past due it reads Out-of-Calibration.`
  },
  "gauge-calibration-interval-months": {
    term: msg`Calibration Interval (Months)`,
    definition: msg`How often this gauge must be recalibrated; combined with Last Calibration Date to recompute Next Calibration Date automatically.`
  },

  // ── Quality: Inbound inspection (InboundInspectionForm) ─────────────────
  "inbound-inspection-disposition": {
    term: msg`Disposition`,
    definition: msg`Whether this lot/serial passes inspection (Pass) or fails (Fail); a Fail blocks the stock from being received into available inventory.`
  },

  // ── Quality: Inspection document (InspectionDocumentForm) ───────────────
  "inspection-document-name": {
    term: msg`Inspection Name`,
    definition: msg`What this inspection plan is called (e.g. R1234 Receipt); it is how the plan is picked for a part's receipt or an inspection operation.`
  },

  // ── Quality: Issue (IssueForm + IssueProperties) ────────────────────────
  "issue-issue-type": {
    term: msg`Issue Type`,
    definition: msg`The category of this issue (e.g. Customer Complaint, Audit Finding, Production Defect); drives which workflow template applies.`
  },
  "issue-workflow": {
    term: msg`Workflow`,
    definition: msg`The preset bundle of tasks and approval requirements applied to this issue; overrides the issue type's default workflow when set.`
  },
  "issue-required-actions": {
    term: msg`Required Actions`,
    definition: msg`Tasks that must be completed before this issue can be closed; selecting actions here adds them on top of whatever the workflow specifies.`
  },
  "issue-approval-requirements": {
    term: msg`Approval Requirements`,
    definition: msg`Sign-offs that must be recorded before this issue can be closed; in addition to any required by the workflow.`
  },
  "issue-source": {
    term: msg`Source`,
    definition: msg`Where this issue was raised from — internal QA, customer complaint, supplier audit, etc.; used for reporting, doesn't gate workflow.`
  },

  // ── Quality: Issue workflow (IssueWorkflowForm) ─────────────────────────
  "issue-workflow-issue-template": {
    term: msg`Issue Template`,
    definition: msg`A pre-written description inserted into every issue that uses this workflow; placeholders like {itemId} and {location} are substituted at creation.`
  },
  "issue-workflow-required-actions": {
    term: msg`Required Actions`,
    definition: msg`The ordered list of tasks issues using this workflow must complete; the order here is the order they appear on the issue.`
  },
  "issue-workflow-approval-requirements": {
    term: msg`Approval Requirements`,
    definition: msg`The sign-offs every issue using this workflow needs before it can be closed.`
  },

  // ── Quality: Risk register (RiskRegisterForm) ───────────────────────────
  "risk-register-type": {
    term: msg`Type`,
    definition: msg`The category of risk (operational, strategic, financial, compliance, etc.); drives which reports the risk rolls into.`
  },
  "risk-register-severity": {
    term: msg`Severity`,
    definition: msg`The impact rating if the risk is realized (1 = negligible to 5 = catastrophic); paired with Likelihood to compute the risk score.`
  },
  "risk-register-likelihood": {
    term: msg`Likelihood`,
    definition: msg`The probability rating that the risk occurs (1 = rare to 5 = almost certain); paired with Severity to compute the risk score.`
  },

  // ── Quality: Sampling plan (SamplingPlanForm) ───────────────────────────
  "sampling-plan-type": {
    term: msg`Plan Type`,
    definition: msg`How the sample size is decided — Inspect All, Inspect First N, Percentage of Lot, or AQL (Z1.4 / ISO 2859-1). Each mode reveals its own parameter fields below.`
  },
  "sampling-plan-sample-size": {
    term: msg`Sample Size`,
    definition: msg`The fixed number of units to inspect from the front of each lot, regardless of lot size.`
  },
  "sampling-plan-percentage": {
    term: msg`Percentage of Lot`,
    definition: msg`The fraction of each lot to inspect; the actual count is computed from lot size at the time of inspection.`
  },
  "sampling-plan-aql": {
    term: msg`AQL`,
    definition: msg`Acceptable Quality Level — the highest defect rate that's still considered passable under the Z1.4 / ISO 2859-1 tables.`
  },
  "sampling-plan-inspection-level": {
    term: msg`Inspection Level`,
    definition: msg`Z1.4 inspection level (I / II / III); higher levels mean larger sample sizes for the same lot.`
  },
  "sampling-plan-severity": {
    term: msg`Severity`,
    definition: msg`Z1.4 severity (Normal / Tightened / Reduced); switches by rule based on recent lot-acceptance history.`
  },

  // ── Production: Jobs (JobForm, JobMaterialForm) ─────────────────────────
  "job-estimated-scrap-quantity": {
    term: msg`Estimated Scrap Quantity`,
    definition: msg`The number of extra units to build to compensate for expected scrap; planning sums this with the order quantity when reserving materials.`
  },
  "job-deadline-type": {
    term: msg`Deadline Type`,
    definition: msg`How the job ranks when the scheduler hands out capacity — ASAP claims first, then Hard Deadline, Soft Deadline, and No Deadline last. A ranking signal only; no deadline type blocks or gates placement.`,
    href: "/docs/reference/scheduling#placement-against-real-capacity"
  },
  "job-due-date": {
    term: msg`Due Date (job)`,
    definition: msg`The date a job's quantity is needed — the yardstick lateness is measured against, and (with Deadline Type) the order jobs claim capacity in. Not a placement anchor; a job with no due date still schedules.`
  },
  "job-priority": {
    term: msg`Job Priority`,
    definition: msg`The job's position in its location's schedule queue — a fractional number Carbon computes from the due date and deadline type, not a Low/High rating.`
  },
  "job-sales-order-line": {
    term: msg`Sales Order Line (job)`,
    definition: msg`The sales order line this job was created to supply, tying the job to the customer demand behind it.`
  },
  "job-bulk-total-quantity": {
    term: msg`Total Quantity`,
    definition: msg`The total to make across all jobs created in this bulk batch; combined with Quantity Per Job to decide how many jobs to create.`
  },
  "job-bulk-quantity-per-job": {
    term: msg`Quantity Per Job`,
    definition: msg`How many units each individual job in the bulk batch builds; the last job's quantity may be smaller if Total Quantity doesn't divide evenly.`
  },
  "job-bulk-scrap-quantity-per-job": {
    term: msg`Scrap Quantity Per Job`,
    definition: msg`Estimated scrap quantity applied to every job in the bulk batch.`
  },
  "job-bulk-due-date-first": {
    term: msg`Due Date of First Job`,
    definition: msg`Due date of the earliest job in the bulk batch; later jobs space evenly between this date and Due Date of Last Job.`
  },
  "job-bulk-due-date-last": {
    term: msg`Due Date of Last Job`,
    definition: msg`Due date of the final job in the bulk batch; combined with Due Date of First Job to space the jobs evenly.`
  },
  "job-material-quantity-per-parent": {
    term: msg`Quantity per Parent`,
    definition: msg`How many of this material it takes to build one of the job's parent item; multiplied by job quantity to size the consumption.`
  },

  // ── Production: Events / Quantities (ProductionEventForm, ProductionQuantityForm) ──
  "production-event-type": {
    term: msg`Event Type`,
    definition: msg`What this time entry counts as — Labor (operator time), Machine (run time), or Setup (changeover time); each rolls up under a different rate.`
  },
  "production-quantity-type": {
    term: msg`Quantity Type`,
    definition: msg`What kind of output this entry records — Production (good units), Scrap (unrecoverable), or Rework (sent back for correction); reveals Scrap Reason when Scrap.`
  },
  "production-quantity-scrap-reason": {
    term: msg`Scrap Reason`,
    definition: msg`The catalog reason that explains this scrap; rolls up into scrap reports keyed by reason rather than by quantity.`
  },

  // ── Production: Procedures (ProcedureForm) ──────────────────────────────
  "procedure-version": {
    term: msg`Version`,
    definition: msg`The version stamp for this procedure; new versions create a copy that supersedes the previous one without deleting it.`
  },
  "procedure-status": {
    term: msg`Status`,
    definition: msg`Draft is editable; Active is in use and requires a new version to change; Archived is retired.`
  },

  // ── Purchasing: Supplier (SupplierForm, SupplierPaymentForm, SupplierShippingForm) ──
  "supplier-status": {
    term: msg`Supplier Status`,
    definition: msg`The lifecycle state of this supplier — Active, Inactive, Pending Approval, etc.; only Active suppliers appear in PO / quote selectors.`
  },
  "supplier-stage": {
    term: msg`Supplier Stage`,
    definition: msg`Where this supplier is in your onboarding, such as Prospect or Qualified. Your company manages this list; it does not affect approvals or which suppliers you can use.`
  },
  "supplier-type-field": {
    term: msg`Supplier Type`,
    definition: msg`The category this supplier belongs to (raw-material, services, contract-manufacturer); drives default GL accounts and reporting groupings.`
  },
  "supplier-account-manager": {
    term: msg`Account Manager`,
    definition: msg`The Carbon user responsible for this supplier relationship; emails and reminders about this supplier route to them.`
  },
  "invoice-supplier": {
    term: msg`Invoice Supplier`,
    definition: msg`The legal entity to bill, when different from the supplier who delivers the goods — for parent / subsidiary or factoring arrangements.`
  },
  "supplier-payment-term": {
    term: msg`Payment Term`,
    definition: msg`How many days from invoice date this supplier expects payment; drives the default due date on bills.`
  },
  "shipping-supplier": {
    term: msg`Shipping Supplier`,
    definition: msg`The carrier that delivers goods from this supplier, when different from the supplier itself (e.g. supplier sells, FedEx ships).`
  },
  "supplier-incoterm": {
    term: msg`Incoterm`,
    definition: msg`The Incoterm rule (FOB, DAP, EXW, CIF, …) that governs who pays freight, who bears risk, and where the transfer of title occurs on shipments from this supplier.`
  },

  // ── Shared: Tax fields (Supplier/CustomerTaxForm) ───────────────────────
  "vat-number": {
    term: msg`VAT Number`,
    definition: msg`Value-added-tax registration number; required on EU invoices for reverse-charge or zero-rated supplies.`
  },
  eori: {
    term: msg`EORI`,
    definition: msg`Economic Operators Registration and Identification number; required for goods crossing customs borders in the EU / UK.`
  },
  "tax-exempt": {
    term: msg`Tax Exempt`,
    definition: msg`When on, this party's invoices skip tax calculation; the party is responsible for keeping the exemption certificate current.`
  },

  // ── Shared: ArrayNumeric quantity-break inputs ──────────────────────────
  "quantity-breaks": {
    term: msg`Quantity Breaks`,
    definition: msg`The quantity breakpoints this line is priced at; each column carries its own per-unit price for buyer–supplier negotiation and for converting to downstream documents.`
  },

  // ── Purchasing: Supplier process (SupplierProcessForm) ──────────────────
  "supplier-process-minimum-cost": {
    term: msg`Minimum Cost`,
    definition: msg`The lowest amount this supplier will charge for this process, regardless of quantity; jobs below the breakeven volume still cost at least this much.`
  },
  "supplier-process-lead-time": {
    term: msg`Standard Lead Time`,
    definition: msg`The typical number of days between sending work to this supplier for this process and getting it back; planning offsets demand by this much when picking a supplier.`
  },

  // ── Purchasing: Purchasing RFQ (PurchasingRFQForm) ──────────────────────
  "purchasing-rfq-suppliers": {
    term: msg`Suppliers`,
    definition: msg`The suppliers receiving this RFQ; each gets its own line on the RFQ that they respond to with their own pricing.`
  },
  "purchasing-rfq-due-date": {
    term: msg`Due Date`,
    definition: msg`When supplier responses are expected back; suppliers see this date on the RFQ portal and Carbon stops accepting late responses after it (configurable).`
  },
  "purchasing-rfq-buyer": {
    term: msg`Buyer`,
    definition: msg`The Carbon user who owns this RFQ; supplier responses and reminders route to them.`
  },

  // ── Purchasing: Supplier quote (SupplierQuoteForm) ──────────────────────
  "supplier-quote-ref-number": {
    term: msg`Supplier Ref. Number`,
    definition: msg`The supplier's own quote / proposal number; recorded for traceability on the PO that converts from this quote.`
  },
  "supplier-quote-expiration-date": {
    term: msg`Expiration Date`,
    definition: msg`When the supplier's pricing stops being honored; converting this quote to a PO after this date may need re-quoting.`
  },
  "supplier-quote-type": {
    term: msg`Quote Type`,
    definition: msg`What kind of quote this is — standard supplier quote, blanket-agreement priced quote, or contract-manufacturing quote; drives the PO line layout when converted.`
  },

  // ── Purchasing: Purchase order header (PurchaseOrderForm) ───────────────
  "purchase-order-supplier-order-number": {
    term: msg`Supplier Order Number`,
    definition: msg`The supplier's own reference for this order (their SO number on their system); recorded for audit and surfaced on the receipt.`
  },
  "purchase-order-delivery-location": {
    term: msg`Delivery Location`,
    definition: msg`Where goods on this PO are shipped to by default; per-line delivery locations on the PO override this for drop-ship and split-delivery scenarios.`
  },
  "purchase-order-type": {
    term: msg`Purchase Order Type`,
    definition: msg`What kind of PO this is — standard goods, services, outside-processing, or blanket agreement; drives the line layout and the GL posting rules.`
  },

  // ── Purchasing: Purchase order line (PurchaseOrderLineForm) ─────────────
  "purchase-order-line-outside-processing-job": {
    term: msg`Job`,
    definition: msg`The job whose operation this outside-processing line covers; the line's receipt closes the operation against this job.`
  },
  "purchase-order-line-outside-processing-operation": {
    term: msg`Operation`,
    definition: msg`The specific operation on the job above that this PO line is purchasing; only operations marked outside-processing are selectable.`
  },
  "purchase-order-line-required-date": {
    term: msg`Required Date`,
    definition: msg`When the buyer needs this line's goods on the dock. A new line starts on the order's Receipt Requested Date; planning uses this date for stock-availability and outside-processing scheduling.`
  },
  "purchase-order-line-delivery-location": {
    term: msg`Delivery Location`,
    definition: msg`Per-line override of the PO header's Delivery Location; used for split deliveries to multiple warehouses or drop-shipments.`
  },
  "purchase-order-line-storage-unit": {
    term: msg`Storage Unit`,
    definition: msg`Where this line's goods land in stock on receipt; if blank, receipts use the item's Default Storage Unit.`
  },
  "purchase-order-line-shipping": {
    term: msg`Shipping`,
    definition: msg`Freight charged by this supplier for this line, when it itemizes shipping rather than rolling it into unit price.`
  },
  "purchase-order-line-fixed-asset": {
    term: msg`Fixed Asset`,
    definition: msg`The fixed-asset record this purchase capitalizes against; the line's receipt creates the asset entry rather than an inventory entry.`
  },
  "purchase-indirect-gl-account": {
    term: msg`GL Account`,
    definition: msg`The expense account this indirect-spend line posts to; required because indirect lines don't have an item ledger entry to derive the account from.`
  },

  // ── Purchasing: PO delivery (PurchaseOrderDeliveryForm) ─────────────────
  "purchase-order-delivery-requested-date": {
    term: msg`Receipt Requested Date`,
    definition: msg`When the buyer asked for the goods; the supplier may promise something else on Receipt Promised Date and post something else again on Delivery Date.`
  },
  "purchase-order-delivery-promised-date": {
    term: msg`Receipt Promised Date`,
    definition: msg`When the supplier committed to deliver; planning uses this date for the inbound-stock arrival projection.`
  },
  "purchase-order-delivery-shipped-date": {
    term: msg`Shipped Date`,
    definition: msg`When the supplier sent the goods. You can edit this on the Shipping card after the purchase order is finalized.`
  },
  "purchase-order-delivery-expected-receipt-date": {
    term: msg`Expected Receipt Date`,
    definition: msg`When you expect the goods to arrive, based on how they shipped. It is for your reference and does not change planning, which uses the promised date.`
  },
  "purchase-order-delivery-actual-date": {
    term: msg`Delivery Date`,
    definition: msg`When the goods actually arrived; recorded on the receipt and used for supplier on-time-delivery scoring.`
  },

  // ── Sales: Customer (CustomerForm, CustomerPaymentForm, CustomerShippingForm, CustomerPortalForm) ──
  "customer-portal-customer": {
    term: msg`Customer`,
    definition: msg`The customer whose orders this portal link shows. The link has no sign-in, so anyone who has it can see them.`
  },
  "customer-status": {
    term: msg`Customer Status`,
    definition: msg`The lifecycle state of this customer — Active, Prospect, Inactive, etc.; only Active customers appear in sales-order selectors.`
  },
  "customer-type-field": {
    term: msg`Customer Type`,
    definition: msg`The category this customer belongs to (OEM, distributor, end-user, internal); drives default pricing rules and GL accounts.`
  },
  "customer-account-manager": {
    term: msg`Account Manager`,
    definition: msg`The Carbon user responsible for this customer relationship; emails and reminders about this customer route to them.`
  },
  "customer-default-tax-percent": {
    term: msg`Tax Percent`,
    definition: msg`The rate this customer's document lines take when no tax code applies to them. Once the company has a tax code, assign one to the customer instead.`
  },
  "invoice-customer": {
    term: msg`Invoice Customer`,
    definition: msg`The legal entity to bill, when different from the customer who receives the goods — for parent / subsidiary or third-party billing arrangements.`
  },
  "customer-payment-term": {
    term: msg`Payment Term`,
    definition: msg`How many days from invoice date this customer is given to pay; drives the default due date on customer invoices.`
  },
  "shipping-customer": {
    term: msg`Shipping Customer`,
    definition: msg`The customer that goods are delivered to, when different from the customer being invoiced (e.g. invoice to HQ, ship to branch).`
  },
  "customer-incoterm": {
    term: msg`Incoterm`,
    definition: msg`The Incoterm rule (FOB, DAP, EXW, CIF, …) that governs who pays freight, who bears risk, and where the transfer of title occurs on shipments to this customer.`
  },

  // ── Sales: Shared document reference (RFQ / Quote / Order) ──────────────
  "customer-document-reference": {
    term: msg`Customer Reference`,
    definition: msg`The customer's own reference for this document — typically their RFQ or PO number on their system; surfaced on the printable output and carried forward into any document this one converts into.`
  },

  // ── Sales: Pricing (PriceOverrideForm, PricingRuleForm) ─────────────────
  "price-override-price-breaks": {
    term: msg`Price Breaks`,
    definition: msg`Quantity-based pricing tiers for this override; the unit price applied is the row with the largest minimum quantity that the order line satisfies.`
  },
  "price-override-active": {
    term: msg`Active`,
    definition: msg`When on, this price override applies to matching orders; turning off without deleting preserves the history for audit.`
  },
  "price-override-apply-rules-on-top": {
    term: msg`Apply Rules On Top`,
    definition: msg`When on, pricing rules (volume discounts, promotions) still apply on top of this override; when off, this override is the final price.`
  },
  "pricing-rule-type": {
    term: msg`Rule Type`,
    definition: msg`The kind of adjustment this rule applies — discount, surcharge, or fixed override; combined with Amount Type to compute the actual delta on each line.`
  },
  "pricing-rule-amount-type": {
    term: msg`Amount Type`,
    definition: msg`Whether Amount is interpreted as a percentage of the line price or as a fixed currency amount.`
  },
  "pricing-rule-quantity-range": {
    term: msg`Quantity Range`,
    definition: msg`The quantity range over which this rule applies; orders outside the range fall through to the next rule.`
  },
  "pricing-rule-priority": {
    term: msg`Priority`,
    definition: msg`Order rules are evaluated in — for discounts only the highest-priority match applies (no stacking); markups all apply and compound in priority order.`
  },

  // ── Sales: Quote header & shipment (QuoteForm, QuoteShipmentForm) ───────
  "quote-fulfillment-location": {
    term: msg`Fulfillment Location`,
    definition: msg`The location this quote will fulfill from if it converts to an order; used by planning to project supply at the right warehouse.`
  },
  "quote-expiration-date": {
    term: msg`Expiration Date`,
    definition: msg`The date past which this quote's pricing is no longer honored; converting to an order after this date may require re-quoting.`
  },
  "quote-shipment-from-location": {
    term: msg`Ship-From Location`,
    definition: msg`The warehouse goods on this quote will ship from; the customer's Shipping Location is where they'll arrive.`
  },
  "quote-shipment-receipt-requested-date": {
    term: msg`Receipt Requested Date`,
    definition: msg`When the customer asked to receive the goods; the quote commits to this date if the customer accepts.`
  },

  // ── Sales: Quote line (QuoteLineForm) ───────────────────────────────────
  "quote-line-status": {
    term: msg`Status`,
    definition: msg`The state of this quote line — Draft, No Quote, Complete; No Quote reveals the Reason field and excludes the line from the quote total.`
  },
  "quote-line-no-quote-reason": {
    term: msg`No Quote Reason`,
    definition: msg`Why this line is being declined; surfaced on the printable quote and recorded for win-loss reporting.`
  },

  // ── Sales: Sales order header (SalesOrderForm) ──────────────────────────
  "sales-order-requested-date": {
    term: msg`Requested Date`,
    definition: msg`When the customer asked for delivery; the order commits to Promised Date, which may differ.`
  },
  "sales-order-promised-date": {
    term: msg`Promised Date`,
    definition: msg`When you committed to deliver; planning treats this as the demand-due-date for fulfillment.`
  },
  "sales-order-fulfillment-location": {
    term: msg`Fulfillment Location`,
    definition: msg`The location this order will fulfill from; per-line locations override this when set.`
  },

  // ── Sales: Sales order line (SalesOrderLineForm) ────────────────────────
  "sales-order-line-unit-price": {
    term: msg`Unit Price`,
    definition: msg`The negotiated price per unit on this line; the inline trace icon shows which pricing rule or override produced it.`
  },
  "sales-order-line-promised-date": {
    term: msg`Promised Date`,
    definition: msg`When this specific line is promised to ship; per-line override of the order header's Promised Date for split shipments.`
  },
  "sales-order-line-fulfillment-location": {
    term: msg`Fulfillment Location`,
    definition: msg`Per-line override of the order header's fulfillment Location; used for split shipments and drop-ships.`
  },
  "sales-order-line-storage-unit": {
    term: msg`Storage Unit`,
    definition: msg`The storage bin this line picks from; if blank, picking uses the item's Default Storage Unit.`
  },
  "sales-order-line-shipping": {
    term: msg`Shipping Cost`,
    definition: msg`Freight billed to the customer for this line, separate from the line's unit price.`
  },
  "sales-order-line-add-on-cost": {
    term: msg`Add-On Cost`,
    definition: msg`A taxable surcharge (handling, setup, fuel) added to the line; rolls into the tax base.`
  },
  "sales-order-line-non-taxable-add-on-cost": {
    term: msg`Non-Taxable Add-On Cost`,
    definition: msg`A non-taxable surcharge (e.g. recoverable expenses like permit fees) added to the line; excluded from the tax base.`
  },
  "sales-order-line-asset": {
    term: msg`Asset`,
    definition: msg`The fixed-asset record this sale disposes; the line's shipment posts the asset's net-book-value disposal entry rather than COGS.`
  },

  // ── Sales: Sales order shipment (SalesOrderShipmentForm) ────────────────
  "sales-order-shipment-from-location": {
    term: msg`Ship-From Location`,
    definition: msg`The warehouse goods on this order will ship from; the customer's Shipping Location is where they'll arrive.`
  },
  "sales-order-shipment-receipt-requested-date": {
    term: msg`Receipt Requested Date`,
    definition: msg`When the customer asked to receive the goods.`
  },
  "sales-order-shipment-receipt-promised-date": {
    term: msg`Receipt Promised Date`,
    definition: msg`When Carbon committed to having the goods arrive; combined with the shipping method's transit days, this drives Ship Date back-calc.`
  },
  "sales-order-shipment-date": {
    term: msg`Shipment Date`,
    definition: msg`The date the goods actually leave the warehouse; recorded on the shipment posting and used for on-time-shipping scoring.`
  },

  // ── Sales: Sales RFQ (SalesRFQForm) ─────────────────────────────────────
  "rfq-date": {
    term: msg`RFQ Date`,
    definition: msg`When the customer submitted this RFQ; the response clock starts from this date.`
  },
  "rfq-receiving-location": {
    term: msg`Receiving Location`,
    definition: msg`The location this RFQ would fulfill from if it converts to a quote and then an order.`
  },
  "sales-rfq-expiration-date": {
    term: msg`Expiration Date`,
    definition: msg`When the customer's request stops being current; past this date the RFQ is auto-closed and won't accept quote responses unless re-opened.`
  },

  // ── Resources: Failure modes (FailureModeForm) ──────────────────────────
  "failure-mode-type": {
    term: msg`Type`,
    definition: msg`What category of failure this is — Mechanical, Electrical, Software, Operator, Material, etc.; rolls up into the failure-mode pareto report so the category breakdown is meaningful.`
  },

  // ── Resources: Locations (LocationForm) ─────────────────────────────────
  "location-timezone": {
    term: msg`Timezone`,
    definition: msg`The local timezone this location reports time in; schedules, timecards, and shift hours at this location are interpreted in this zone regardless of the user's browser locale.`
  },

  // ── Resources: Contractors (ContractorForm) ─────────────────────────────
  "contractor-hours-per-week": {
    term: msg`Hours per Week`,
    definition: msg`The contractor's expected weekly availability, for reference. The scheduler does not book contractors on operations.`
  },

  // ── Resources: Processes (ProcessForm) ──────────────────────────────────
  "process-type": {
    term: msg`Process Type`,
    definition: msg`Whether this process runs on internal work centers (Process, Assembly, or Inspection) or at outside suppliers (Outside Processing); reveals different downstream fields, changes how planning routes work for this process, and defaults the operation type on new operations.`
  },
  "process-default-unit": {
    term: msg`Default Unit`,
    definition: msg`The standard factor used to measure this process — hours, minutes, pieces, square feet — when its operations are estimated and costed.`
  },
  "process-suppliers": {
    term: msg`Suppliers`,
    definition: msg`The outside suppliers that perform this process; each gets a row of pricing and lead-time inputs on the supplier process form.`
  },
  "process-complete-all-on-scan": {
    term: msg`Complete all quantities on kanban complete scan`,
    definition: msg`When on, scanning this process's operation barcode reports all remaining open quantity as complete in one action; turn off when operators routinely report partials.`
  },
  "batch-type": {
    term: msg`Batch type`,
    definition: msg`How a batchable process runs its grouped work: Sequential runs parts one after another on one machine (a saw or laser table), while Simultaneous runs them together in a single load (a furnace, oven, or plating bath).`
  },

  // ── Resources: Work centers (WorkCenterForm) ────────────────────────────
  "work-center-processes": {
    term: msg`Processes`,
    definition: msg`The processes this work center can run; appears in process-pickers when scheduling operations, and limits which jobs can route through this work center.`
  },
  "work-center-labor-rate": {
    term: msg`Labor Rate (Hourly)`,
    definition: msg`The hourly cost of operator labor on this work center; combined with logged labor hours to charge labor cost into a job's WIP.`
  },
  "work-center-machine-rate": {
    term: msg`Machine Rate (Hourly)`,
    definition: msg`The hourly cost of running the machinery on this work center; combined with logged machine hours to charge machine cost into a job's WIP.`
  },
  "work-center-overhead-rate": {
    term: msg`Overhead Rate (Hourly)`,
    definition: msg`The hourly indirect-cost burden applied to this work center; the difference between labor + machine and the full quoting rate is what overhead absorbs.`
  },
  "work-center-default-unit": {
    term: msg`Default Unit`,
    definition: msg`The standard factor (hours, minutes, pieces) operations on this work center are measured in by default; per-operation overrides win when set.`
  },

  // ── Resources: Maintenance dispatch (MaintenanceDispatchForm) ───────────
  "maintenance-dispatch-source": {
    term: msg`Source`,
    definition: msg`Where this maintenance request originated — operator-reported, scheduled, condition-monitoring trigger, post-job inspection; drives the source breakdown in maintenance reports.`
  },
  "maintenance-dispatch-severity": {
    term: msg`Severity`,
    definition: msg`How urgent this dispatch is — Low / Medium / High / Critical; combined with Priority and OEE Impact to decide schedule slot.`
  },
  "maintenance-dispatch-oee-impact": {
    term: msg`OEE Impact`,
    definition: msg`Whether this work blocks production (Down), degrades it (Impact), is on a planned downtime window (Planned), or has no production impact (No Impact); informs scheduling and customer-facing downtime communication.`
  },
  "maintenance-dispatch-suspected-failure-mode": {
    term: msg`Suspected Failure Mode`,
    definition: msg`The most likely failure mode the requester suspects; the technician confirms or replaces this on close-out, and the difference between suspected and actual feeds reliability reports.`
  },

  // ── Resources: Maintenance schedule (MaintenanceScheduleForm) ───────────
  "maintenance-schedule-frequency": {
    term: msg`Frequency`,
    definition: msg`How often this maintenance recurs — Daily, Weekly, Monthly, On Cycle Count; Daily reveals the day-of-week selector, the others use simpler interval math.`
  },
  "maintenance-schedule-estimated-duration": {
    term: msg`Estimated Duration (minutes)`,
    definition: msg`How long one execution of this schedule typically takes; scheduling blocks the work center for this many minutes on each scheduled instance.`
  },
  "maintenance-schedule-procedure": {
    term: msg`Procedure`,
    definition: msg`The procedure technicians follow when this maintenance is performed; replacing it after schedules have already been generated only affects future instances.`
  },

  // ── Users: Groups (GroupsForm) ──────────────────────────────────────────
  "group-members": {
    term: msg`Group Members`,
    definition: msg`The users in this group; group-scoped permissions and notifications apply to each member, and users may belong to multiple groups (effective permissions are the union).`
  },

  // ── Users: Employee types (EmployeeTypeForm) ────────────────────────────
  "employee-type-default-permissions": {
    term: msg`Access`,
    definition: msg`The level this employee type gives on each module; everyone with the type has it, except where a personal override replaces it, and a change applies to them on their next request.`,
    href: "/docs/reference/permissions#employee-types"
  },
  "access-level": {
    term: msg`Access level`,
    definition: msg`One of None, View, Create, Edit or Full on a module; each level includes the ones before it, and Full adds deleting records.`,
    href: "/docs/reference/permissions#levels"
  },

  // ── Users: Employee permissions (EmployeePermissionsForm) ───────────────
  "employee-permissions-employee-type-override": {
    term: msg`Employee Type`,
    definition: msg`Switching the type changes the levels this person inherits on every module; their personal overrides stay.`
  },

  // ── Users: Bulk permissions (BulkEditPermissionsForm) ───────────────────
  "bulk-permissions-update-type": {
    term: msg`Type of Permission Update`,
    definition: msg`Add raises each chosen module to at least the level you set and never lowers one; Update sets it exactly. Modules left at No change keep what each person has.`
  },

  // ── Users: Customer account (CreateCustomerModal) ───────────────────────
  "create-customer-account-customer": {
    term: msg`Customer`,
    definition: msg`The customer record this portal account links to; only contacts already on that customer can be selected as the account holder below.`
  },
  "create-customer-account-contact": {
    term: msg`Customer Contact`,
    definition: msg`The specific contact on the selected customer who will own this portal account; their email becomes the sign-in identifier.`
  },

  // ── Users: Supplier account (CreateSupplierModal) ───────────────────────
  "create-supplier-account-supplier": {
    term: msg`Supplier`,
    definition: msg`The supplier record this portal account links to; only contacts already on that supplier can be selected as the account holder below.`
  },
  "create-supplier-account-contact": {
    term: msg`Supplier Contact`,
    definition: msg`The specific contact on the selected supplier who will own this portal account; their email becomes the sign-in identifier.`
  },

  // ── Users: Create employee (CreateEmployeeModal) ────────────────────────
  "create-employee-employee-type": {
    term: msg`Employee Type`,
    definition: msg`The role this employee gets their access levels from; a later edit of the type reaches them too.`
  },
  "create-employee-location": {
    term: msg`Location`,
    definition: msg`The location this employee defaults to; drives timezone interpretation on their timecards and the default shift selectors on their job record.`
  },

  // ──────────────────────────────────────────────────────────────────────────
  // Docs sweep: concept-level terms for the newly-written reference pages.
  // Grounded against source (code wins); href points at the page that explains
  // each concept.
  // ──────────────────────────────────────────────────────────────────────────

  // ── Quality: issues / disposition / SCAR / MRB ──────────────────────────
  disposition: {
    term: msg`Disposition`,
    definition: msg`The per-item outcome recorded on a non-conformance's affected material — Pending, Return to Supplier, Rework, Scrap, or Use As Is — decided for each affected lot or serial on its own.`,
    href: "/docs/reference/issues"
  },
  mrb: {
    term: msg`Material Review Board (MRB)`,
    definition: msg`An approval requirement on a non-conformance whose reviewers (seeded Engineering and Quality) must sign off before the issue can close.`,
    href: "/docs/reference/issues"
  },
  scar: {
    term: msg`SCAR (supplier corrective action request)`,
    definition: msg`A non-conformance shared with a supplier over a login-free /share/scar link, so they can respond to the issue and update its tasks from outside Carbon.`,
    href: "/docs/reference/sharing"
  },

  // ── Quality: gauges & calibration ───────────────────────────────────────
  gauge: {
    term: msg`Gauge`,
    definition: msg`A measurement instrument (caliper, micrometer, pin gauge, CMM) tracked as a record and held to a recurring calibration schedule.`,
    href: "/docs/reference/calibration"
  },
  "master-gauge": {
    term: msg`Master gauge`,
    definition: msg`A gauge whose role is Master — the reference standard other gauges are calibrated against, rather than one used for routine checks.`,
    href: "/docs/reference/calibration#the-gauge-record"
  },
  calibration: {
    term: msg`Calibration`,
    definition: msg`A dated record proving a gauge was checked against a traceable standard; it passes unless a requires-action, -adjustment, or -repair flag is ticked, and resets the gauge's next-due date.`,
    href: "/docs/reference/calibration#recording-a-calibration"
  },

  // ── Quality: inspections & risk register ────────────────────────────────
  "inbound-inspection": {
    term: msg`Inbound inspection`,
    definition: msg`Lot-based inspection of received goods against a sampling plan; the units post On Hold at receipt and only release to Available once the lot is dispositioned as accepted.`,
    href: "/docs/reference/inspections"
  },
  "risk-register": {
    term: msg`Risk register`,
    definition: msg`The log of risks and opportunities raised against any entity, each rated by independent 1–5 severity and likelihood and driven to a resolution.`,
    href: "/docs/reference/risks"
  },

  // ── Sales: pricing rules & overrides (concept-level) ────────────────────
  "pricing-rule": {
    term: msg`Pricing rule`,
    definition: msg`A company-scoped Discount or Markup, by percentage or fixed amount, that adjusts a line's price up or down when the line matches the rule's quantity, date, item, and customer conditions.`,
    href: "/docs/reference/pricing#pricing-rules"
  },
  "price-override": {
    term: msg`Price override`,
    definition: msg`A negotiated price pinned for a specific item — by customer, customer type, or all customers — that replaces the base price outright, optionally with quantity breaks.`,
    href: "/docs/reference/pricing#price-overrides"
  },

  // ── Config: sequences, custom fields, dimensions ────────────────────────
  "numbering-sequence": {
    term: msg`Numbering sequence`,
    definition: msg`The per-company counter behind a document type's readable number, assembling the prefix, the zero-padded next value, and the suffix, and advancing as each document is created.`,
    href: "/docs/reference/sequences",
    aliases: ["sequence"]
  },
  "readable-id": {
    term: msg`Readable ID`,
    definition: msg`The human-readable document number (like J000001 or ECO-000001) minted from a sequence and stored on the record, distinct from its internal id.`,
    href: "/docs/reference/sequences"
  },
  "custom-field": {
    term: msg`Custom field`,
    definition: msg`A company-defined extra field attached to a core table (customer, part, order); it shows on the record's form, saves alongside the built-in fields, and is queryable through the API.`,
    href: "/docs/reference/custom-fields"
  },
  "reporting-dimension": {
    term: msg`Reporting dimension`,
    definition: msg`A company-defined tag axis attached to journal lines so the same accounts can be sliced by location, department, or any custom axis without multiplying the chart of accounts.`,
    href: "/docs/reference/dimensions",
    aliases: ["dimension"]
  },

  // ── Planning & scheduling ───────────────────────────────────────────────
  "demand-projection": {
    term: msg`Demand projection`,
    definition: msg`Expected future demand for a make part entered week by week before any sales order exists; planning nets it against supply and explodes the method to order components ahead.`,
    href: "/docs/reference/forecast"
  },
  "dispatch-priority": {
    term: msg`Dispatch priority`,
    definition: msg`An operation's position in its work center's queue — the order the floor picks work up. The engine numbers it from placement order (earliest projected start first); reordering cards on the Work Centers board overrides it without changing dates.`,
    href: "/docs/reference/scheduling#placement-against-real-capacity"
  },
  "capacity-reservation": {
    term: msg`Capacity reservation`,
    definition: msg`A stored booking of a work center or operator for one operation's placed time span — the materialized output of a scheduling run, and what the Forecast draws.`,
    href: "/docs/reference/scheduling#the-forecast-explains-the-schedule"
  },
  "need-by-date": {
    term: msg`Need-by target`,
    definition: msg`The backward-computed date an operation must finish by to keep its job on time, written to the operation's due date. A stable target for measuring progress — never a constraint on placement.`,
    href: "/docs/reference/scheduling#two-dates-on-every-operation"
  },

  // ── Shop floor: MES, kanban, picking, lineside ──────────────────────────
  mes: {
    term: msg`MES`,
    definition: msg`Carbon's shop-floor app where operators run operations, report quantities, issue material, and log time against released jobs in real time.`,
    href: "/docs/reference/mes"
  },
  kanban: {
    term: msg`Kanban`,
    definition: msg`A physical pull signal — a printed card or QR code living with the stock — that raises a purchase order or a job the moment it's scanned to refill a bin.`,
    href: "/docs/reference/kanban"
  },
  "picking-list": {
    term: msg`Picking list`,
    definition: msg`A set of instructions to pull a job's outstanding materials from the warehouse and stage them lineside; a pick moves stock to the point of use rather than consuming it.`,
    href: "/docs/reference/picking"
  },
  lineside: {
    term: msg`Lineside`,
    definition: msg`The work center's own bin where picked material is staged for production to draw down, as opposed to its warehouse source shelf.`,
    href: "/docs/reference/picking"
  },

  // ── Accounting: period close, intercompany, API keys, notifications ──────
  "period-close": {
    term: msg`Period close`,
    definition: msg`Finalizing a fiscal month through the Open → Locked → Closed lifecycle; a closed period is frozen and its balances snapshotted, reversible only by explicit reopen.`,
    href: "/docs/reference/period-close"
  },
  "elimination-entity": {
    term: msg`Elimination entity`,
    definition: msg`A company that sits at or above selected companies in the group hierarchy and receives their intercompany cancelling entries for consolidated reporting; it is never a party to the trade itself.`,
    href: "/docs/reference/intercompany"
  },
  "api-key": {
    term: msg`API key`,
    definition: msg`A scoped secret sent on the carbon-key request header that authenticates programmatic calls to Carbon, carrying its own permissions and rate limit rather than a user session's.`,
    href: "/docs/building/api-keys"
  },
  notification: {
    term: msg`Notification`,
    definition: msg`An alert that something needs a person's attention, fanned out from a carbon/notify event to the in-app inbox plus optional email and Slack, muteable per topic per user.`,
    href: "/docs/reference/notifications"
  },

  // ── Workflows & cross-cutting record fields ─────────────────────────────
  workflow: {
    term: msg`Workflow`,
    definition: msg`An automation you build on a canvas: one trigger, then steps that check conditions, look records up, and act — notifying someone, creating or updating a record, or calling an outside URL.`,
    href: "/docs/reference/workflows"
  },
  "business-moment": {
    term: msg`Business moment`,
    definition: msg`A point in one of Carbon's own flows that a workflow can watch — a job released, a quote accepted, a shipment posted — as opposed to a raw field change; it hands the workflow the records involved by id.`,
    href: "/docs/reference/workflows#what-starts-a-workflow"
  },
  "workflow-run": {
    term: msg`Workflow run`,
    definition: msg`One firing of a workflow, recorded step by step with the values each step used and produced, acting throughout with the permissions of the workflow's owner.`,
    href: "/docs/reference/workflows#runs-and-history"
  },
  webhook: {
    term: msg`Webhook`,
    definition: msg`An https request Carbon sends to a system of yours when a workflow reaches that step, carrying whatever headers and body you configured.`,
    href: "/docs/reference/workflows#calling-an-outside-url"
  },
  assignee: {
    term: msg`Assignee`,
    definition: msg`The Carbon user currently responsible for working this record, set per record and independent of ownership fields like Account Manager or Sales Person.`
  },
  "workflow-notify-about-record": {
    term: msg`About (notification)`,
    definition: msg`The record a workflow notification points at, named as an id plus its kind; leave it empty and the notification links to the workflow run itself.`
  },
  "workflow-notify-channels": {
    term: msg`Notification Type`,
    definition: msg`Where a workflow notification is delivered — in-app is always sent, while email needs a Business or Partner plan and Slack needs your Slack workspace connected.`
  },
  "workflow-webhook-url": {
    term: msg`Webhook URL`,
    definition: msg`The https address a workflow's webhook step posts to — plain http, redirects, and hosts resolving to private or link-local addresses are refused, and the call gives up after ten seconds.`
  },
  "workflow-webhook-body": {
    term: msg`Webhook Body`,
    definition: msg`The request body sent verbatim with a JSON content type after workflow variables inside it are substituted, on the methods that carry one.`
  },
  "workflow-webhook-method": {
    term: msg`Webhook Method`,
    definition: msg`Which kind of request to send: GET reads something, POST creates, PUT and PATCH update, DELETE removes. A new step starts at GET, and only POST, PUT, and PATCH carry a body.`
  },
  "workflow-webhook-headers": {
    term: msg`Webhook Headers`,
    definition: msg`Extra information sent with the request, such as an authorization key; header values are hidden in run history, though the names stay readable.`
  },
  "single-sign-on": {
    term: msg`Single sign-on (SSO)`,
    definition: msg`An Enterprise sign-in method where everyone on a company's registered email domains authenticates through the company's own SAML identity provider instead of a magic link, so IT grants and revokes access centrally.`,
    href: "/docs/reference/single-sign-on"
  },
  "identity-provider": {
    term: msg`Identity provider (IdP)`,
    definition: msg`The system a company uses to manage its people's logins — Okta, Entra ID, or Google Workspace — which vouches for who someone is when they sign in to Carbon via SSO.`,
    href: "/docs/reference/single-sign-on"
  },
  "magic-link": {
    term: msg`Magic link`,
    definition: msg`Carbon's default passwordless sign-in: an emailed one-time link that signs you in when opened, with no password to remember or leak.`
  },
  iban: {
    term: msg`IBAN`,
    definition: msg`An International Bank Account Number: one string holding the country, bank, branch, and account, with two check digits. Because it already identifies the bank, countries that use it need no separate routing code.`
  },
  "swift-bic": {
    term: msg`SWIFT / BIC`,
    definition: msg`The code that identifies a bank internationally, 8 or 11 characters. A cross-border payment will not route without it, while a domestic transfer usually travels on the local routing code instead.`
  },
  // Projects (projects.models.ts, migrations 20261009*_projects-*.sql)
  "charge-number": {
    term: msg`Charge number`,
    definition: msg`A project, or a project and one of its elements, that a job, a purchase order or invoice line, a timesheet entry or a material issue charges its cost to. Only Released projects and chargeable elements in an Unstarted or Started state can be picked.`,
    href: "/docs/reference/projects#charge-numbers"
  },
  element: {
    term: msg`Element`,
    definition: msg`One item of a project's tree, typed System, Requirement, Function, Task, Test Case or Parameter, with a readable id such as ST-12: the project identifier and a sequence number.`,
    href: "/docs/reference/projects#elements"
  },
  milestone: {
    term: msg`Milestone`,
    definition: msg`A dated window in a project, such as a design review or a phase. Each element can belong to one milestone.`,
    href: "/docs/reference/projects#milestones"
  },
  timesheet: {
    term: msg`Timesheet`,
    definition: msg`An employee's week of project hours, one row per charge number and labor category. Entries go from Draft to Submitted, then Approved when approval is on, and Posted; posted hours change only through a correction.`,
    href: "/docs/reference/projects#time"
  },
  "labor-category": {
    term: msg`Labor category`,
    definition: msg`The cost class of a project hour, such as Engineer II, with an effective-dated cost rate per hour that prices the time when it posts.`,
    href: "/docs/reference/projects#labor-categories"
  },
  "cost-treatment": {
    term: msg`Cost treatment`,
    definition: msg`Set on a project, it decides where the project's cost posts. No project accounting keeps each charge's own account and only tags the project. Expense posts to Project Expense. Contract WIP holds cost in Project WIP until revenue is earned. Fixed Asset builds an asset under construction.`,
    href: "/docs/reference/projects#cost-treatment"
  },
  "project-ledger": {
    term: msg`Project ledger`,
    definition: msg`The append-only list of every cost charged to a project, one row per charge with its cost type, source document, quantity and amount. A void adds a negative row instead of deleting one.`,
    href: "/docs/reference/projects#costs-and-the-project-ledger"
  },
  capitalize: {
    term: msg`Capitalize`,
    definition: msg`The cost treatment, shown as Fixed Asset, of a project that builds fixed assets. Its charges post to assets under construction, one for the project and one per Final asset element, until Place in Service.`,
    href: "/docs/reference/projects#capital-projects",
    aliases: ["cip"]
  },
  requirement: {
    term: msg`Requirement`,
    definition: msg`An element type with a category, a target and the Parameter that measures it. It passes when the Parameter meets the target and no Test Case that verifies it has failed.`,
    href: "/docs/reference/projects#requirements-tests-and-parameters"
  },
  "needs-review": {
    term: msg`Needs review`,
    definition: msg`A trace link flagged because the element it points to changed its name, description, target or Parameter value. Mark reviewed clears the flag.`,
    href: "/docs/reference/projects#trace-links",
    aliases: ["suspect-link"]
  },
  baseline: {
    term: msg`Baseline`,
    definition: msg`A read-only copy of a project's plan, taken with Take Baseline or when a milestone completes, that you compare with the current plan or with another baseline.`,
    href: "/docs/reference/projects#baselines"
  },
  "change-request": {
    term: msg`Change request`,
    definition: msg`A draft set of plan changes with a title and a reason. The current plan does not change until the request is approved, and then it applies whole, in one step.`,
    href: "/docs/reference/projects#change-requests"
  },

  // Project stock and planning groups (apps/erp/app/modules/projects/docs/projects-system.md, apps/erp/app/modules/inventory/docs/inventory-system.md)
  "unassigned-stock": {
    term: msg`Unassigned stock`,
    definition: msg`Stock that no project owns. A project with project stock draws its own stock first and then this; every other demand, such as a sales shipment, draws only this.`,
    href: "/docs/reference/projects#project-stock"
  },
  "project-stock": {
    term: msg`Project stock`,
    definition: msg`A project setting, chosen while the project is Draft, that makes the project own the stock received for it. Its jobs and issues draw that stock first, then unassigned stock.`,
    href: "/docs/reference/projects#project-stock"
  },
  "borrow-payback": {
    term: msg`Borrow and payback`,
    definition: msg`A Borrow moves one project's stock to another until a payback due date, at the lender's cost; a Payback returns it, and the lender gets back the cost it lent.`,
    href: "/docs/reference/projects#transfers-borrows-and-paybacks"
  },
  "payback-variance": {
    term: msg`Payback variance`,
    definition: msg`The difference between the borrower's current cost of the stock it pays back and the cost it borrowed at, charged to the borrower's project and to the inventory adjustment variance account.`,
    href: "/docs/reference/projects#transfers-borrows-and-paybacks"
  },
  "planning-group": {
    term: msg`Planning group`,
    definition: msg`Projects with project stock at one location that MRP plans as one, so one order covers all their demand and each piece of it is pegged to a member. Available on the Business plan.`,
    href: "/docs/reference/projects#planning-groups"
  },
  peg: {
    term: msg`Peg`,
    definition: msg`The link from a piece of a planning group's order to one member's demand: Soft while the order is open (MRP may move it), Hard once it is received or completed (never moved), or Manual when a planner sets it with a reason.`,
    href: "/docs/reference/projects#planning-groups",
    aliases: ["soft-peg", "hard-peg", "manual-peg"]
  },

  // Indirect rates (packages/ee/src/indirect-rates/AGENTS.md)
  "indirect-pool": {
    term: msg`Indirect pool`,
    definition: msg`A fringe, overhead, material handling, G&A or service center pool. Its mapped GL accounts give its cost, and Carbon computes its rate as that cost over its base. Available on the Business plan.`,
    href: "/docs/reference/projects#pools"
  },
  burden: {
    term: msg`Burden`,
    definition: msg`The indirect cost a pool's rate puts on a project: rate × the project's base, posted to the project ledger as Burden rows, year to date less what earlier runs posted.`,
    href: "/docs/reference/projects#burden-on-projects-and-contracts"
  },
  "provisional-rate": {
    term: msg`Provisional rate`,
    definition: msg`A pool rate you enter for a fiscal year before the Final rate is known. The burden run applies it unless Burden Settings picks Actual, and Cost Plus lines bill at it until a Final rate exists.`,
    href: "/docs/reference/projects#rates-and-the-period-run"
  },
  "final-rate": {
    term: msg`Final rate`,
    definition: msg`A pool's settled rate for a fiscal year. Cost Plus lines bill at it once it exists, and Run True-Up burdens the year again at the Final rates of period 12 and bills the difference.`,
    href: "/docs/reference/projects#rates-and-the-period-run"
  },
  "rate-ceiling": {
    term: msg`Rate ceiling`,
    definition: msg`A cap on a pool's billing rate for one Cost Plus contract line, set under Rate Ceilings on the line's Billing tab.`,
    href: "/docs/reference/projects#burden-on-projects-and-contracts"
  },

  // Project control (packages/ee/src/project-control/AGENTS.md)
  "budget-control": {
    term: msg`Budget control`,
    definition: msg`A project setting, None, Warn or Block, that checks a purchase order line, an issue or a consume-to-project job against the budget of the nearest budgeted element. A timesheet only gets a warning, never a refusal.`,
    href: "/docs/reference/projects#budget-control"
  },
  "control-account": {
    term: msg`Control account`,
    definition: msg`An element with Control account turned on, owned by a control account manager. The work packages below it roll up to it in earned value.`,
    href: "/docs/reference/projects#earned-value"
  },
  "work-package": {
    term: msg`Work package`,
    definition: msg`A chargeable element below a control account that has an earned value technique, such as 0/100, 50/50 or Percent Complete.`,
    href: "/docs/reference/projects#earned-value"
  },
  "planned-value": {
    term: msg`Planned value (BCWS)`,
    definition: msg`The budgeted cost of the work scheduled by a date, from the latest baseline's budgets and dates and the work package's technique.`,
    href: "/docs/reference/projects#earned-value",
    aliases: ["bcws"]
  },
  "earned-value": {
    term: msg`Earned value (BCWP)`,
    definition: msg`The budgeted cost of the work done by a date: the work package's baseline budget, earned by its technique, such as all of it when the element is completed under 0/100.`,
    href: "/docs/reference/projects#earned-value",
    aliases: ["bcwp"]
  },
  "actual-cost": {
    term: msg`Actual cost (ACWP)`,
    definition: msg`The direct cost in the project ledger of a work package and the elements below it.`,
    href: "/docs/reference/projects#earned-value",
    aliases: ["acwp"]
  },
  cpi: {
    term: msg`CPI (cost performance index)`,
    definition: msg`Earned value ÷ actual cost. Below 1, the work done cost more than its budget.`,
    href: "/docs/reference/projects#earned-value"
  },
  spi: {
    term: msg`SPI (schedule performance index)`,
    definition: msg`Earned value ÷ planned value. Below 1, less work is done than the baseline planned by that date.`,
    href: "/docs/reference/projects#earned-value"
  },
  "stop-work-order": {
    term: msg`Stop-work order`,
    definition: msg`A customer's order to stop work on a contract for 90 days (FAR 52.242-15). Stop work puts a Released Direct project On Hold, so it takes no new charges, until Resume releases it.`,
    href: "/docs/reference/projects#stop-work-orders"
  },

  // Government contracting (apps/erp/app/modules/projects/docs/government-contracting.md)
  "cost-objective": {
    term: msg`Cost objective`,
    definition: msg`Set on a project, it says what its cost is for: Direct (a government contract), Commercial, Indirect, IR&D or B&P. DCAA mode requires one on every project.`,
    href: "/docs/reference/government-contracting#cost-objectives"
  },
  allowability: {
    term: msg`Allowability`,
    definition: msg`Set on a posting account: Allowable, or Expressly, Mutually Agreed or Directly Associated Unallowable. Cost posted to an unallowable account or element is marked unallowable in the project ledger and never becomes a billable item.`,
    href: "/docs/reference/government-contracting#unallowable-cost",
    aliases: ["unallowable-cost"]
  },
  preproduction: {
    term: msg`Preproduction`,
    definition: msg`An element switch that shows the cost of the element and the elements below it as Preproduction in the total row of the project's Costs tab.`,
    href: "/docs/reference/government-contracting#unallowable-cost"
  },
  "timekeeping-controls": {
    term: msg`Timekeeping controls`,
    definition: msg`The company's timesheet mode, Standard or DCAA, turned on with Use DCAA controls at Settings → Projects. DCAA adds the entry window, reasons for late and changed time, the weekly certification and the timecard check.`,
    href: "/docs/reference/government-contracting#dcaa-timekeeping",
    aliases: ["dcaa"]
  },
  "flsa-status": {
    term: msg`FLSA status`,
    definition: msg`Exempt or Non-Exempt, set on a person's Job tab. In DCAA mode it picks the certification text the employee certifies at submit, and an Exempt employee's long weeks are diluted.`,
    href: "/docs/reference/government-contracting#dcaa-timekeeping"
  },
  dilution: {
    term: msg`Dilution`,
    definition: msg`In DCAA mode, an Exempt employee's week over the standard weekly hours posts at standard hours ÷ hours worked, so the week's cost spreads over every hour.`,
    href: "/docs/reference/government-contracting#dilution-for-exempt-staff"
  },
  "labor-transfer": {
    term: msg`Labor transfer`,
    definition: msg`A correction that moves posted time to another charge number. In DCAA mode it always waits for approval, and the person who asked for it cannot approve it.`,
    href: "/docs/reference/government-contracting#labor-transfers"
  },
  clin: {
    term: msg`CLIN`,
    definition: msg`A contract line item number on a contract line: 4 digits, such as 0001. A project billing invoice shows a separate amount per CLIN.`,
    href: "/docs/reference/government-contracting#clin-and-acrn-funding"
  },
  slin: {
    term: msg`SLIN`,
    definition: msg`A SubCLIN: the 4 digits of its parent CLIN on the same contract, plus 2 letters or digits, such as 0001AA.`,
    href: "/docs/reference/government-contracting#clin-and-acrn-funding"
  },
  acrn: {
    term: msg`ACRN (accounting classification reference number)`,
    definition: msg`The funding reference that each funding action carries. A project billing invoice splits each CLIN's amount across the line's ACRNs, oldest funds first.`,
    href: "/docs/reference/government-contracting#clin-and-acrn-funding"
  },
  "funding-action": {
    term: msg`Funding action`,
    definition: msg`One contract modification's funding of a Time & Materials or Cost Plus line, with modification number, date, ACRN, funded cost, funded fee and expiry. In DCAA mode the line's funded totals are the sums of its funding actions.`,
    href: "/docs/reference/government-contracting#clin-and-acrn-funding"
  },
  "wbs-code": {
    term: msg`WBS code`,
    definition: msg`An element's code in the work breakdown structure, such as 1.3.2. Carbon numbers the tree by position unless the code is pinned, for example to match the contract WBS; a pinned code stays when the element moves.`,
    href: "/docs/reference/projects#wbs-codes"
  },
  "progress-payment": {
    term: msg`Progress payment`,
    definition: msg`Government financing of a fixed-price contract based on the cost incurred (FAR 32.5). The contractor requests it on an SF 1443, and the government recovers it from delivery payments.`,
    href: "/docs/reference/government-contracting#contract-financing"
  },
  "performance-based-payment": {
    term: msg`Performance-based payment`,
    definition: msg`Government financing of a fixed-price contract paid when defined events are complete (FAR 32.10), never on cost incurred. Total payments stay within a share of the price, at most 90 %.`,
    href: "/docs/reference/government-contracting#contract-financing"
  },
  liquidation: {
    term: msg`Liquidation`,
    definition: msg`The part of a delivery payment the government keeps to recover its progress or performance-based payments: the liquidation rate times the invoice, never more than the financing still unliquidated.`,
    href: "/docs/reference/government-contracting#contract-financing"
  },
  "business-component": {
    term: msg`Business component`,
    definition: msg`An element marked Business component (R&D) for the R&D tax reports. It holds its own cost and the cost of the elements below it, down to the next business component.`,
    href: "/docs/reference/government-contracting#rd-tax"
  },
  "research-role": {
    term: msg`Research role`,
    definition: msg`Direct Research, Direct Supervision, Direct Support or Not Qualified on a timesheet entry, for the R&D tax reports. New time takes the labor category's role.`,
    href: "/docs/reference/government-contracting#rd-tax"
  },
  "funded-research": {
    term: msg`Funded research`,
    definition: msg`A contract setting for the R&D tax reports. Cost of a Direct project under a funded contract is not a qualified research expense; on Default, a contract with a Cost Plus or Time & Materials line counts as funded.`,
    href: "/docs/reference/government-contracting#rd-tax"
  },

  // Project billing (apps/erp/app/modules/projects/docs/project-billing.md)
  "billing-method": {
    term: msg`Billing method`,
    definition: msg`How a contract line bills: Fixed (its schedule), Time & Materials (hours × a bill rate, plus marked-up cost) or Cost Plus (cost × (1 + fee %)).`,
    href: "/docs/reference/project-billing#the-billing-line"
  },
  "billing-element": {
    term: msg`Billing element`,
    definition: msg`The project element a Time & Materials or Cost Plus contract line bills. The line bills the work charged to it and to every element below it.`,
    href: "/docs/reference/project-billing#the-billing-line"
  },
  "bill-rate": {
    term: msg`Bill rate`,
    definition: msg`The price of an hour on a Time & Materials line: the line's rate for the employee, else for the labor category, else the labor category's default Bill Rate, in effect on the day.`,
    href: "/docs/reference/project-billing#bill-rates"
  },
  "billable-item": {
    term: msg`Billable item`,
    definition: msg`One cost to bill, made from a charge under a billing element. It is Unbilled, On Hold, Billed or Written Off.`,
    href: "/docs/reference/project-billing#billable-items"
  },
  "right-to-invoice": {
    term: msg`Right to invoice`,
    definition: msg`A revenue method that recognizes the billable items of the work posted by the month end, less written-off items.`,
    href: "/docs/reference/project-billing#revenue"
  },
  "percent-complete": {
    term: msg`Percent complete`,
    definition: msg`A revenue method that recognizes price × cost to date ÷ estimate at completion. It is also an earned value technique: the budget times the element's percent complete.`,
    href: "/docs/reference/project-billing#revenue"
  },
  "project-contract": {
    term: msg`Project contract`,
    definition: msg`A contract that bills the work of a project over a period of performance. Its lines are Time & Materials, Cost Plus or Fixed Price, billed from billable items and billing events instead of a schedule.`,
    href: "/docs/reference/project-billing"
  },
  "service-contract": {
    term: msg`Service contract`,
    definition: msg`A contract that bills Service items on a planned invoice schedule, with recurring and one-time lines over a term that can renew.`,
    href: "/docs/reference/contracts"
  },
  "service-job": {
    term: msg`Service job`,
    definition: msg`Work on one customer unit, at the depot or at the customer's site, with one coverage, a time list, parts and charges, and an estimate for billable work. An RMA's Return for Service or Return for Warranty line opens one when its receipt posts.`,
    href: "/docs/reference/service-jobs"
  },
  "service-coverage": {
    term: msg`Coverage`,
    definition: msg`Who bears a service job's cost: Billable and Contract work posts to Cost of Service (else Cost of Goods Sold), Warranty work to Warranty Expense. Only a Billable job is invoiced.`,
    href: "/docs/reference/service-jobs#coverage-and-cost"
  },
  "return-type": {
    term: msg`Return type`,
    definition: msg`What an RMA line's unit comes back for: Return to Stock is restocked at its original cost, while Return for Service and Return for Warranty stay the customer's and open a service job.`,
    href: "/docs/reference/rmas#return-types"
  },
  "time-and-materials": {
    term: msg`Time & Materials`,
    definition: msg`A billing method that bills the hours charged under the line's billing element at a bill rate, plus material and other direct cost marked up by the handling %.`,
    href: "/docs/reference/project-billing",
    aliases: ["time-materials"]
  },
  "cost-plus": {
    term: msg`Cost Plus`,
    definition: msg`A billing method that bills every cost charged under the line's billing element, times (1 + fee %).`,
    href: "/docs/reference/project-billing"
  },
  "fixed-price": {
    term: msg`Fixed Price`,
    definition: msg`A project contract line with a set price, billed on the billing events planned on the contract's Invoicing step.`,
    href: "/docs/reference/project-billing"
  },
  "funded-amount": {
    term: msg`Funded`,
    definition: msg`What the customer has authorized on a Time & Materials or Cost Plus line. Billing stops at it, and items past it stay Unbilled with the reason Funding limit.`,
    href: "/docs/reference/project-billing#invoicing",
    aliases: ["funded"]
  },
  "contract-ceiling": {
    term: msg`Ceiling`,
    definition: msg`The most a Cost Plus line can be worth, fee included. Percent Complete never prices the line above it.`,
    href: "/docs/reference/project-billing#the-billing-line",
    aliases: ["ceiling"]
  },

  "external-training": {
    term: msg`External training`,
    definition: msg`Training taken outside Carbon, such as a vendor course. The assignment has only a name. An admin marks each employee complete and can attach their certificate.`
  }
} as const satisfies Record<string, GlossaryEntry>;
