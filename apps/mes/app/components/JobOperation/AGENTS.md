# MES Job Operation

## Rules no test proves yet

- Under an ability Block every production write refuses, and pausing a running timer still works (`abilityBlockRefusal`, called by each write route).
- The server refuses a completion while a tracked material is not scanned in (`getRequiredScanShortfall`, `getBatchRequiredScanShortfall`); only the pure rule is tested.
- A batch timer's End posts no cost; the batch completion posts it (`postEndedProductionEvents`).
- A planned merge takes the lots from the batch's membership, never from the form (`getPlannedMergeLots`).
- A line feed move re-reads the station's need and the source bin, and moves no more than the bin holds (`transferToStation`).
- A traveler scan issues only an Available unit at the job's location, out of quarantine (`resolveTravelerMaterial`).
- Only an inventory editor delivers, closes or dismisses a material request (a dismissal needs a reason); its requester may only cancel their own open one, from Need material (`apps/mes/app/routes/x+/line-feed.$materialRequestId.resolve.tsx`, `line-feed.$materialRequestId.dismiss.tsx`, `material-request.$materialRequestId.cancel.tsx`). These routes are the only check: they close a request as the service role, because no API caller may update one (RLS refuses it, `tests/integration/sql/authz-fixes.test.sql`). The board keeps closed requests under its Resolved, Dismissed and Cancelled tabs (`material-requests.tsx`).

## Domain terms

- Floor gate — an operation is on the floor while its batch is Active or Completing, or, with no batch, while its job is in `activeJobStatuses`. The loaders and every Start check it (`floorCheck`) before a timer opens; End is never gated. Outside Processing is never on the floor.
- Held unit — the unit on the operator's screen. On a later operation of a serial part every write names a unit the operator picked or scanned; a unit in the URL alone is not held.
- Quality hold — with `holdUnitsWithOpenIssues` on, a serial unit an open issue links is "on hold", never "held". A write that names it is refused; "the next unit" skips it. After the issue closes, `unitQualityHold` keeps only units on Scrap and Return to Supplier rows blocked.
- Batch mode — there is no batch page: the operation view is the batch's, with `?scope=` between the batch and one member job. Members share one timer. A member left at 0 quantity and 0 scrap is not in this run. The operator never types a lot number; it is planned when the batch is made.
- Traveler — a unit label's QR holds `/x/traveler/<id>`. Scans compare the path only, because a label keeps the origin it was printed from.

## Never

- Gate a timer End on the floor rule. Closing a timer is never blocked.
- Render `Controls` twice. It owns the start/stop form; the layout moves it with CSS.
- Change the step upload path without `parseJobFilePath`, which gates the customer portal's file route.
- Redirect from `batch.$batchId.complete.tsx`. Its own writes revalidate the page mid-action and React Router drops the redirect; it returns `completed`, and `JobOperation` navigates when the fetcher settles.
