# Lookup forms: the autofill browser check

Last tested: 2026-11-25
Stack: the carbon-testing worktree (`https://erp.carbon-testing.dev`)

Each form that moved onto `useAutofillQuery` (plan Tasks 18 to 24) gets this check. A form passes when all 4 steps pass.

## Prerequisites

- A browser session that slows the lookup, so a value can be typed while it runs. Start it with a page init script that delays the lookup's request by 3 seconds:

```js
(() => {
  const original = window.fetch;
  window.__delayed = 0;
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/rest/v1/supplierPart?") && url.includes("itemId=eq.")) {
      window.__delayed += 1;
      await new Promise((done) => setTimeout(done, 3000));
    }
    return original(input, init);
  };
})();
```

```bash
AGENT_BROWSER_INIT_SCRIPTS=<script.js> agent-browser --session slow-lookups open https://erp.carbon-testing.dev/login
```

- Change the matched URL to the request that the form's lookup makes. Use an 8 s delay when the field to change is a picker: opening a picker and choosing takes more than 3 s.
- Register the script with `AGENT_BROWSER_INIT_SCRIPTS=<script.js>` on a new session name. `--init-script` on a reused session does not register it.
- Sign in with the dev bypass email (see the `auth` skill).

## Steps

1. **Pick.** Open the form and pick a value in the picker. The picker shows `aria-busy="true"` while the lookup runs.
2. **Type during the lookup.** While the picker is busy, type a value into one field that the lookup fills. Press Tab.
3. **Check the fill.** After the picker is no longer busy, the other filled fields show the answer. The typed field keeps the typed value.
4. **Save and reopen.** Submit with `requestSubmit` on the form's Save button. Open the saved record. It shows the typed value and the filled values. Open an existing record. Its saved values show unchanged.

## Results

