# Opening inventory cost at go-live: editable per item, whatever the costing method

Research for `.ai/specs/implemented/2026-12-01-cutover-inventory-cost-edit.md`.

## Question

When a company starts keeping its books in an ERP, how do mature products let
the user set the opening cost of the stock on hand, and does the costing method
change what the user may enter?

## Findings

- **SAP Business One** loads opening stock with an "inventory opening balance"
  document that takes a quantity and a cost per item. For a FIFO item it advises
  entering the item once per legacy cost layer, each at that layer's cost; for a
  moving-average item one blended cost; for a standard item the legacy standard
  cost. The user always types the cost.
  ([SAP Learning](https://learning.sap.com/courses/discovering-sap-business-one-web-client-logistics/entering-inventory-opening-balances_dfc658ce-82d7-46f0-ba49-20cc49274e77))
- **Sage 100** moving to FIFO from an average-cost system: split the opening
  quantity into lots by cost, or open one lot at a blended cost. The cost is
  entered, not derived.
  ([Cleverence – Sage starting balances](https://www.cleverence.com/articles/sage-documentation/entering-account-balances-historical-data-and-quantities-4827/))
- **ERPNext** loads opening quantity and value through a Stock Reconciliation
  with a valuation rate per item, and warns not to post the same value again in
  the opening journal entry.
  ([ERPNext – accounting migration](https://docs.frappe.io/erpnext/accounting-migration-overview))
- **NetSuite** users report that a wrong per-unit opening value is the common
  go-live mistake, and that it surfaces later as an inventory GL that does not
  tie. Every source says to check the opening unit costs against the legacy GL
  before go-live.
  ([Oracle NetSuite community](https://community.oracle.com/Netsuite/english/discussion/4481755/is-it-possible-to-adjust-opening-inventory-per-unit-values))

## Pattern

1. Every product lets the user enter the opening unit cost per item, for every
   costing method. None derives a FIFO item's opening cost from its own history
   with no way to change it.
2. FIFO may open as several layers; one blended cost per item is the accepted
   simple form.
3. The opening value must tie to the legacy inventory GL balance; the products
   leave that check to the user (Carbon already does it on Migration Clearing).

## What this means for Carbon

Carbon's inventory step derives a FIFO / LIFO item's cost from the cost layers
dated before the cutover (`unitCostAtCutover`) and offers no edit. A company
whose layers carry no cost (stock received before it priced anything) or the
cost of an old supplier cannot correct its opening value. Pattern 1 says the
cost should be editable; pattern 2 says one cost per item is enough, which is
what `planInventoryReset` already writes.
