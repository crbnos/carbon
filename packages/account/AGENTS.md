# @carbon/account

The account settings modal (Profile, Appearance, Notifications, Security)
shared by the ERP, the MES and the starter. Each app mounts it once in its
shell; it opens over any page.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

This package has no tests, and no folder of `e2e/database/` tests it. The
rules below are held by the code and by review only.

Write a title as the rule ("discards a theme draft when the pane closes"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- `?account=<tab>` on any URL opens the modal on that tab (`AccountSettings`).
- A theme pick is a draft, previewed across the app and posted only by Save.
  Discard and closing the pane drop it (`ThemeSettings`).
- An Appearance save posts to the host's root action with `ROOT_ACTION_SAVE`,
  so only the root loader runs again.
- A signature is uploaded as a new file; the ERP's `updateOwnSignature`
  deletes the replaced one only when no approval names it.
- Every reader checks a signature path with `isOwnSignaturePath`: a user can
  write any text into their own row.
- The ERP account loaders end in `satisfies` of the types in `src/types.ts`,
  so a changed response shape fails the ERP's typecheck, not this package's.

## Where to start reading

- The modal and its tabs: `AccountSettings` in `src/ui/AccountSettings.tsx`.
- What a host app passes in: `AccountSettingsConfig` in `src/ui/context.tsx`.
- Opening it from anywhere: `useAccountSettings` in `src/store.ts`.
- The ERP's mount, the one with every option:
  `apps/erp/app/modules/users/ui/AccountSettings.tsx`.
- The theme section: `ThemeSettings`. The signature dialog: `SignatureForm`.

## Domain terms

- **Host app** — the app that mounts the modal. Anything app-specific reaches
  the package through `AccountSettingsConfig` or a prop.
- **The ERP owns the data.** The loaders and actions are the ERP's
  `api+/account.*` routes. The MES and the starter reach them through their
  proxy route (`proxyToErp`), so the package holds no copy.
- **`api`** — the config's base path: the ERP's own `/api`, or the proxy path
  elsewhere.
- **ERP-only options** — `renderBrowserNotifications` (the push service
  worker is on the ERP's origin), `twoFactor` (the plan gate) and
  `transitionMode` (its CSS is in the ERP's stylesheet).
- **Appearance is per browser.** Mode, theme, text size and density are
  cookies of the host app, so this pane alone posts to the host's root action
  and not to the ERP. Text size and density are separate on purpose.
- **`themePresets`** — passed by the ERP and the MES, whose shells paint the
  frame. Without it (the starter) the Theme section is the color grid alone.
- **`ProfileForm` outside the modal** — the ERP's person page renders it, so
  it takes its photo and action as props and reads no modal context. The
  signature is in the Profile pane only: nobody edits another person's
  signature from the person page.
- **Sheet on phones** — the modal and every dialog opened from a pane are a
  plain `Modal`, which is a bottom sheet on a phone.
- **`@carbon/account` and `@carbon/account/ui`** — the root has the tabs, the
  validator, the store and the response types and no component. The
  components are in `./ui`.

## Never

- Import from an app (`~/…`).
- Make `ProfileForm` depend on the modal's context.
- Change a response type in `src/types.ts` without the ERP route that
  returns it.
- Post an Appearance choice to the ERP, or store one in the database.
- Trust a stored signature path without `isOwnSignaturePath`.

## How it connects

- **erp** — owns the account, MFA and passkey routes, and mounts the modal
  with every option.
- **mes, starter** — mount it and forward its requests to the ERP.
- **@carbon/query** — the panes read with `useLoaderQuery`, so the host needs
  a query client and `createInvalidationMiddleware` in its root.
- **@carbon/locale** — strings are Lingui macros. The package is in the ERP
  and MES catalogs (`lingui.config.js`).
- **@carbon/utils** — the appearance validators, `ROOT_ACTION_SAVE` and
  `isOwnSignaturePath`.
- **@carbon/auth** — `proxyToErp`, and the MFA and passkey services behind
  the Security pane.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/account
```

A changed response type also needs the apps that mount it: `erp`, `mes`,
`starter`.

## Design records

- Theme colors: `.ai/specs/2026-11-03-theme-colors.md`
- Signatures on approvals: `.ai/specs/2026-10-28-approval-signatures.md`
- MFA enrollment: `.claude/rules/authentication-system.md` (MFA / TOTP)
