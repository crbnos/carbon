# Bugfix run: a same-currency payment books its rounding difference as realized FX

- Date: 2026-12-09
- Mode: fully-autonomous
- Request: A payment in the same currency as its invoice can post a "Realized FX Gain" or "Realized FX Loss" line. No exchange rate changed, so the difference is rounding, not FX. Second symptom: when Account Defaults point Realized FX Gain and Realized FX Loss at the same account, a payment that books FX cannot be posted ("Payment account class does not match its posting role").
- Phase plan: root-cause [skip — the brief is a proven diagnosis, confirmed against the code below] · instrument [skip — deterministic, no runtime state] · fix [run] · test [skip — the main agent runs the browser test] · commit [run — explicit ask]

## Decisions

- Entry point: Phase 3 (fix). The brief holds a proven root cause. The table below confirms each claim against the code.
- Stored data: no change. `fxGainLossAmount` stays the carrying-value difference. The aging and refund SQL read it to compute cash base.
- Rounding line sign: the line takes its side from the sign of the net (a gain credits, a loss debits), as the FX lines do. Its stored sign follows the Rounding Account's class, as the discount line follows `discountAccountClass`. The seeded Rounding Account (7050) is Expense, so a fixed `revenue` type for a gain would store a credit as a debit. The builder takes `roundingAccountClass` for this.
- Rate comparison: `equals(sourceExchangeRate, targetExchangeRate)`, as `.claude/rules/numeric-precision.md` asks.
- Class reader: `readDiscountAccountClasses` also reads the Rounding Account's class now, so it becomes `readPaymentAccountClasses`.
- Processor fee read-back: `postedProcessorFee` finds the fee as the one line the builder does not describe. "Rounding" joins `PAYMENT_BUILDER_DESCRIPTIONS`. Without it, the void of a payment with a fee and a Rounding line fails before the cutover.
- Browser test: skipped — the main agent runs it.

## Brief confirmed against the code (6a5ca74333)

| Claim | Where |
| --- | --- |
| A full payment releases the whole remaining base (50.8333) against cash 50.83 | `packages/utils/src/payment-funding.ts`: `principalBase = closesTarget ? availablePrincipalBase`, then `appliedAmount = units === remainingUnits ? remainingBase` |
| The 0.0033 gap is stored as `fxGainLossAmount`, positive is a gain for AR and AP | `calculateSettlementFx`, `packages/database/src/accounting-currency.ts:73` |
| Every application's FX goes into one `totalFxImpact` and one FX line | `packages/database/src/build-payment-journal.ts:393` and `:447-464` |
| One account for both FX defaults fails one class pair | `expectedAccountClasses`, `apps/erp/app/modules/invoicing/invoicing.service.ts:16514`; it checks every id that is on a journal line |
| A pulled payment is allocated again when it posts | `postPaymentTransaction` reads the Draft settlements and calls `allocatePaymentFunding` (`invoicing.service.ts:16391`); `planPaymentDraft` writes the Draft at `toBaseAmount(50.83)` with 0 FX |
| A void reverses every stored payment line | `postPaymentTransaction` void branch negates every `journalLine` of the payment; before the cutover it negates `rebuildPaymentJournal`, which calls the same builder |

## Phase log

- fix: done. The red and green runs are below.

### Red: the tests on main code, before the fix

| Test | Failure on main |
| --- | --- |
| Builder, 12 new cases | The residual lands on `fxgain` or `fxloss`: `+ "fxgain", 0.0033, "Realized FX Gain"` |
| I1 sub-cent bill | `+ fx-gain 0.0033 "Realized FX Gain"` where the test expects `rounding -0.0033 "Rounding"` |
| I2 sub-cent sales invoice | `+ fx-loss 0.004 "Realized FX Loss"` |
| I3 one account for both FX defaults | `Error: Payment account class does not match its posting role` |
| I5 void | `+ fx-gain -0.0033 "VOID: Realized FX Gain"` |
| I7 pulled payment | `+ fx-gain 0.0033 "Realized FX Gain"` |
| I8 void before the cutover, with a fee | `+ loss -0.00303 "VOID: Realized FX Loss"` |

3 tests pass on main and after the fix, as guards:

- I4: a gain default of the wrong class still refuses an FX gain.
- I6: the AP tie-out reads 0 after a sub-cent bill is paid.
- The funding case: a 50.83 payment of a 50.8333 payable stores 0.0033 as `fxGainLossAmount` and leaves nothing on account.

### Green: after the fix

- `@carbon/database` unit tests: 70 files, 1271 tests pass.
- `@carbon/utils` unit tests: 65 files, 1278 tests pass.
- `tests/integration/invoicing/post-payment/` and `invoice-settlements.test.ts`: 11 files, 101 tests pass.
- Every other integration file that reaches payment posting: 37 files, 226 tests pass.

### Found, not fixed

- The deposit-refund branch computes FX from gross cash and the refunded carrying value. A scratch build shows a same-rate final refund (100 EUR at 3, refunded as 50 + 50) books 0.00001 to Realized FX Loss.
- 2 contract postings in `invoicing.service.ts` compute realized FX as a carrying difference, with no test that the rates differ: `planContractInvoiceLine` (`credits.fx`, from `movementCredits` in `packages/database/src/contract-position.ts`) and the contract credit legs (`fx`). This run did not prove that either one books a same-rate residual.

## Follow-up: one account as both FX defaults

The acceptance criterion covers gains too: one Expense account set as both FX defaults must post an FX gain.

### Decisions

