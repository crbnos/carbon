# Form engine browser pass

Last tested: 2026-11-25
Routes: /x/part/new, /x/part/{id}/costing, /x/purchase-order/{id}/details, /x/material/new

## Prerequisites
- Signed in through /auth (DEV_BYPASS_EMAIL).
- A purchase order whose lines can be edited (the e2e suite leaves some under /x/purchasing/orders).

## Steps
### 1. New part
- Open /x/part/new. Click Save with the form empty: "Part ID is required" and "Short description is required" show, and Part ID has focus.
- Fill "Part ID" (unique), "Short Description", "Unit Cost" (fill, then click another field so it commits). Save: the URL becomes /x/part/{id}/details.
### 2. Unsaved-changes prompt
- Open /x/part/{id}/costing. Change "Unit Cost", blur, click the "Inventory" sidebar link: the "Unsaved changes" dialog shows.
- "Stay on this page", then Save. Click the sidebar link again: no dialog.
### 3. Purchase order line
- On a purchase order, click "Add Line Item". Pick the part in "Item" (click, type its ID, click the option).
- Description, Unit Price and Unit of Measure fill from the part. Set Quantity, blur, Save. The line shows quantity x unit price.
### 4. Field array (material sizes)
- Open /x/material/new. Click "Add option" and "Add another option". Fill `input[name="sizes[0]"]` and `input[name="sizes[1]"]`.
- Click "Remove Sizes 1": only the second value remains, now named sizes[0].
- Pick Substance and Grade, then another Substance: Grade empties. Pick Shape, Save: redirects to the material.

## Selector Notes
- Fill array entries by name: `agent-browser fill 'input[name="sizes[0]"]' "..."`.
- Refs change after a dialog closes: snapshot again before clicking Save.
- A plain click on Save submits; requestSubmit is not needed.

## Common Failures
- A server restart signs the agent-browser session out: /x redirects to /login. Run /auth again.
