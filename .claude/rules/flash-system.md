---
description: Flash (toast) session-message system — flash/error/success API, cookie mechanism, and middleware-based toast rendering
paths:
  - "packages/auth/src/services/session.server.ts"
  - "packages/auth/src/middleware/flash.*.ts"
  - "packages/auth/src/utils/result.ts"
  - "apps/*/app/root.tsx"
---

# Flash messages and toasts

Applies when an action, loader or component tells the user that something succeeded or failed. An action writes a `Result` into the session cookie; the next request reads it once, and `flashClientMiddleware` shows the toast. Every app (`erp`, `mes`, `academy`, `starter`) uses it.

## Do

- Build the result with `success(message)` or `error(cause, message)` from `@carbon/auth`. `flash` writes only a result whose `success` is a boolean.
- Pass the real error object as the cause of `error()`. It logs it once and turns it into the `reason` (`describeCause`).
- After a navigating form's service function, use `respond(request, result).redirect(to, { message })` (`@carbon/api/carbon.server`). A refused save stays on the form with `{ formError }` plus the flash (`flashData`).
- Elsewhere, `throw redirect(to, await flash(request, …))` with `redirect` from `@carbon/utils/redirect`, or `return data(value, await flash(request, …))` to stay on the page.
- Send one flash per response: the cookie holds a single message.
- Return a validation failure with `validationError(…)`, not a flash.
- Give every error toast a title (what failed) and, when the cause says something, a second line (why). The why travels as data, a `FailureReason` `reason` (`code` + `values`), and `reasonText` renders it in English; reasons are not translated. A `raw` reason (a SQL `RAISE`, an exception's message) shows as it is.
- In a service function, fail with `new InternalError("Failed to …", { cause })`; `toResult` sends the title and the reason.
- In a custom `useAction` `onError`, call `toastServiceError(data)` (`@carbon/query`).
- In a browser `catch`, a storage upload or a fetcher result, call `toastError(title, cause)` (`@carbon/react`).
- Add nothing to a refused gate, route or service function: the refusal carries a `needsAccess` reason naming the pages the caller needs (`refusalReason`, `@carbon/database/access`), shown as "You need {Module} › {Page}: {Level}". Its `values` are `pages: [{ page, level }]` and `match: "all" | "any"`.
- Wrap a single-record update or delete by id in `requireAffected(…select("id"))` (`@carbon/utils`), so a write that RLS skipped fails instead of succeeding silently.
- On a page an outsider can reach (sign-in, invite, verify, callback, MFA, SSO, a share link), log the real error with the module logger and pass `null` as the cause: a raw reason there can tell an outsider that an account exists.
- In a new app's `root.tsx`, register `flashMiddleware` and `flashClientMiddleware`, and return both `flashResultContext` (as `result`) and `flashHeadersContext` (as the headers) from the root loader.

## Never

- Drop the flash headers from the root loader: the cookie never clears and the toast shows again on the next page.
- Show a toast from a `useEffect` on the loader's `result`; the client middleware shows it.
- Pass `params` or a string that repeats the title as the cause of `error()`.
- Commit the session cookie without `maxAge: SESSION_MAX_AGE`: the flash shares the signed-in session's cookie, which would then end when the browser closes.
- Rely on `Result.flash` or `FlashOverlay` (MES): nothing calls or renders them.
- Redirect an action with a flash to a record's `_index` that redirects again: the second hop skips the root loader (`rootShouldRevalidate`). Redirect to the details page.

## Enforced by a check

- `no-restricted-imports` (oxlint) — `redirect` comes from `@carbon/utils/redirect`, not `react-router`.
- `carbon/route-action-shape` — an ERP route writes only through a service function.

## Copy from

- Flash after a service function: `apps/erp/app/routes/x+/inspection+/$id.accept.tsx` (`action`).
- `respond(…).redirect`: `apps/erp/app/routes/x+/users+/operators.$operatorId.tsx` (`action`).
- The root wiring: `apps/erp/app/root.tsx` (`middleware`, `clientMiddleware`, `loader`).
- The toast and its second line: `flashClientMiddleware` (`packages/auth/src/middleware/flash.client.ts`), `errorDescription` (`packages/react/src/ErrorReason.tsx`).
- The reason codes: `FailureReasonCode` in `packages/database/src/database-error.ts`; the `needsAccess` sentence: `packages/database/src/access/needs-access.ts`.

## See also

- `.claude/rules/module-files.md` — service functions, `respond`.
- `packages/auth/AGENTS.md`
