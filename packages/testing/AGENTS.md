# @carbon/testing

The helpers Carbon's end-to-end tests are written with, and what the app shares with them. No tests, records or runner live here: they are in `e2e/ui/` (see `e2e/ui/README.md`).

| Export | What it is | Who imports it |
| --- | --- | --- |
| `@carbon/testing` | `getTestId(kind, name)` for test ids, over the names in `TestRegistry`, and `appStateAttributes`. No imports of its own. | the app and tests |
| `@carbon/testing/helpers` | `form`, `TestFormInput`, `test` and `expect` (e2e's, with `ui`, `mes`, `db` and `company` in every test), `faker`, `defineRecord`, `bindRecord`, `unique` | tests and records |

| Layer | File | What it does |
| --- | --- | --- |
| `ui` | `src/ui.ts` | Finds actions, fields, forms and dialogs by test id; waits for the app to be idle before each step and for a submission's answer after a submit |
| `defineRecord` | `src/record.ts` | Declares one record: how it is made (`create`), what a user can do to it (`actions`, through the ERP with `app` and the MES with `mes`) and what is true about it (`questions`, read through `db`) |
| `test` | `src/helpers.ts` | Opens `db` (Kysely, on a connection that can only read) and finds the run's `company`; a suite extends it with its records as `carbon` |

## How a record and a test read

```ts
type PartInput = TestFormInput<typeof partValidator>;
const newPart = form<PartInput>("part");

export const part = defineRecord({
  name: "part",
  async create({ app, ui, db, company }, input: PartInput = {}) {
    const entered = {
      id: unique("P").replace(" ", "-"),
      name: faker.commerce.productName(),
      description: faker.commerce.productDescription(),
      ...input
    };
    await app.open("/x/part/new");
    await ui.save(newPart, entered);
    const made = await db
      .selectFrom("item")
      .where("readableId", "=", entered.id)
      .where("companyId", "=", company.id)
      .select("id")
      .executeTakeFirstOrThrow();
    return { id: made.id, entered };
  },
  actions: (part, { app, ui }) => ({ /* … */ }),
  questions: (part, { db, company }) => ({
    item: () =>
      db
        .selectFrom("item")
        .where("id", "=", part.id)
        .where("companyId", "=", company.id)
        .select("name")
        .executeTakeFirstOrThrow()
  })
});

const test = base.extend<{ carbon: { part: BoundKind<…> } }>({
  carbon: async ({ app, mes, ui, db, company }, use) => use({ part: bindRecord(part, { app, mes, ui, db, company }) })
});

test("my-fork.part: a part keeps its name", { session: "user" }, async ({ carbon }) => {
  const part = await carbon.part.create({ name: "Graded part" });
  expect((await part.item()).name).toBe("Graded part");
});
```

## Always

- **Keep tests and records out of this package.** It holds what every suite shares; the tests and records are in `e2e/ui/`.
- **Find app elements by test id**, by its name in `TestRegistry`: `ui.action("job.release")`, `ui.dialog("job.release")`. Each takes only the names of its own kind, at compile time. A field is found by its validator key. Record data (a name in a list) is found by its text inside an element that has an id.
- **Add a name to `TestRegistry` when a test first needs it**, `<record>.<verb>` under its kind, then put it on the element: `data-testid={getTestId("action", "purchaseOrder.finalize")}`. Add it in the same change as the test that uses it: the `unused-test-id` check (`@carbon/checks`) fails a name no element has or no test uses.
- **Drive through the app, check in the database.** Actions use `app` and `ui`; questions read `db`, Kysely on a connection Postgres keeps read-only, so every change goes through the app.
- **Filter every question by `company.id`** (and the record's own id). Some tables have no `companyId`; reach those through a row that has one.
- **Keep one record for both apps.** `operation` is made in the ERP and worked in the MES. An action opens the page it works on (`app.open` or `mes.open`), so a test may go from one app to the other.
- **Fill the whole form**, as a user would. A record's `create` makes up with `faker` what the test does not say, and returns it as `entered`; a test proves it was saved with `expect(await part.saved()).toEqual(part.entered)`. Leave at the form's default what decides what happens next (currency, tracking, storage, tax): a test that needs another says so. Quantities and prices a test checks are written in the test. faker repeats itself, so wrap a value that must be new: `unique(faker.company.name())`. Emails and websites are on `example.com`, so nothing is sent to anyone.
- **Take a form's input from the app's validator**: `type PartInput = TestFormInput<typeof partValidator>` (import the validator with `import type`), then declare the form once by its name, `form<PartInput>("part")`. The id goes on the `ValidatedForm`, next to the validator: `data-testid={getTestId("form", "part")}`. `ui.save(newPart, { … })` fills and saves it, and a record takes `PartInput`. Never write its fields or enums again.
- **Put queries in a record**, not in a test. A test reads `await part.cost()`.
- **Say whether a tap submits.** `tap({ waitForSubmission: true })` for a button that posts a form (saves, approves, receives); plain `tap()` for one that only opens a dialog or drawer in the page (Add Line Item, Finalize, Post). `ui` waits for that submission, not for any request: the page loads data on its own too. Waiting for a submission that never comes fails after 30 seconds.

## Ask First

- Renaming or removing an id: a fork's tests use it.
- Adding a dependency or an export.

## Never

- Type a test id as a string at the element. The `no-literal-test-id` check (`@carbon/checks`) fails it.
- Find an app element by its label, text, CSS or role.
- Sleep or wait for a fixed time. Wait for `ui.idle()`, a submission's answer, or a locator.
- Import `@carbon/testing/helpers` from app code: it loads e2e and the database client.

## Where the tests are

A test is an `e2e/ui/**/*.e2e.ts` file. It imports `test` and `expect` from `e2e/ui/test.ts`, which has every record as `carbon`, and uses `{ session: "user" }`, the session `sign-in.setup.e2e.ts` saves. Nothing lists the files: the config finds them.

## What a test needs from where it runs

`test` reads these settings: `CARBON_TEST_MES_URL`, `CARBON_TEST_SEED` (faker's), `CARBON_TEST_DATABASE_URL` (the database the apps use) and `CARBON_TEST_EMAIL` (a user who belongs to one company; the run signs them in through the login page with the `DEV_BYPASS_EMAIL` shortcut). `e2e/ui/e2e.config.ts` sets them, from the checkout's `.env.local` by default, and starts the built ERP and MES in production mode for the run.

A suite runs e2e from this package's own install: `test` registers with that copy of e2e, so a second copy would never see the tests.

Each run makes new records with unique ids in that company and leaves them there.

## Validation Commands

```bash
pnpm exec turbo run typecheck test --filter=@carbon/testing
```

## Cross-References

- `.claude/rules/conventions-ui.md` → Test ids: the scheme and its rules
- `.claude/rules/conventions-forms.md` → Test ids: form fields
