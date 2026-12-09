# @carbon/env

- The secret guard is in `getEnv` only: `getBrowserEnv` returns what you list, so never list a secret. A browser variable also goes in the root loader's `env` object (`apps/erp/app/root.tsx`, `apps/mes/app/root.tsx`).
- A renamed variable keeps its old export as a deprecated constant.
- `SUPABASE_INTERNAL_URL` is for requests the server makes; links handed to a user stay on `SUPABASE_URL`.
- Never read `process.env` in app or package code. Ask before adding an "error" variable or changing `getAppUrl`.
