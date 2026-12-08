# @carbon/parity

Shows that a replacement behaves as the original did. It is the check every step
of removing Supabase passes before its pull request: record what the Supabase
path does, replay the same requests against the new path, and compare responses
and row changes.

```bash
cd packages/parity

# 1. Record: a proxy in front of the original. Point clients (an app's
#    SUPABASE_URL, the e2e suite, curl) at :54399 and use the stack normally.
pnpm parity record --upstream http://localhost:54321 --port 54399 --out corpus.jsonl

# 2. Replay the corpus against each path, capturing row changes in the tables
#    the capability writes. Reset the database between the two runs.
pnpm parity replay --corpus corpus.jsonl --target http://localhost:54321 --out reference.jsonl \
  --header "apikey=$KEY" --header "authorization=Bearer $KEY" \
  --db-url "$SUPABASE_DB_URL" --table public.unitOfMeasure
pnpm parity replay --corpus corpus.jsonl --target http://localhost:4000 --out candidate.jsonl ...

# 3. Compare. Exits 1 on any difference not accepted.
pnpm parity diff reference.jsonl candidate.jsonl --accept accepted.json --report report.md
```

## What counts as the same

- **Minted values are masked, links between them are not.** Ids, tokens and
  timestamps differ on every run. Each distinct id in a case gets a placeholder
  numbered by first use (`<id#1>`), across the response and the row changes. A
  response that names a row the request did not insert still differs.
- **Row changes are compared as sets per table.** They are diffed from one
  `REPEATABLE READ` snapshot to the next. A recording has none, so recording
  against replay compares responses only.
- **Only some response headers are compared:** content type, location, range,
  caching, auth challenge, disposition, and cookies (names and attributes, not
  values). The rest describe the deployment, not the behavior.
- **Accepted differences are explicit.** `accepted.json` is a list of
  `{ "id": "<case glob>", "path": "<path glob>", "reason": "..." }`. Each one is
  a decision for the pull request to explain.

## Hooks

`--hooks run.ts` loads a module whose default export is a `Hooks` (see
`src/types.ts`). It covers what one capability needs beyond the defaults: a
`prepare` that gives each replayed request fresh credentials, paths to `ignore`,
other `compareHeaders`, an `idKey` pattern, or `unorderedArrays` for endpoints
that promise no order.

## Limits

- Plain HTTP only. Bodies are buffered, so streams and websockets (Realtime)
  pass through `record` unrecorded.
- Cases run in order, one at a time, because they share the database. A corpus
  should clean up after itself, or the database should be reset between runs.
- A recording redacts credentials unless `--keep-secrets` is passed. Only use
  that for a corpus that never leaves the machine.
- Snapshots read whole tables, so list only the tables a capability writes.
