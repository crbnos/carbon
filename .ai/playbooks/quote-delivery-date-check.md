# Quote Delivery Date Check

Last tested: 2026-11-26
Routes: /x/settings/sales · /x/quote/<quoteId>/<lineId>/details · /x/quote/<quoteId>/details (Won) · /api/quote/<quoteId>/delivery-date

## Prerequisites
- Carbon Development demo data.
- Q000005 (Draft): one SAT-1000 line, quantity 1, lead time 250. Q000002 (Sent): SAT-1000 (1, 5, 10, 25) and EPS-001 (2, 10).
- SAT-1000's cumulative lead time is 134 days, so a lead time under 134 is Missed at the Lead Time level.
- The company level starts at None. Set it back to None when done.

## Steps
### 1. Level None
- Open the Q000005 line. The Pricing table has no "Delivery" row.
- `fetch('/api/quote/<quoteId>/delivery-date?entry=<lineId>:1:250')` returns `control: "None"`, `result: null`.

### 2. Set the level
- /x/settings/sales, card "Delivery Date Check": combobox "Check", pick the option, then requestSubmit the form that holds the h3 "Delivery Date Check".

### 3. Lead Time level
- Open the Q000005 line again. The row "Delivery" shows "On time"; its tooltip reads "Can be delivered by 3 Aug 2027." (today + 250).
- Click the button "Lead time for quantity 1: 250 days", fill the textbox "Lead time for quantity 1" with 3, then press Enter. The badge becomes "Earliest 9 Apr 2027", and its tooltip says "… cannot be met. The lead time is 134 days. …".
- Lead time 4000 is above the validator's 3650 maximum: the row shows "Couldn't check the delivery date."
- Set the lead time back to 250.

### 4. Service line
- Add Line Item, Change Type → Service, item "Thermal Vacuum Test", requestSubmit "Save". The new line has no "Delivery" row. Delete it from the explorer's "More actions" menu.

### 5. Won drawer
- Q000002 → "Won" → "Skip". Every quantity's Lead Time cell shows the days and a badge under them.

### 6. Capacity (endpoint)
- Each `entry=lineId:quantity[:leadTime]`. A quantity that is not a break of the line is dropped. Each break of one item is a capacity run (about 0.5 s each).

## Selector Notes
- The "Quotes in Carbon" video card covers the right of the page: click "Dismiss".
- A tooltip left open covers the lead time cell: press Escape and move the mouse away before you click.

## Common Failures
- The Won drawer table is wider than the drawer with the demo amounts, so Total Price is clipped. This happens with or without the badge.