- Class check: if the gain and loss defaults name one account, that account may be Revenue or Expense for either FX line. Two different accounts keep gain → Revenue and loss → Expense.
- FX line sign: the builder signs each FX line by its account's class (`fxGainAccountClass`, `fxLossAccountClass`), as it signs the discount and Rounding lines. Without a class it keeps the old types (`revenue`, `expense`), so a journal with correctly classed FX accounts does not change. A fixed `revenue` type would store a gain on an Expense account as a debit, because the trial balance reads `journalLine.amount` by account class (`20261103183216_trial-balance-account-activity.sql`).
- `apps/erp/app/modules/invoicing/AGENTS.md`: the line that called `fxGainLossAmount` a generated column now says what the column stores. Migration `20260908021155` dropped the expression.

### Red: at 413f777272, before the follow-up

| Test | Failure |
| --- | --- |
| Builder: an FX line on one account set as both FX defaults is stored by its class (Expense) | `- "amount": -10` / `+ "amount": 10` |
| Builder: the same, (Revenue) | `- "amount": -8.33333` / `+ "amount": 8.33333` |
| A gain with both FX defaults on one Expense account | `Error: Payment account class does not match its posting role` |
| A loss with both FX defaults on one Revenue account | `Error: Payment account class does not match its posting role` |

The shared Asset account case (rate 1 and rate 1.2) is refused before and after, as a guard.

### Green: after the follow-up

- `@carbon/database` unit tests: 70 files, 1273 tests pass.
- Integration: `post-payment/`, `invoice-settlements.test.ts`, `activate-accounting/`, `accounting-sync/`, `invoice-void-paid.test.ts`, `ramp-sync-payment.test.ts` and `ramp-payment-requests.test.ts`: 40 files, 230 tests pass.

## Follow-up: review of 555b6be6d0

### Decisions

- Rate test: the builder compares the 2 rates exactly, as it does for deposit refunds and current cash. `equals` used an absolute tolerance of 1e-6. A weak base currency has tiny foreign-per-base rates, so 0.00072 and 0.0007205 passed as equal and a real 9,638.36842 loss went to Rounding.
- Rounding cap: an equal-rate difference is rounding only up to a limit. The limit is half a minor unit of the payment currency at that rate, plus one base step (1e-5), plus `EPSILON`. A larger difference keeps the FX treatment; the builder does not refuse it.
- The extra base step covers the cash's own conversion to 5 places. Example: a carrying value of 0.05 at 1.1 shows 0.06 EUR. 0.06 EUR at 1.1 is base 0.05455, so the difference is 0.00455. Half a cent at 1.1 is only 0.0045454.
- Decimals: the builder takes `currencyDecimals`. The posting passes the payment currency's `decimalPlaces`. The rebuild reads `decimalPlaces` for every payment currency in 1 query. The datasets helper reads the USD row of `currencies` in `seed-data.ts`, which bootstrap writes.
- Rounding Account class: if the journal books a Rounding line, the posting refuses a Rounding Account that is not Revenue or Expense: "Set a Revenue or Expense account as the Rounding Account in Account Defaults."
- Missing class: the builder now says "Set an active posting account of this company group as the Rounding Account in Account Defaults."
- `createInvoicedCompany` keeps its Rounding default. No test needed a change, and every file that uses the helper passes.

### Red: at 555b6be6d0

| Test | Failure |
| --- | --- |
| a receipt of 10000 at a tiny rate that moved books its difference to realized FX | `+ "rounding", 9638.36842` where `"fxloss"` is expected |
| a receipt of 100000 at a tiny rate that moved books its difference to realized FX | `+ "rounding", 49019607.84314` |
| an equal-rate difference past half a minor unit keeps the FX treatment (AR true, rate 1.1) | `expected +0 to be -8.33636` |
| an equal-rate difference past half a minor unit keeps the FX treatment (AR false, rate 1) | `expected +0 to be 0.00502` |
| a rounding difference on an account with no class refuses to build | `got 'The Rounding Account has no class.'` |
| a payment that books a Rounding line refuses a balance-sheet Rounding Account | `promise resolved ... instead of rejecting` |

These cases pass before and after, as coverage:

- the 2 cases inside the cap;
- the 5 payment shapes (AR refund, AP refund, reimbursement payout, AR deposit applied, AP prepayment applied);
- the Asset, Liability and Equity Rounding Accounts;
- the new debits-equal-credits check on the prior-credit case.

### Green: after the review fixes

- Builder test files: 80 tests pass. `@carbon/database` unit tests: 70 files, 1287 tests pass. `@carbon/database` typecheck passes.
- `@carbon/content` tests: 16 pass.
- Integration, the review's list: 40 files, 231 tests pass.
- Integration, the other payment and `createInvoicedCompany` files: 19 files, 167 tests pass.

## Follow-ups, out of scope

- 3 rebuild paths build a journal again from stored settlements. They now book an old same-rate residual to Rounding, although its journal posted it to FX before this change:
  - `unapplyForceDeleteSettlements` (about `invoicing.service.ts:21523`);
  - the void of a payment before the cutover (about `:15689`);
  - the force delete of a payment before the cutover (about `:22469`).
- The deposit-refund branch of `buildPaymentJournal` (about `:436`) still books an equal-rate residual to FX.
- Contract invoice FX (`planContractInvoiceLine`) and the contract credit legs still refuse one account set as both FX defaults.

## Outcome

- Committed on `fix/eng-387-rounding-residual-journal` in 6 commits: the Rounding line and its wiring, the FX class check, one account as both FX defaults, the rate test and cap, the Rounding Account class, and the docs.
- The pre-commit dataset check ran its pure validation. Its database half skipped: this worktree has no `.env.local`.
