# Bugfix run: a same-currency payment with a rounding residual is never pushed

- Date: 2026-12-09
- Mode: fully-autonomous
- Branch: `fix/eng-387-same-currency-payment-push` off `origin/main` `6a5ca74333`.
- Request: a payment in the company's base currency that pays an invoice or bill in full is never pushed to the accounting provider. Sync Activity shows it as Skipped with "unsupported FX or non-cash principal".
- Phase plan: root-cause [done before this run; confirmed against the code below] · instrument [skip: the cause is deterministic] · fix [run] · test [skip: no UI change; the red→green proof covers it] · commit [run: explicit ask]

## Worked example

- The company uses its base currency with 2 decimal places.
- A purchase invoice has 2 lines: 30.00 and 20.8333. Its base balance is 50.8333. Carbon shows the total as 50.83.
- A payment of 50.83 pays the invoice in full.
- `allocatePaymentFunding` applies the full remaining base balance (50.8333) against cash of 50.83.
- `calculateSettlementFx` stores the rounding residual of 0.0033 as `fxGainLossAmount` (AP: applied − source base; AR: source base − applied).
- `planPaymentPush` skips a settlement when `fxGainLossAmount !== 0` or `sourceAmount !== appliedAmount`. Both are true, so the push never happens.

## Root cause (confirmed against the code)

- `packages/utils/src/payment-funding.ts`: when the payment closes the target (`units === remainingUnits`), `appliedAmount` is `remainingBase`, not the cash amount.
- `packages/database/src/accounting-currency.ts` `calculateSettlementFx`: at rate 1 the source base is the cash amount, so the stored FX is the rounding residual.
- `packages/ee/src/accounting/core/payment-syncer.ts` `planPaymentPush`: the FX gate refuses any nonzero residual.
- At exchange rate 1, only rounding makes this residual. A full payment rounds the base balance to the currency decimals, so the residual is at most half a minor unit. A partial payment has applied = cash, so it has no residual.

## Decisions

- Fix design: given by the request; not changed. A settlement is pushable for `sourceAmount` when the payment rate and the settlement target rate are 1, and both `appliedAmount − sourceAmount` and `fxGainLossAmount` are less than one minor unit. All other gates stay.
- Decimals source: the loader reads `currency.decimalPlaces` for the payment currency in the company's group. It uses one query, with the group from a `company` subquery (the shape of the reason-account read in `providers/rillet/entities/shared.ts`).
- Existing helper: `loadCurrencyDecimalPlaces` (`providers/rillet/entities/shared.ts`) does the same read. The run does not use it. It lives in a provider folder, it throws a Rillet error message, and the base syncer must not depend on one provider.
- Missing currency row: the loader gives `null`. The plan then allows no residual, so the payment keeps today's Skipped result. A payment with no residual still pushes, as it does today.
- Minor-unit compare: `round(Math.abs(residual) * 10 ** decimals) < 1`. `round` (`@carbon/database/precision`) removes the float noise at `SCALE`, so a residual of 0.01 counts as 1 minor unit.
- No migration: Retry moves Skipped to Pending, and the retry plans again with the new rule.

## Phase log

- root-cause: HIGH. The request's diagnosis matches the code at the lines above.
- fix, red: `vitest run src/accounting/core/payment-syncer.test.ts` failed 7 of 41 tests. Each new push case returned `skip: "Payment pay_1 has unsupported FX or non-cash principal — outbound FX payment push is not supported"`.
- fix, red (provider seam): the 3 new `payment-push.test.ts` cases returned `status: "skipped"` on the old `payment-syncer.ts`.
- fix, green: the same 2 files pass, 80 of 80 tests.
- Mutation checks: without the `companyGroupId` subquery, the 3 provider cases fail. Without `round`, the 50.82 case pushes and fails.
- Gates: `@carbon/ee` typecheck PASS. `@carbon/ee` suite PASS (202 files, 3216 tests). Conformance (`src/run.test.ts`) PASS.
- Integration, first run: 4 of 5 tests failed with `Payment account class does not match its posting role`. The payment posting books the residual as realized FX. `createCompany` points both FX defaults at an asset account. The test now gives the company its own FX gain and FX loss accounts.
- Integration, green: `payment-push-rounding.ee.test.ts` passes 5 of 5. With `payment-sync.ee.test.ts`, `payment-tombstone.ee.test.ts` and `accounting-sync-retries.test.ts`, 39 of 39 pass.
- Integration, red: on the old `payment-syncer.ts`, 4 of 5 fail with `expected [] to deeply equal [ { …(7) } ]`: Xero gets no payment. The foreign-currency test passes on both versions.
- Integration, mutation: without the `companyGroupId` subquery, the decimals test fails.
- Stack: each `crbn test` run removed its own test stack. `crbn down` in this worktree stopped nothing that was running.

## Integration cases

| Case | Test | Result |
| --- | --- | --- |
| I1 AP | a payment in full of a bill whose base balance has more decimals pushes its cash | Xero gets 50.83; the operation is Completed; the mapping is linked |
| I2 AR | a receipt in full of an invoice whose base balance has more decimals pushes its cash | Xero gets 50.83 against the invoice |
| I3 Retry | a payment Skipped for its rounding residual before the fix pushes its cash on Retry | Skipped with the old message, then Pending, then Completed |
| I4 Decimals | a payment's minor unit comes from the currency of its company's group | the group's USD has 0 decimals; Xero gets 51 |
| I5 Foreign | a payment in a foreign currency is still parked as Skipped | EUR at rate 1.1; Xero gets nothing |

- The tests post the documents and the payment through `post-purchase-invoice`, `post-sales-invoice` and `post-payment`. The Draft payment rows come from `seed`, as in `tests/helpers/documents.ts`.
- I3 makes the old Skipped state with the real `claimPendingOperations` and `skipOperation` calls and the old message.
- The tests do not assert `fxGainLossAmount`. A second change on another branch changes how the payment journal books the residual.

## Outcome

- READY. Commit follows.
