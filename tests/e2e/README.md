# Browser tests

These drive the built ERP and the built MES in a browser, in production mode, and check what they show, as someone clicking through them would. One run starts both, and a test uses either or both: one sign-in is good in the two. The dev server is never tested: it compiles pages as they are asked for, and the same tests took five times as long on it. They are written with `@carbon/testing` (`packages/testing`): the test ids the app renders, `ui`, and record classes (`TestRecord`).

| File | What it holds |
| --- | --- |
| `<module>/*.e2e.ts` | The tests, by module; one can cross from the ERP to the MES |
| `<module>/*.settings.e2e.ts` | A test that changes a setting of the whole company. It puts the setting back: the worker's later tests share its company |
| `records/<module>/*.ts` | What a test can make, do and see: a part, a job, a purchase order |
| `records/made-up.ts` | What records fill forms with: an address, a person, a later date |
| `test.ts` | `test` with every record as `carbon`; a new record gets one line here. Each worker signs a new person up, with the code mailed to the run's mailbox, and sets up a company of its own (`workerSession`), so two workers' tests never meet |
| `playwright.config.ts` | What a run starts and where: free ports, and the run's own stack, which `crbn test` hands it |
| `serve.ts` | Starts the built ERP and MES (the `build` folder each app's build writes) |
| `.e2e/` | What a run leaves, with the two apps' log, `app.log` (ignored) |

`crbn test --e2e` (the `e2e` script) brings its own stack, builds both apps (no time when nothing changed), and runs the tests in Playwright's runner image, so nothing installs a browser. No `crbn up` is needed:

```bash
pnpm --filter @carbon/tests e2e                    # every test
pnpm --filter @carbon/tests e2e purchasing         # one folder
pnpm --filter @carbon/tests e2e:watch purchasing   # in a browser you can watch, one test at a time
pnpm --filter @carbon/tests e2e:watch purchasing --debug  # and one step at a time, in Playwright's inspector
```

The runner is Playwright's own (`@playwright/test`): what follows `--` goes to `playwright test`, except `--changed-since <ref>`, which runs only the tests whose modules the change since `ref` reaches (`reachedTests` in `@carbon/testing/areas`), and `--also <files>`, test files run beside those (comma-separated, from this folder). Vitest's own default reporter prints the run, as it prints the integration run: `@carbon/testing/vitest-reporter` passes each Playwright event to a Vitest that runs no tests. A test is slow past 15 s, not Vitest's 300 ms.

On macOS the tests run on the Mac, in Playwright's own Chromium (`crbn test` installs it once): Docker's VM has no GPU, and the tests took a third longer there. Elsewhere they run in Playwright's image, which reaches the apps over the host's network (on Docker Desktop, turn on host networking in Settings, Resources, Network). The browser's clock is UTC on both. Two runs in one checkout share `apps/*/build` and `.e2e/`: run one at a time.

CI does not run these tests unless asked: run them here before you open a pull request.

To run them in CI for a pull request, comment `/e2e` (an owner, member or collaborator of the repository): the tests the change reaches, `/e2e all` for every test, or `/e2e sales purchasing` for some folders. A later `/e2e` on the same pull request runs only the tests the commits since its last run reach, and those that failed in that run (`--changed-since <its commit> --also <failed files>`); a run of some folders is never the one it starts from. `/e2e failed` runs the failed machines of the commit's last run again, and `/e2e cancel` stops it. The comment starts a run of the pull request's own `browser-tests.yml` (`e2e-command.yml` dispatches it on the branch), so a pull request that changes the suite is tested by its change; a fork's is tested by main's. A test machine installs only what it loads: `@carbon/dev`, this folder's own package (`package.json` here), and what the built apps load at run time: add a package a test imports at run time to `package.json` here. The test jobs never build the apps. One job builds them once per run, as `crbn test --e2e` does here, and the test machines take that build from the Actions cache and start it with `crbn test --e2e --built`. The cache is keyed by the files the build reads, and a push to main fills it, so a change that leaves the apps' files as main's has them builds nothing. Each command is answered at once with a comment of its own, which the run edits: queued, running, then the run's summary, laid out as Vitest's: the counts of files and tests, and each failure with why and where. The run's own page has that and every file with its tests, which is all a run with no pull request has. There is also an "E2E: browser" status on the commit and the traces in the run's artifacts (`.github/workflows/browser-tests.yml`).

`serve.ts` starts images in place of the checkout's build when `CARBON_TEST_ERP_IMAGE` and `CARBON_TEST_MES_IMAGE` name them (`crbn test --e2e --erp-image … --mes-image …`). Run workflow with `images` on a commit of main runs the suite against the images Build images published for it.

To test turning receipt serial import off while a receiver holds a confirmation, run `pnpm --filter @carbon/tests e2e:receipt-import-disable`. This uses the normal disposable E2E stack and starts a second built ERP with the receipt import flag disabled. The receiver signs up through the stack's mailbox, stages a draft on the enabled ERP, then edits and posts it on the disabled ERP with the same session. The runner stops both ERP processes and the stack on exit. The other receipt specs run with `pnpm --filter @carbon/tests e2e inventory`.

On a Mac using the host browser, run `PW_TEST_CONNECT_WS_ENDPOINT="$(host-browser pw tests/e2e)" pnpm --filter @carbon/tests e2e:receipt-import-disable`.

A worker's person signs up as anyone new does: the run's Inbucket gets the code (`mail.ts`). The session is good in both apps. Another instance signs the test user in by email alone (the `DEV_BYPASS_EMAIL` shortcut), which in a production build needs `CARBON_TEST_SIGN_IN=1` and works only where the apps and the database API are all on this machine.

A record fills its whole form: what the test does not say, it makes up with faker (`records/made-up.ts`). A run prints its seed; `CARBON_TEST_SEED=<seed>` makes up the same values again.

To test another instance, where nothing is built or started and whose login takes the shortcut (a dev server), set `CARBON_TEST_ERP_URL`, `CARBON_TEST_MES_URL`, and `CARBON_TEST_EMAIL`. With no mailbox, every worker works in that user's company, makes new records there and leaves them.

```ts
import { test } from "../test.ts";

test("a new part keeps its name", async ({ carbon }) => {
  const part = await carbon.part.create({ name: "Bracket" });
  await part.assert.matches({ name: "Bracket" });
});
```

How to write one: `packages/testing/AGENTS.md`. A fork adds its tests and records beside these.
