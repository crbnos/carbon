# Linear Integration

## Rules no test proves yet

- `getUsers` with no email and no id returns no one. An unfiltered query returns every user of the Linear workspace.
- The settings save's "a credential is required" check ignores the signing secret, so a secret alone never installs Linear (`WEBHOOK_SIGNING_SECRET_KEY` in `apps/erp/app/routes/x+/settings+/integrations.$id.tsx`).

## Domain terms

- API key — a Linear personal key, sent as the raw `Authorization` header. It and the signing secret are vaulted (`SECRET_KEYS`), never kept in `companyIntegration.metadata`. An empty field keeps the stored value, so a secret cannot be cleared from the form.
- Email case — Linear keeps an email in the case the user typed, so employees are matched on it and its lower case (`getCompanyEmployees`, `packages/ee/src/linear/lib/service.ts`).

## Never

- Treat an unreadable vault as "no secret". The route returns 500: the two are indistinguishable, so it fails closed.
- Trust a webhook payload's fields. It carries the issue id and the assignee id only; the job reads the issue from Linear.
