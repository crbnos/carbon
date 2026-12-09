# @carbon/onboarding

- Detected signals are never stored; they are laid over the manual state at read time.
- A company's own steps go in its per-customer state, never the template. A view never writes the store; it goes through `useHubActions`. Nothing in `src/server.ts` throws; each answers data and error.
- Never import `@carbon/onboarding/server` or the Supabase client from the root export or the UI.
- Ask before changing `TEMPLATE_KEY`, `TEMPLATE_VERSION`, the step order or visibility: enrolled companies depend on them.
