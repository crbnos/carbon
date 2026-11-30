# Browser tests

These drive the built app in a browser, in production mode, and check what it saved through Carbon's API. The dev server is never tested: it compiles pages as they are asked for, and the same tests took five times as long on it. They are written with `@carbon/testing` (`packages/testing`): the test ids the app renders, `ui` and `defineRecord`.

| File | What it holds |
| --- | --- |
| `<module>/*.e2e.ts` | The tests, by ERP module |
| `records/<module>/*.ts` | What a test can make, do and ask: a part, a job, a purchase order |
| `test.ts` | `test` with every record as `erp`; a new record gets one line here |
| `sign-in.setup.e2e.ts` | Signs in once, with a one-time code from the auth API, and saves the session the tests use |
| `e2e.config.ts` | Starts `apps/erp/build` on a free port against this checkout's stack (`.env.local`: its API and the user) |
| `.e2e/` | What a run leaves, with the saved session and the app's log, `app.log` (ignored) |

With the stack's services up (`crbn up`; its dev servers are not used). The script builds the ERP first, which takes no time when nothing changed, and the first run installs the browser:

```bash
pnpm --filter @carbon/e2e ui                    # every test
pnpm --filter @carbon/e2e ui purchasing         # one folder
```

Run it through that script: it turns off the runner's usage telemetry, which is on by default (`E2E_TELEMETRY_DISABLED`).

To test another instance, where nothing is built or started, set `CARBON_TEST_ERP_URL`, `CARBON_TEST_API_URL`, `CARBON_TEST_SERVICE_ROLE_KEY` and `CARBON_TEST_EMAIL`. Each run makes new records in that user's company and leaves them there.

```ts
import { expect, test } from "../test.ts";

test("a new part keeps its name", { session: "user" }, async ({ erp }) => {
  const part = await erp.part.create({ name: "Bracket" });
  expect((await part.item()).name).toBe("Bracket");
});
```

How to write one: `packages/testing/AGENTS.md`. A fork adds its tests and records beside these.
