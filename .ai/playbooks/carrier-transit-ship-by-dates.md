# Carrier transit time and ship-by dates

Last tested: 2026-11-18
Routes: /x/inventory/shipping-methods/<id> · /x/customer/<id>/shipping · /x/sales-order/<id>/details · /x/sales-order/<id>/new · /x/shipment/<id>/details · MES /x/jobs, /x/operations, /x/assigned

## Prerequisites
- Demo data. A stack seeded before 2026-11-17 has no transit days on its shipping methods: set them in the drawer first.
- The sales order must be Draft, Needs Approval or Confirmed. "To Ship and Invoice" and later statuses lock the Shipping card (`SALES_ORDER_LOCKED_STATUSES`). In a local test, set `salesOrder.status = 'Draft'`.
- A shipment needs a line with a shipped quantity. Every demo order line is Make to Order; for a test, set one line to `Pull from Inventory` with a `storageUnitId` that holds the item, then create the shipment from the order's Shipments menu.

## Steps
### 1. Transit days on the shipping method
- Open /x/inventory/shipping-methods/<id>. The field "Transit Days" is a react-aria number: fill, then click "Name" to blur.
- -1 cannot be typed (minValue 0 clears it). Posting `transitDays=-1` to the route returns 422.
- requestSubmit the form whose button reads "Save". Verify `shippingMethod.transitDays`.

### 2. Ship-to override
- /x/customer/<id>/shipping, card "Transit Times", link "Add" → drawer.
- "Ship To" combobox → the customer's location; "Shipping Method" combobox → the method; "Transit Days" fill.
- requestSubmit the form whose action contains `/shipping/transit/new`. Verify the `customerLocationTransitTime` row.

### 3. Recalculate prompt
- On the order, the Shipping card "Promised Date": click "day, Promised Date", keyboard type day, month, year, press Tab.
- requestSubmit the form whose action contains `/shipment`. The dialog "Recalculate ship dates" says "… on N lines" (fully shipped lines are not counted).
- "Keep dates": no line changes. "Recalculate": every open line moves to arrive-by − transit days.

### 4. Late to arrive
- A line whose `promisedDate` + transit days is after the arrive-by date shows the image "Late to arrive" next to its item id in the explorer.

### 5. Shipment estimate and Mark Delivered
- Post the shipment ("Post" → "Post Shipment", "Acknowledge & continue" for the demo research rule).
- Verify `shipment.estimatedDeliveryDate` = posting date + transit business days, and the header "Arrives … (estimated)".
- "Mark Delivered" → modal "Delivered on" (default today) → "Save". Header then reads "Delivered …" and the button "Edit Delivery".
- Server refusals: POST `deliveredDate` to `/x/shipment/<id>/delivered` with tomorrow, a date before posting, or a non-date.

### 6. Measured transit
- With 5 or more delivered shipments of the method in 90 days, the drawer shows "Last 90 days: …" and "Use N days". Clicking it saves N and the field shows N.

### 7. MES countdown
- Move a job's ship-by date with `UPDATE "salesOrderLine" SET "promisedDate" = …` (the trigger copies it to `job.shipByDate`).
- MES /x/operations, /x/jobs and /x/assigned (board and List view) show "Ships in N days" or "N days late".

## Selector Notes
- The customer Shipping card's add button is the link "Add", not "New".
- On the sales order details page, an iframe can cover the Properties panel's "Add promised date" button; use the Shipping card date instead.
- An Academy video dialog may open on a shipment page; click "Dismiss".

## Common Failures
- Shipping card dates disabled: the order status locks it.
- A new shipment with no lines: the order line is Make to Order with no finished job.

## Edge cases verified (2026-11-17, second pass)
- Clear a delivered date: "Edit Delivery" → "Clear" sets `deliveredDate` and `deliveredSource` to NULL.
- Void a delivered shipment: the dates stay; the statistics skip it.
- A duplicate override shows "This ship-to address already has transit days for this shipping method"; edit and delete work.
- A holiday inside the count is skipped; a Saturday arrive-by counts back from Friday; 0 transit days (Will Call) ships on the arrive-by date; a method with no transit days proposes nothing and shows no prompt.
- A drop shipment uses the drop-ship location's override.
- A recalculation POSTed to a locked order returns "… locked sales order. Reopen it first." and moves nothing.
- Quote → order: arrive-by = the latest line ship date + transit business days.
- MES: "Ships today" and "Ships tomorrow" are amber; a batch card takes its earliest member's ship-by date.

### Shippo tracking (spec section 9)
Setup:
1. Start a webhook-only filter on 127.0.0.1:58899 that forwards only `/api/webhook/tracking/shippo/<companyId>` to the ERP port and answers 404 to everything else. A plain tunnel exposes the dev ERP, whose login needs only an email.
2. Start `ngrok http 127.0.0.1:58899`. The address is on http://127.0.0.1:4040/api/tunnels; the inspector at http://localhost:4040 shows each request and response. A Cloudflare quick tunnel also works, but it expires and its QUIC connection can fail (`--protocol http2`).
3. In Shippo (test mode): a webhook for `track_updated` at `<tunnel>/api/webhook/tracking/shippo/<companyId>?token=<secret>`.
4. In Carbon: Settings → Integrations → Shippo, Webhook Secret = the token, API Key = a `shippo_test_` key.

Checks:
- Post a sales shipment with Tracking Number `SHIPPO_TRANSIT`: a webhook arrives in about 1 s; the Delivery card shows the events, "Carrier ETA" and Carbon's estimate.
- `SHIPPO_PRE_TRANSIT` and `SHIPPO_UNKNOWN` arrive as UNKNOWN: "Awaiting carrier scan".
- Change a posted shipment's number: the ETA and a Carrier delivered date clear, a Manual date and the first estimate stay, and the card hides the old number's events.
- Wrong token: 401. Old path or unknown provider: 404. Integration uninstalled: 404.
- Shippo test data has no substatus and no `action_required`; unit tests cover those.

Test-mode traps:
- Shippo invents a new history, with new times, each time a `SHIPPO_*` number is registered. Registering it again duplicates the events on the card.
- Its events are dated before today, so a `SHIPPO_DELIVERED` event on a shipment posted today is before the posting date: the event shows, the delivered date does not fill. Post with an earlier posting date to see it fill.
- A save that keeps the same tracking number registers nothing.

## More selector notes
- Use an isolated browser session (`AGENT_BROWSER_SESSION=<worktree>`): other worktrees share the default agent-browser daemon and can redirect the page to their own port.
- Labels end in "Optional" ("Transit Days Optional"); match on a prefix, not on the closing quote.
- A demo order with no exchange rate refuses a new line ("has no exchange rate"); set `salesOrder.exchangeRate = 1` in a local test.
