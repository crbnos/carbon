# @carbon/parity

Record, replay and diff HTTP traffic and row changes, to show a replacement for a Supabase capability behaves as the original did. Usage and what "the same" means: `README.md`.

## The rules are the test titles

```bash
cd packages/parity && pnpm exec vitest list
```

## Rules no test proves yet

- `snapshot` reads every listed table in one `REPEATABLE READ` transaction.
- `replay` sends cases in file order, one at a time.

## Where to start reading

- `src/normalize.ts`: what is masked, and how ids stay linked within a case.
- `src/diff.ts`: how two runs are compared and accepted differences applied.
