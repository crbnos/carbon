# Issue sync (Linear and Jira)

## Rules no test proves yet

- A push skips the links of a tracker that is not installed and active (`pushRecords`).
- One issue drives one record: linking an issue already linked to another record is refused (`issueLinkedElsewhere`).
- A deleted issue deletes its link and keeps the record (`unlinkDeletedIssue`).
- A deleted record deletes its links and never deletes an issue (`deleteLinks`).
- When Jira refuses a combined update, the push sends each field alone (`pushToJira`).
- A dataset apply or a restore pushes nothing: `dispatch_event_batch` skips `ISSUE_SYNC` while `app.sync_in_progress` is set.
- A link on a Closed project is refused (`projectElementLinkRefusal`).

## Domain terms

- Echo guard — each side acts only on a field that differs from its half of the snapshot, then writes both halves. So the event its own write raises does nothing.
- First sync — a link with no snapshot. An empty value never overwrites a real one.

## Never

- Delete and re-insert a link. It drops the snapshot. `writeLinks` upserts.
- Push to a tracker from a route. Every write reaches the tracker through the `ISSUE_SYNC` event; a link route sends `issue-sync-push` so the push runs under the company's `ISSUE_SYNC_CONCURRENCY` key.
- Trust a webhook payload's fields. Read the issue from the tracker.
- Require a webhook signature. Linear and Jira webhooks are made by hand, so an install without a secret keeps syncing and logs a warning.
- Select employees without `user!inner(email)`: without `!inner`, PostgREST filters only the embed and returns every employee.

## Jira

- The OAuth install takes the first site Jira returns (`getAccessibleResources` in `apps/erp/app/routes/api+/integrations.jira.oauth.ts`).
- Jira can send an assignee with no `emailAddress`; the inbound sync then keeps Carbon's assignee (`JiraUserSchema`).
- Search only through `searchIssues` (`/search/jql`). Jira's older search endpoint answers 410.

## How it connects

- quality, items — action tasks of an NCR and of a change notice. A task on a Done or Cancelled change notice refuses inbound changes.
- projects — elements. A locked plan refuses an inbound title and description; a Closed project refuses every field.