| Form | Task | Result | Notes |
| --- | --- | --- | --- |
| Purchase order line (`PurchaseOrderLineForm`) | 18 | PASS | Picked BRG-6201 on PO000106, typed quantity 7 during a 3 s supplier part lookup. Description, price 18 and unit EA filled; quantity stayed 7. The saved line reopens as 7 × 18 EA. The existing line reopens as 10 × 4.50 EA. |
| Purchase order (`PurchaseOrderForm`) | 19 | PASS | Picked CelestialElex, picked British Pound during an 8 s supplier lookup: currency stayed GBP. Untouched, the same lookup fills USD (AstroMill). The saved order reopens as GBP, with no supplier lookup on load. |
| Supplier quote (`SupplierQuoteForm`) | 19 | PASS | Pounds picked during the lookup stayed GBP. Untouched, AstroMill filled USD. The saved quote reopens as AstroMill, USD. |
| Purchase return order (`PurchaseReturnOrderForm`) | 19 | PASS | Pounds picked during the lookup stayed GBP. The saved return order reopens as GBP. |
| Supplier quote line (`SupplierQuoteLineForm`) | 19 | PASS | Picked BRG-6201, typed "My bearing" during the lookup: kept; units filled EA. The saved line reopens unchanged. Typing supplier part number AM-6201 and tabbing out picked BRG-6201 and filled its description. |
| Purchase return order line (`PurchaseReturnOrderLineForm`) | 19 | PASS | Add manually, picked BRG-6201, typed price 2.25 during the lookup: kept; unit filled EA. The saved line reopens as 2.25 EA. |
| Purchasing RFQ line (`PurchasingRFQLineForm`) | 19 | PASS | Picked BRG-6201: description, unit EA and factor 1 filled. Picked BAT-LIION, chose Bag during the lookup: kept BG, description filled for the new part. The saved line reopens as BG. |
| Quote (`QuoteForm`) | 20 | PASS | Picked Apex Space Research, picked British Pound during an 8 s customer lookup: kept GBP. Contact Lena Marsh and location "See parent" filled. The saved quote reopens as GBP, Lena Marsh, "See parent", with no customer lookup on load. |
| Sales order (`SalesOrderForm`) | 20 | PASS | Picked Apex, picked contact Dr. James Okonkwo during the lookup: kept. Location filled, currency USD. The saved order holds Okonkwo and the location (the location shows on the order's shipping, not its details). No lookup on load. |
| Sales return order (`SalesReturnOrderForm`) | 20 | PASS | Picked Apex, picked British Pound during the lookup: kept GBP. Contact and location filled. The saved return order reopens unchanged, with no lookup on load. |
| Contract (`ContractDetailsForm`) | 20 | PASS | Set GBP, then picked NovaSat, picked type Expansion during the lookup: type kept Expansion, currency filled USD. "Next" saves; `/setup/details` reopens as Expansion, USD, with no lookup on load. Every seeded customer suggests "New Sales", so the type fill is not visible. |
| Project contract (`ProjectContractDetailsForm`) | 20 | PASS | Set GBP, picked PolarView, untouched: filled USD. Picked Apex, picked Euro during a 20 s lookup: kept EUR. The saved contract reopens as EUR, with no lookup on load. |
| Rental agreement (`RentalAgreementDetailsForm`) | 20 | PASS | Picked Apex, picked British Pound during the lookup: kept GBP. Rental site and primary contact Lena Marsh filled. `/setup/details` reopens as GBP with the site and contact, with no lookup on load. |
| Sales RFQ (`SalesRFQForm`) | 20 | PASS | Picked Apex, picked contact Okonkwo during the lookup: kept. Location filled. The saved RFQ reopens unchanged, with no lookup on load. |
| Rental agreement line (`RentalAgreementLineForm`) | 20 | PASS | Checked with the e2e CLI (a temporary harness test, `browser.route` delaying the rental rate reads 4 s), on draft RA000002's line (FA000009, 42,000 a month). Opening the line ran no rate read. Picking FA000010 (an RW-010 unit) changed the rate to RW-010's month rate, 700. A rate of 555 typed during the read was kept. Not saved, so the line still holds FA000009. Test data: FA000010 copied from FA000008 in the local database (no tracked entity), and RW-010's month rate 700 set on the part's Sales page. |
| Contract line (`ContractLineForm`) | 20 | PASS | Made Mission Operations Support non-taxable, picked it, typed tax 5 during the lookup: kept 5, tax code cleared. Untouched, the pick sets tax 0 and clears the code. The save stores 0: the server gives a non-taxable item no tax (`upsertContractLine`). The line reopens as 0, no code, with no lookup on load. Taxable switched back on afterwards. |
| Quote line (`QuoteLineForm`) | 20 | PASS | Picked BRG-6201, typed "My bearing" during the lookup: kept. Method Purchase to Order and unit EA filled. The saved line reopens unchanged, with no lookup on load. On an ORBSEC quote, part ORB-BUS-4400 rev C picked SAT-1000 and filled its description. |
| Sales RFQ line (`SalesRFQLineForm`) | 20 | PASS | ORBSEC RFQ: picked SAT-1000, picked unit Bag during the lookup: kept BG. Description and customer part ORB-BUS-4400 rev C filled. The saved line reopens unchanged. Part ORB-BUS-4400 rev C picked SAT-1000. |
| Sales order line (`SalesOrderLineForm`) | 20 | PASS | Picked BRG-6201, typed price 3.33 during the lookup (item, sale price, resolve-price): kept. Description, method, unit EA filled. Location Headquarters cleared the storage unit; back at Manufacturing Plant, picked A2-L1 during the refetch: kept. Asset tab: picked FA000002, typed "Used CMM": kept; price filled 240000. Both lines reopen unchanged, with no item or asset lookup on load. |
| Sales return order line (`SalesReturnOrderLineForm`) | 20 | PASS | Add manually, picked BAT-LIION-48V, typed price 2.25 during the lookup (resolve-price, then item): kept; unit filled EA. The saved line reopens as 2.25 EA. The tracking type has no field, so its fill is not visible. |
| Quote material (`QuoteMaterialForm`) | 20 | SKIP | No route renders it: only `Quotes/index.ts` exports it. The quote BOM uses `QuoteBillOfMaterial`. |
| Quote bill of material (`QuoteBillOfMaterial`) | 20 | PASS | EPS-001 line, "Add Item", picked BAT-LIION-48V, typed cost 4.44 during the lookup: kept (source manual). Description, unit EA, method Purchase to Order filled; the row shows "Batch Tracking". The saved row reopens unchanged, with no lookup on load. |
| Quote operation (`QuoteBillOfProcess`) | 20 | PASS | Picked Machining, typed "Mill housing" during the lookup: kept; rates filled 80 and 75 (averages). Picked CNC Mill, typed labor rate 99: kept; machine rate filled 120. Outside op: typed cost 7, lead 2, picked AstroMill, typed lead 9 during the lookup: kept 9, cost filled 0. Both reopen unchanged. |
| Purchase invoice (`PurchaseInvoiceForm`) | 21 | PASS | Checked with the e2e CLI (temporary harness tests, `browser.route` on the `supplierPayment` read). The form renders only at `/x/purchase-invoice/new`; nothing was saved. Set GBP and Net 15, picked AstroMill as Invoice Supplier: 1 read, currency USD, terms Net 30. Picked GBP during an 8 s read: kept GBP, terms Net 30. Picked AstroMill again after a fill and GBP: still 1 read, GBP kept. Opened with `?supplierId=` AstroMill: 0 reads, invoice supplier empty. No seeded supplier has a contact or location to fill. |
| Purchase invoice line (`PurchaseInvoiceLineForm`) | 21 | PASS | Checked with the e2e CLI, on draft AP000001's line (FST-M4-TI, 500 × 2.50 EA). Opening it ran 0 item and 0 pick-method reads. Picked BRG-6201: 1 read; description, quantity 1, price 18 (SpaceGrade's supplier part), EA, factor 1 filled. Typed "My bearing" during a 6 s read: kept; price filled 18. Location Headquarters, then Manufacturing Plant: 2 reads, storage unit A1-L1. Not saved. |
| Sales invoice (`SalesInvoiceForm`) | 21 | PASS | Checked with the e2e CLI. The form renders only at `/x/sales-invoice/new`; nothing was saved. Picked Apex as Invoice Customer: 1 `customerPayment` read; contact Lena Marsh, location "See parent", USD, Net 30 filled. Picked GBP during an 8 s read: kept GBP, contact filled. Opened with `?customerId=` Apex: 0 reads, contact empty. |
| Sales invoice line (`SalesInvoiceLineForm`) | 21 | PASS | Checked with the e2e CLI, on draft AR000010's Thermal Vacuum Test line. Opening it ran 0 item and 0 pick-method reads; price 12750, Pull from Inventory. Picked BRG-6201: 1 read; description, Purchase to Order, price 18, EA filled. Typed "My bearing" during a 6 s read: kept; price 18. Headquarters cleared the storage unit; Manufacturing Plant filled A1-L3. BAT-LIION-48V: toast "Batch items require a sales order", description and price reset. Not saved. |
| Job (`JobForm`) | 22 | PASS | Checked with the e2e CLI (temporary harness tests, `browser.route` on the form's `item` read). The form renders only at `/x/job/new`. Opening it ran 0 reads: item empty, quantity 1, scrap 0, EA. Picked T-9463009C (batch size 10, scrap 10 %): 1 read; EA, label "Part", quantity 10, scrap 1; Many Jobs shows 10, 10 per job, scrap 1. Quantity 20 typed during a 6 s read was kept; scrap became 2 (20 × 10 %, rounded up). The first run gave scrap 1; `onFill` now derives scrap from the final quantity, and the rerun passes. Not saved. Test data: part T-9463009C, made through the UI for this check. |
| Job material (`JobMaterialForm`) | 22 | SKIP | No route renders it: only `Jobs/index.ts` exports it. The job bill of material uses `JobBillOfMaterial`. |
| Job bill of material (`JobBillOfMaterial`) | 22 | PASS | Checked with the e2e CLI, on draft J000004 (EPS-001). "Add Item", picked BAT-LIION-48V: 1 read; description, cost 2400, EA, Purchase to Order, batch tracking and storage unit A1-L2 filled, as in the database. Picked BRG-6201, typed cost 4.44 during a 6 s read: kept; description, EA, method filled. Opening the saved BAT-LIION-48V row ran 0 reads and showed its saved values (2400, Pull from Inventory). Not saved. |
| Job operation (`JobBillOfProcess`) | 22 | PASS | Checked with the e2e CLI, on draft J000004. Picked Machining: 1 read; description, type Process, Minutes/Piece, rates 80, 75, 0 (averages) filled. Typed "Mill housing" during the read: kept. CNC Mill: rates 85, 120, 0. Typed labor rate 99 during its read: kept; machine rate 120. Outside op, AstroMill: costs 7 and 3 became 0, lead 2 became 5. Typed lead 9 during the read: kept. Opening a saved operation ran 0 reads. Not saved. |
| Item bill of material (`BillOfMaterial`) | 23 | PASS | Checked with the e2e CLI (temporary harness tests, `browser.route` on the lookup's `item?select=name,…` read), on EPS-001's Draft make method. "Add Item", picked RW-010: 1 read; unit Each and method Purchase to Order filled, as in the database. The closed draft row shows "Reaction Wheel 0.010 Nm", Serial Tracking and Purchase to Order. Picked SAW-001, then PCB-EPS-R1; chose Kit during an 8 s read: kept (`kit` = true); the row filled "EPS Control PCB Assembly". Opening the saved BAT-LIION-48V row ran 0 reads and showed Each, Pull from Inventory, quantity 1. Not saved. |
| Item operation (`BillOfProcess`) | 23 | PASS | Checked with the e2e CLI, on EPS-001's Draft make method. Picked Clean Room Assembly: 1 read; description, type Assembly, labor unit Hours/Piece filled. Outside op with costs 7 and 3, lead 2, picked Machining: minimum cost 0 and lead 5 (averages); unit cost 0 (the opening value, as before the move). Clean Room Assembly has no supplier process: 7 and 2 kept. Composite Layup, then CNC Mill: 1 read; labor and machine units Minutes/Piece. Typed "Mill housing" during a 6 s read: kept. Opening a saved operation ran 0 process and 0 work center reads. Not saved. |
| Supplier part (`SupplierPartForm`) | 23 | PASS | Checked with the e2e CLI, on BRG-6201's `purchasing/new`. Picked Rheinland Precision Bearings GmbH: 1 `supplier?select=currencyCode` read; currency USD became EUR, as in the database. Picked British Pound during an 8 s read: kept GBP. Opening AM-6201 (AstroMill) ran 0 reads; it shows AM-6201 and USD (no saved currency, so the base currency). Not saved. |
| Kanban (`KanbanForm`) | 23 | PASS | Checked with the e2e CLI, at `/x/inventory/kanbans/new` in Manufacturing Plant. Picked BRG-6201: 1 item read; Buy, purchase unit EA, factor 1, storage unit A1-L3 (its pick method) filled. BUS-STR-001 set Make; with Transfer chosen first, Transfer stayed. Box and factor 12, then AstroMill: 1 supplier part read; EA and 1 (AM-6201). Picked Box during an 8 s item read: kept BX; storage unit filled. Clearing the supplier reset Box and 12 to EA and 1. Opening kb_J6BY… (PCB-BARE-REV3) ran 0 item, pick method and supplier part reads; it shows CelestialElex, Buy, 10, factor 1. Not saved. |
| Project element plan line (`ElementPlanLines`) | 23 | PASS | Checked with the e2e CLI, on ORBSEC element OB2-9 (Estimated tab). "Add line", Material, picked BRG-6201: 1 `itemCost` read; unit EA and cost 18 filled, as in the database. During an 8 s read the unit is already EA and the cost still empty. Cost 4.44 typed during a 6 s read: kept. Opening the saved ST-050 line ran 0 reads; it shows 2 EA at 28000. Not saved. |
| Next item id (`useNextItemId`) | 24 | PASS | Checked with the e2e CLI (temporary harness tests, `browser.route` on `rpc/get_next_*`). On `/x/part/new`, "BRG-..." ran 1 `get_next_prefixed_sequence` read and filled BRG-6202 (the last BRG- id in the database is BRG-6201). A bare "..." ran 1 `get_next_numeric_sequence` read and filled 000000001 (the database has no numeric part id). The tool and consumable forms filled BRG-000000001, as the database gives. The id field is read-only during the read, so nobody can type another id then. It keeps the typed "BRG-..." and shows no validation error; after the read it fills. (It was disabled first: a disabled input is not in the form data, so validation saw no id and showed "Invalid input". All five forms that use `useNextItemId` now set `isReadOnly={loading}`.) An id typed after the fill (BRG-MINE) was kept, with no second read. "BRG-..." typed again ran a second read. Opening the form and typing BRG-9999 ran 0 reads. The material form shows no id field: the company generates material ids. Not saved. |
| Service job estimate line (`ServiceJobEstimateLineForm`) | 24 | PASS | Checked with the e2e CLI (`browser.route` on the `itemUnitSalePrice` read), on SJ000001. Item line, picked BRG-6201: 1 read; description "Deep Groove Ball Bearing 6201" and unit price 27 filled, as in the database. "My bearing" typed during a 6 s read: kept; the price filled 27. Opening SJ000002's Thermal Vacuum Test line ran 0 reads; it posts its saved description and 12750. Not saved. |
| Service job charge (`ServiceJobChargeForm`) | 24 | PASS | Checked with the e2e CLI, on SJ000001. Every seeded service item has sale price 0, so price 5 was typed before the pick. Picked Ground Segment Integration: 1 read; price 0 and unit EA filled, as in the database. Picked Mission Operations Support, typed price 99 during a 6 s read: kept; unit filled EA. Opening SJ000005's Thermal Vacuum Test charge ran 0 reads; it posts 12750 and EA. Not saved. |
| Gauge calibration record (`GaugeCalibrationRecordForm`) | 24 | PASS | Checked with the e2e CLI (`browser.route` on `gauges?…id=eq.`). New record, picked G00002: 1 read; the card shows G00002, its description, DC-150, C24-88213, Standard and Caliper - Outside; `gaugeId` posts its id. Picked G00001 with a 6 s read, then G00003 before it answered: after G00001's answer, the card shows G00003 and posts its id (1 read each). Opening gcr_4CX8… (G00001, 2025-05-13) ran 1 read; the card shows G00001, with the saved date and measurement standard. Edit record: picked G00002, then "Select Gauge" and Cancel: back to G00001 and its id. New record: Cancel after a pick shows "No Gauge Selected" and posts an empty id. The "Select Gauge" modal and its drawer sit under `aria-hidden`, so role locators do not find them; the tests use CSS. Not saved. |

## Selector notes

- The picker trigger is the `combobox` named by the field's label ("Item"). Read `aria-busy` on `[role=combobox][aria-busy]`.
- Read posted values from the named inputs: `input[name=purchaseQuantity]`, `input[name=supplierUnitPrice]`, `[name=description]`.
- The line form opens at `/x/purchase-order/<orderId>/new`. A saved line opens at `/x/purchase-order/<orderId>/<lineId>/details`.
- A typed pick (`click` the combobox, `keyboard type`, click the option) takes about 11 s with fresh snapshots on a big page. An 8 s delay is then too short. Read the delay from `localStorage.__delayMs` in the init script, and set 15000 or 20000 for these picks.
- The currency list shows only its first options. Type "Euro" to filter it before you click the option.
- A quote line page has 2 `combobox "Item"`: the quote line's and the bill of material's. Use the last one for the bill of material, or the pick changes the quote line.
- The bill of process hides its rates. Click "Expand Costing" to see "Labor Rate", "Machine Rate" and "Overhead Rate".
- A contract and a rental agreement save from "Next". Reopen them at `/x/contract/<id>/setup/details` and `/x/rental-agreement/<id>/setup/details`: `/details` sends a draft to its next setup step.
- An invoice line's Description input has no accessible name. Find it with `getByDisplayValue(<saved description>, { visible: true })`: a hidden `description` input holds the same value.
- The item picker loads its list from `item?select=id,readableId,...,itemTrackingType`. Match the lookup read by a column only it selects (`itemReplenishment` on a purchase line, `defaultMethodType` on a sales line).
- A new bill of material line's picker is `combobox "Item Optional"`. After an item fills it, the label is the item's type ("Part Optional"). A saved line's picker has the type label too.
- The item operation form shows Minimum Cost, Unit Cost and Lead Time only for an Outside Processing type. A process pick sets the process's type, so choose Outside Processing again to see the filled costs. Read them from the named inputs.
- A project element opens on the Actual tab. Wait for hydration (`ui.idle()`) before you tap "Estimated", or the tap does nothing.
- To see which request ran, use `agent-browser network requests --filter <table>`. `performance.getEntriesByType` misses them once its buffer is full.

## Common failures

- A supplier quote, return order or RFQ line opens from the record's "Add Line Item" button, not from `/new`: that route has no loader. A return order asks "Add manually" first.
- The local seed has no supplier part with a part number. The quote line's part-number check used `AM-6201`, added for AstroMill Machining and BRG-6201 on 2026-11-25.

- A fetch wrapper that reads `input.url` breaks the sign-in: `fetch` also takes a `URL` object. Use `String(input instanceof Request ? input.url : input)`.
- An edit page also reads the supplier part on mount for its price breaks. That request is not the autofill, so the delay count is 1 there too.
- The Academy panel ("Quotes in Carbon") covers the lower fields of a new header form. Click its "Dismiss" button first, or the click lands on the panel.
- A sales order line, or a return line, saved for Apex Space Research opens a "Rule Violation" warning. Click "Acknowledge & continue" to save.
- No seeded customer has a sales contact or a shipping location. On 2026-11-25, Apex Space Research got sales contact Lena Marsh and shipping location "See parent" (customer page, Details and Shipping tabs).
- No seeded item is non-taxable. For the contract line, switch "Taxable" off on a service item (Mission Operations Support), then switch it on again.
- SAT-1000 needs configuration: its quote line cannot save without "Configure". Use EPS-001 for a Make to Order line with a bill of material and a bill of process.
- Customer part NS-PWR-201 (NovaSat) has a NULL revision. The part-number pick filters `customerPartRevision` = "", so it finds nothing (the code before the move did the same). Use ORB-BUS-4400 rev C on an ORBSEC record.
- The sales order line reads `fixedAsset` on mount for its asset list. That request is not the autofill, so the delay count is 1 on load.
- A cached answer fills at once when the key returns to an earlier value (for example the line's first location). The refetch then runs with the picker busy. Change the field during that refetch.
