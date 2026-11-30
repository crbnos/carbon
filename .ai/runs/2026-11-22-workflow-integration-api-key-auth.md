# Run: workflow integrations — API-key sign-in, Shippo as the first piece

Spec: `.ai/specs/2026-11-22-workflow-integration-api-key-auth.md`.
Plan: `.ai/plans/2026-11-22-workflow-integration-api-key-auth.md`.
Research: `.ai/research/2026-11-22-activepieces-non-oauth-auth.md`.
Branch: `naveenkash/workflow-api-key-auth`, stacked on `naveenkash/shipping-priority-queue` (PR #2285).

## Decisions

| Question | Answer | By |
|---|---|---|
| Which non-OAuth kinds | `SECRET_TEXT`, `BASIC_AUTH`, `CUSTOM_AUTH` | user |
| Reconnect | Replace the credential on the same row, no identity check | user |
| New dependency | `@activepieces/piece-shippo` `0.1.8` | user |
| Shippo key | Reuse the native card's `apiKey` | user |
| Pieces with no `outputSchema` | Row `outputs` | user |
| Proof of the pasted form | Unit tests; browser test with the first pasted piece | user |
| Shippo actions | All three, `additional_line_items` omitted | user |
| Card Install, Shippo connection option, no-key state, refusal copy | The recommended answers | user delegated |

## Verification

| Gate | Result |
|---|---|
| `pnpm --filter @carbon/jobs typecheck` | pass |
| `pnpm --filter @carbon/ee typecheck` | pass |
| `pnpm exec turbo run typecheck --filter=erp` | pass (not cached) |
| `pnpm --filter @carbon/jobs test` | 96 files pass, 8 skipped |
| `pnpm --filter @carbon/ee test` | 193 files pass, 1 skipped |
| `pnpm --filter @carbon/checks test` | 61 files pass, after one fix (below) |
| `pnpm run check:workflow-catalog` | ok, 10 integration steps |
| `pnpm exec linguito check` | exit 0 |
| Biome on the changed files | clean |

Red checks: making the native source skip its connection-id guard turned
`integration.test.ts` red. Changing the OAuth value to `{ accessToken }` turned
`piece-auth.test.ts` red. Both changes were reverted.

Scratch proof (not committed): the real Shippo piece ran `find_order` with
`pieceAuthValue("SECRET_TEXT", <dummy key>)`. Shippo answered
`401 {"detail":"Token does not exist"}`, so the key reached Shippo in the
`ShippoToken` header. `checkCredential` with the piece's own `validate` refused the
same key (`Invalid Api Key`).

## Fixes made during the run

1. `pnpm add` re-resolved 268 lines of unrelated lockfile entries. The lockfile was
   restored, and only the 3 Shippo entries were added. `pnpm install --frozen-lockfile`
   passed.
2. `no-unmounting-dialog` flagged the credential modal: it unmounted as it closed. The
   modal now stays mounted and takes an `open` prop.

## Not done

1. A live Find Order run. It needs a running stack and a `shippo_test_` key on the
   Shippo card.
2. A browser test of the pasted-credential form. No allowlisted piece uses it yet.
3. Glossary: 26 strict hits fall on the new strings (`Company` in a Shippo address
   field, `Buyer`, `Accept`). Most of them are false matches on a non-domain sense.
   Fixing them is a review step, not a fill (`check-glossary.mjs`).

## Carried in from the parent branch

The catalog regeneration also added 9 entity columns that the parent branch never
regenerated: `shipByDate`, `rejectedAtInspection` and the shipment delivery and ETA
columns. Their labels were also missing from the `.po` files. Without them,
`check:workflow-catalog` fails.
