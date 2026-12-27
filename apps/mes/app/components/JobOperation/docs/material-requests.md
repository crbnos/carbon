# Material requests

A material request is an operator's call for parts at their station ("Need material"). The line feed board delivers, closes or dismisses it; its requester may cancel it.

## Rules no test proves yet

- Only an inventory editor delivers, closes or dismisses a material request (a dismissal needs a reason); its requester may only cancel their own open one, from Need material (`apps/mes/app/routes/x+/line-feed.$materialRequestId.resolve.tsx`, `line-feed.$materialRequestId.dismiss.tsx`, `material-request.$materialRequestId.cancel.tsx`). These routes are the only check: they close a request as the service role, because no API caller may update one (RLS refuses it, `tests/integration/sql/authz-fixes.test.sql`). The board keeps closed requests under its Resolved, Dismissed and Cancelled tabs (`material-requests.tsx`).

## Where to start reading

- What delivering a material request does (issue to its line, add an extra part, only bring it, or close it): `materialRequestDelivery` (`packages/database/src/material-request.ts`), decided on the server: the ERP posting follows it, and the MES loaders send its answer as `delivery`, so a screen only shows it. Its tests list the rules. A serial or batch request names the unit the operator has open (`parentTrackedEntityId`, set by `apps/mes/app/routes/x+/material-request.new.tsx` through `resolveWorkUnit`; none on a batched run): the feeder scans its lots (`LotDelivery.tsx`) and delivering consumes them into that unit, so the station scans nothing. A request with no unit stays bring. The dialogs live at page level (`apps/mes/app/components/MaterialRequest/MaterialRequestActions.tsx`), so one stays open and says what happened when realtime closes its request.
