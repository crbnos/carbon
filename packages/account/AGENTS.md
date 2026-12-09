# @carbon/account

## Rules no test proves yet

- An Appearance save posts to the host's root action with `ROOT_ACTION_SAVE`, so only the root loader runs again.
- A signature is uploaded as a new file; the ERP's `updateOwnSignature` deletes the replaced one only when no approval names it.
- Every reader checks a signature path with `isOwnSignaturePath`: a user can write any text into their own row.

## Domain terms

- The ERP owns the data. The loaders and actions are the ERP's `api+/account.*` routes. The MES and the starter reach them through their proxy route (`proxyToErp`), so the package holds no copy.
- ERP-only options — `renderBrowserNotifications` (the push service worker is on the ERP's origin), `twoFactor` (the plan gate) and `transitionMode` (its CSS is in the ERP's stylesheet).
- Appearance is per browser. Mode, theme, text size and density are cookies of the host app, so this pane alone posts to the host's root action and not to the ERP. Text size and density are separate on purpose.
- `ProfileForm` outside the modal — the ERP's person page renders it, so it takes its photo and action as props and reads no modal context. The signature is in the Profile pane only: nobody edits another person's signature from the person page.

## Never

- Make `ProfileForm` depend on the modal's context.
- Post an Appearance choice to the ERP, or store one in the database.
- Trust a stored signature path without `isOwnSignaturePath`.

## How it connects

- @carbon/query — the panes read with `useLoaderQuery`, so the host needs a query client and `createInvalidationMiddleware` in its root.

## Typecheck

A changed response type also needs the apps that mount it: `erp`, `mes`, `starter`.
