# End-to-end tests

Carbon's end-to-end tests drive the app in a browser and check what it saved through Carbon's API. They are written with `@carbon/testing` (`packages/testing`): the test ids the app renders, `ui`, `defineRecord` and `test`.

| Folder | What it holds | In git |
| --- | --- | --- |
| `*.e2e.ts` | This checkout's own tests. A fork adds its tests here. | yes |
| `.harness/` | The official Carbon suite and the runner, cloned here by people who have access to it | no (ignored) |

The official suite runs this checkout's own beside its own, against this checkout's stack (`crbn up`):

```bash
cd tests/e2e/.harness && pnpm e2e
```

A test here imports from `@carbon/testing/helpers` and signs in through the `"user"` session the runner saves:

```ts
import { expect, test } from "@carbon/testing/helpers";

test("my-fork.part: …", { session: "user" }, async ({ ui, db, company }) => {
  // drive the app with `ui`, check with `db`
});
```

See `packages/testing/AGENTS.md` for how to write one.
