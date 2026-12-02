# @carbon/testing

The helpers Carbon's end-to-end tests are written with, and what the app shares with them. No tests, records or runner live here: they are in `e2e/ui/` (see `e2e/ui/README.md`).

| Export | What it is | Who imports it |
| --- | --- | --- |
| `@carbon/testing` | `getTestId(kind, name)` for test ids, over the names in `TestRegistry`, and `appStateAttributes`. No imports of its own. | the app and tests |
| `@carbon/testing/helpers` | `form`, `TestFormInput`, `any`, `test` and `expect` (e2e's, with `ui` in every test), `faker`, `defineRecord`, `bindCreate`, `bindRecord`, `unique` | tests and records |

| Layer | File | What it does |
| --- | --- | --- |
| `ui` | `src/ui.ts` | Fills fields and forms by test id, presses buttons by name; reads what a page shows by text, role and name; waits for the app to be idle before each step and for a submission's answer after a submit |
| `defineRecord` | `src/record.ts` | Declares one record: how it is made (`create`), what a user can do to it (`actions`) and, under `assert`, what its pages must show |
| `test` | `src/helpers.ts` | e2e's, with `ui`; a suite extends it with its records as `carbon` |

## How a record and a test read

```ts
type PartInput = TestFormInput<typeof partValidator>;
const newPart = form<PartInput>("part");

export const part = defineRecord({
  name: "part",
  async create({ app, ui }, input: PartInput = {}) {
    const entered = {
      id: unique("P").replace(" ", "-"),
      name: faker.commerce.productName(),
      description: faker.commerce.productDescription(),
      ...input
    };
    await app.open("/x/part/new");
    await ui.save(newPart, entered);
    return { id: await ui.recordId("part"), entered };
  },
  actions: (part, { app, ui }) => ({
    async setCost(cost: CostInput) { /* … */ },
    assert: {
      async hasName(name: string) {
        await app.open(`/x/part/${part.id}/details`);
        await ui.in("region", "Properties").sees(name);
      }
    }
  })
});

const test = base.extend<{ carbon: Carbon }>({
  carbon: async ({ app, ui }, use) => {
    await use({ part: bindCreate(part, { app, ui }) });
  }
});

test("my-fork.part: a part keeps its name", { session: "user" }, async ({ carbon }) => {
  const part = await carbon.part.create({ name: "Graded part" });
  await part.assert.hasName("Graded part");
});
```

## Always

- **Keep tests and records out of this package.** It holds what every suite shares; the tests and records are in `e2e/ui/`.
- **Fill a form by its test id**, `ui.save(newPart, { … })`: the form by its name in `TestRegistry`, a field by its validator key.
- **Press what is not a field by what it reads**: `ui.press("Finalize")`, and `ui.press("Finalize", { saves: true })` for the press that posts. `ui.type(label, value)` and `ui.choose(label, value)` are for a box or list that is in no form of its own, `ui.enter(row, column, value)` for a cell of a grid. Give a button an `action` id only when its name cannot single it out, or two screens give it different names. An open dialog hides the page behind it, so its button needs no `dialog` id to be found.
- **Read the app as a person does**, with no test id: `ui.sees("Posted")` for a text on the page, `ui.status().sees("Posted")` inside a part of the page by its role and name, `ui.in("listitem", { holding: name })` for the line that holds a text. When a page has no name for the part a check needs, give it one a screen reader would use too (`role="group"` with an `aria-label`), never an id. `ui.status()`, `ui.properties()` and `ui.line(text)` are the parts every record page has; `ui.in(role, name)` reaches any other.
- **Add a name to `TestRegistry` when a test first needs it**, `<record>.<verb>` under its kind, then put it on the element: `data-testid={getTestId("action", "purchaseOrder.finalize")}`. Add it in the same change as the test that uses it: the `unused-test-id` check (`@carbon/checks`) fails a name no element has or no test uses.
- **Do and check what a person would.** A test opens a page, clicks, types and reads what the page shows: `ui.form("supplier").shows(entered)`, `ui.status().sees("Posted")`. There is no database here: what no page shows is tested in `e2e/database`.
- **Let a picker choose for itself** where the test does not care: `supplierTypeId: any`. `ui.save` returns what it entered, with what was picked.
- **Fill the whole form**, as a user would. A record's `create` makes up with `faker` what the test does not say, and returns it as `entered`; a test proves the app kept it: `await part.assert.matches(part.entered)`. Leave at the form's default what decides what happens next (currency, tracking, storage, tax): a test that needs another says so. Quantities and prices a test checks are written in the test. faker repeats itself, so wrap a value that must be new: `unique(faker.company.name())`. Emails and websites are on `example.com`, so nothing is sent to anyone.
- **Take a form's input from the app's validator**: `type PartInput = TestFormInput<typeof partValidator>` (import the validator with `import type`), then declare the form once by its name, `form<PartInput>("part")`. The id goes on the `ValidatedForm`, next to the validator: `data-testid={getTestId("form", "part")}`. `ui.save(newPart, { … })` fills and saves it, and a record takes `PartInput`. Never write its fields or enums again.
- **Say whether a tap submits.** `saves: true` (`tap({ waitForSubmission: true })` on an action) for a button that posts a form (saves, approves, receives); a plain press for one that only opens a dialog or drawer in the page (Add Line Item, Finalize, Post). `ui` waits for that submission, not for any request: the page loads data on its own too. Waiting for a submission that never comes fails after 30 seconds.

## Ask First

- Renaming or removing an id: a fork's tests use it.
- Adding a dependency or an export.

## Never

- Type a test id as a string at the element. The `no-literal-test-id` check (`@carbon/checks`) fails it.
- Give an element a test id so a test can read it. An id is for what a test fills, and for the few buttons no name singles out.
- Find an element by CSS. If a check cannot be written with text, role or name, add `ui.css(selector)` with that check, as the last resort; it is not there until one needs it.
- Sleep or wait for a fixed time. Wait for `ui.idle()`, a submission's answer, or a locator.
- Import `@carbon/testing/helpers` from app code: it loads e2e.

## Where the tests are

A test is an `e2e/ui/**/*.e2e.ts` file. It imports `test` and `expect` from `e2e/ui/test.ts`, which has every record as `carbon`, and uses `{ session: "user" }`, the session `onboarding.setup.e2e.ts` saves. Nothing lists the files: the config finds them.

## What a test needs from where it runs

`test` reads `CARBON_TEST_SEED` (faker's). `e2e/ui/e2e.config.ts` sets it, with `CARBON_TEST_MES_URL` and `CARBON_TEST_EMAIL` (a user who belongs to one company; the run signs them in through the login page with the `DEV_BYPASS_EMAIL` shortcut), from the checkout's `.env.local` by default, and starts the built ERP and MES in production mode for the run.

A suite runs e2e from this package's own install: `test` registers with that copy of e2e, so a second copy would never see the tests.

Each run makes new records with unique ids in that company and leaves them there.

## Validation Commands

```bash
pnpm exec turbo run typecheck test --filter=@carbon/testing
```

## Cross-References

- `.claude/rules/conventions-ui.md` → Test ids: the scheme and its rules
- `.claude/rules/conventions-forms.md` → Test ids: form fields
