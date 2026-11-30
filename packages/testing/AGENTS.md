# @carbon/testing

The helpers Carbon's end-to-end tests are written with, and what the app shares with them. No tests, records or runner live here: the official suite (its tests, its records and the runner) is closed source and is cloned into `tests/e2e/.harness/`, and this checkout's own tests go in `tests/e2e/` (see `tests/e2e/README.md`).

| Export | What it is | Who imports it |
| --- | --- | --- |
| `@carbon/testing` | `TestRegistry` and `getRegistryId(key)` for test ids, `getFieldProps(name, type)` and `getFieldId(name)` for form fields, `appStateAttributes`. No imports of its own. | the app and tests |
| `@carbon/testing/helpers` | `test` and `expect` (e2e's, with `ui`, `db` and `company` in every test), `defineRecord`, `bindRecord`, `unique`, `row`, `rows` | tests and records |

| Layer | File | What it does |
| --- | --- | --- |
| `ui` | `src/ui.ts` | Finds actions, fields, forms and dialogs by test id; waits for the app to be idle before each step and for a submission's answer after a submit |
| `defineRecord` | `src/record.ts` | Declares one record: how it is made (`create`), what a user can do to it (`actions`, through the app) and what is true about it (`questions`, read through `db`) |
| `test` | `src/helpers.ts` | Opens `db` (Carbon's API) and finds the run's `company`; a suite extends it with its records as `erp` |

## How a record and a test read

```ts
export const part = defineRecord({
  name: "part",
  async create({ app, ui, db, company }, input: { name: string }) {
    const readableId = unique("P").replace(" ", "-");
    await app.open("/x/part/new");
    await ui.fill({ id: readableId, name: input.name });
    await ui.submit();
    return row(db.from("item").select("id, readableId").eq("readableId", readableId).eq("companyId", company.id));
  },
  actions: (part, { app, ui }) => ({ /* … */ }),
  questions: (part, { db, company }) => ({
    item: () => row(db.from("item").select("name").eq("id", part.id).eq("companyId", company.id))
  })
});

const test = base.extend<{ erp: { part: BoundKind<…> } }>({
  erp: async ({ app, ui, db, company }, use) => use({ part: bindRecord(part, { app, ui, db, company }) })
});

test("my-fork.part: a part keeps its name", { session: "user" }, async ({ erp }) => {
  const part = await erp.part.create({ name: "Graded part" });
  expect((await part.item()).name).toBe("Graded part");
});
```

## Always

- **Keep tests and records out of this package.** It holds what every suite shares; the official suite lives in `tests/e2e/.harness/`, this checkout's own tests in `tests/e2e/`.
- **Find app elements by test id**: `getRegistryId(key)` for actions, dialogs and forms, the field's validator key for a field. Record data (a name in a list) is found by its text inside an element that has an id.
- **Add an id to `TestRegistry` when a test first needs it**, keyed `<record>.<name>`, then put it on the element: `data-testid={getRegistryId("purchaseOrder.finalize")}`. Write its text by the scheme in the header of `src/registry.ts`; `src/registry.test.ts` fails one that breaks it or repeats another. Land the id in Carbon before the test that uses it: an id does nothing on its own.
- **Drive through the app, check in the database.** Actions use `app` and `ui`; questions read `db`, Carbon's API signed in with the service role key. That key can write, so only questions use `db`, and they only read: every change goes through the app.
- **Filter every question by `company.id`** (and the record's own id). Some tables have no `companyId`; reach those through a row that has one.
- **Put queries in a record**, not in a test. A test reads `await part.cost()`.
- **Say whether a tap submits.** `tap({ waitForSubmission: true })` for a button that posts a form (saves, approves, receives); plain `tap()` for one that only opens a dialog or drawer in the page (Add Line Item, Finalize, Post). `ui` waits for that submission, not for any request: the page loads data on its own too. Waiting for a submission that never comes fails after 30 seconds.

## Ask First

- Renaming or removing an id: tests outside this repository use it.
- Adding a dependency or an export.

## Never

- Type a test id as a string at the element. The `no-literal-test-id` check (`@carbon/checks`) fails it.
- Find an app element by its label, text, CSS or role.
- Sleep or wait for a fixed time. Wait for `ui.idle()`, a submission's answer, or a locator.
- Import `@carbon/testing/helpers` from app code: it loads e2e and the API client.

## This checkout's own tests

A test in `tests/e2e/**/*.e2e.ts` imports from `@carbon/testing/helpers` and uses `{ session: "user" }`, the signed-in session the official runner saves. The runner finds and runs these beside its own tests; nothing here lists them.

## What a test needs from where it runs

`test` reads three settings: `CARBON_TEST_API_URL` and `CARBON_TEST_SERVICE_ROLE_KEY` (Carbon's API; tests never connect to Postgres, since a hosted instance exposes only the API) and `CARBON_TEST_EMAIL` (a user that signs in without a password and belongs to one company). The runner sets them, from the checkout's `.env.local` by default.

A suite runs e2e from this package's own install: `test` registers with that copy of e2e, so a second copy would never see the tests.

Each run makes new records with unique ids in that company and leaves them there.

## Validation Commands

```bash
pnpm exec turbo run typecheck test --filter=@carbon/testing
```

## Cross-References

- `.claude/rules/conventions-ui.md` → Test ids: the scheme and its rules
- `.claude/rules/conventions-forms.md` → Test ids: form fields
