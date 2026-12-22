# Console terminal

A shared shop-floor browser in one company's console mode, where operators pin in with a PIN and act as themselves. The gate's side of it (`allowUnpinnedConsole`, the console operator as caller) is in `packages/auth/AGENTS.md`.

## The rules are the test titles

```bash
cd packages/auth && pnpm exec vitest list src/services/console
cd packages/ee && pnpm exec vitest list src/console
cd tests && pnpm exec vitest list integration/users/console-operators
```

## Rules no test proves yet

- `resolveConsolePinIn` re-checks the pinned operator once per request, writes included. It shares `loadPinEligibility` with the pin-in.
- A pinned operator acts through a token signed with `SUPABASE_JWT_SECRET`, so the server does not start without it (`required: "error"` in `packages/env/src/schema.ts`). No code path checks for it at run time.
- The ERP shell answers a console session with `ConsoleTerminal` (`apps/erp/app/routes/x+/_layout.tsx`): a console terminal works only in the MES.

## Domain terms

- Console pin-in — the operator pinned at a terminal, in a signed cookie bound to the company and the terminal's user. `loadPinEligibility` decides who may pin in: an active employee with an employee membership, while console mode is on.
- Console terminal — a browser bound to one company's console mode by the signed `carbon-console-device` cookie. Every sign-in there starts in console mode. Only leaving console mode, the picker's "Sign out of this terminal" (`forgetTerminal`) or the company turning it off clears the cookie (`clearConsoleDevice`).

## Never

- Write `companySettings.consoleEnabled` except through `updateConsoleSetting`.
- Clear `carbon-console-device` or drop `authSession.console` in a plain sign-out path: console mode belongs to the browser, not the session. Only the picker's `forgetTerminal` sign-out forgets the terminal.
- Opt a page loader in to `allowUnpinnedConsole` to keep the PIN pad up. Only routes that keep the terminal running and write no business data pass it.
