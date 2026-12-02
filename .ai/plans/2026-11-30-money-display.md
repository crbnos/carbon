# Money display: dimmed decimals, a single symbol rule, no animated digits

Branch `feat/money-display`, in a new worktree off a freshly fetched `origin/main`.
This plan was drafted in Plan mode against a local `main` that is 158 commits behind `origin/main`.
Every count below gets taken again in the worktree; step 0 does that.

## Findings that shape the plan

- `apps/erp/app/components/Money.tsx` already exists.
  - It takes an optional `currencyCode`, renders "—" for null and calls `formatter.format` (15 importers).
  - `modules/sales/ui/Contracts/ContractMoney.tsx` is a byte-for-byte copy of it.
  - `Rentals/RentalMoney.tsx` re-exports it. The two together have about 29 importers.
  - Plan: rewrite `Money.tsx` in place, rename its prop to `currency` and make it required, and fold `ContractMoney` and `RentalMoney` into it.
- `MotionMoney`:
  - 8 importers: the share quote page, the Quote, Sales Order, Contract, Contract Confirm, Rental, Sales Return and Purchase Return summaries, about 70 sites in all.
  - `motion-number` is imported only by `MotionMoney.tsx` and declared only in `apps/erp/package.json`.
- `MetricCard`:
  - 6 dashboards use it. Only `InvoicingDashboard` passes money: 4 tiles, full base amounts.
  - Every other tile is a count, or `avgDaysToClose`. Phone tiles that have `to` are wrapped in a `<Link>`.
- `useCurrencyFormatter`:
  - 165 calls in `apps/erp`, about 60 of them with no `currency`.
  - About 356 `.format()` JSX children in about 101 files.
  - About 19 string uses: `t`, template strings, `helperRight`.
  - About 13 chart formatters.
  - 8 `meta.formatter`, which table footers use.
  - 0 in CSV or accessors.
- MES has one money site: `routes/display+/$workCenterId.maintenance.tsx:169-193`. It uses a raw `Intl` with an inline `maximumFractionDigits:0`.
- No e2e suite or test asserts "US$". `packages/utils/src/format.test.ts` asserts en-US "$" through `formatMoney`, which is unchanged.
- The share quote page:
  - It wraps the page in `CompanySettingsProvider` and `CurrenciesProvider`. It has no `company`, so the hook's base currency falls back to "USD".
  - `unitPriceformatter` (`:751`) ignores the trailing-zeros setting.
- No ERP dev server is listening. The only Vite process is another project on port 5199. Browser verification needs you to start one, or to confirm which server to use.

## Design

### Pure functions (`packages/utils/src/format.ts`, one formatter, extended)

- `currencyDisplay(locale, currency, baseCurrency?) → "narrowSymbol" | "symbol" | "code"`
  - Currency equals base: `narrowSymbol`.
  - Foreign: `symbol`, unless that symbol equals the base currency's narrow symbol; then `code`.
  - No base known (the public share page): `symbol`, which is today's behaviour.
  - Results are cached per (locale, currency, base).
- `moneyFormatOptions` / `rateFormatOptions` take an optional `currencyDisplay` and `signDisplay`. The digit rules are unchanged.
- `moneyParts(formatter, value, { rate, compact }) → { sign, integer, fraction, dim }`, built on `formatToParts`.
  - The `minusSign` part becomes U+2212.
  - `dim` is false for `rate`, `compact` and `0 < |v| < 1`.
  - Zero keeps its fraction, so it renders "$0.00" with the fraction dimmed.
- `plainAmount(value, decimalPlaces) → "1234.56"`: ASCII minus, no symbol, no grouping, padded to the currency's decimals. The headline popover's copy button uses it.
- Tests in `format.test.ts`, a table built with `it.each` over:
  - locales en-US, en-GB, en-IN, de-DE;
  - currencies USD, CAD, EUR, JPY, BHD;
  - values negative, zero, below 1 and rate, plus trailing zeros off;
  - and the symbol cases en-GB + USD base, and en-US + CAD base with CAD and USD.
  - Expected values are literals.

### Hook (`apps/erp/app/hooks/useCurrencyFormatter.tsx`)

- Passes `currencyDisplay(locale, currency, base)`, so strings and `<Money>` agree.
- Adds `signed` as a kind, which maps to `signDisplay: "exceptZero"` so Intl places the "+".
- Adds a small `useBaseCurrency()`: the same non-throwing route-data read, so callers can pass the base currency explicitly.

### `<Money>` (`apps/erp/app/components/Money.tsx`)

- Props: `value: number | null | undefined`, `currency: string` (required), `rate?`, `wholeUnits?`, `compact?`, `signed?`, `className?`.
- null renders "—", as today. 0 renders "$0.00".
- Renders as `tabular-nums whitespace-nowrap`. The decimal separator and fraction sit in a span with an opacity class, so the dimming follows `currentColor` (red and green amounts still work). The level is chosen by measuring contrast: at least 4.5:1 on `bg-card` and `bg-background` in both themes, for foreground, muted and destructive text.
- Adds a screen-reader copy only if the minus glyph reads badly. I'll test this with VoiceOver, not assume it.
- The presentational part is shared so MES can use it: a `MoneyText` that takes parts, in `@carbon/react`. ERP `Money` = hook + `MoneyText`. MES feeds it a whole-units formatter, which also replaces MES's inline digits.

### MetricCard

- Adds an `amount?: { value: number; currency: string }` prop, alongside `value`.
- A money figure:
  - is `<Money wholeUnits>`, `text-2xl` (the design scale has no 22px; `text-2xl` is 24px, and I'll confirm by screenshot), `font-medium tabular-nums`, with no `truncate`;
  - is a `PopoverTrigger` button that opens with click or Enter;
  - its popover shows the exact `<Money>`, and a Copy button showing the `plainAmount` text (built on `copyToClipboard` from `@carbon/react`; strings are `t`).
- The phone link tile stops wrapping the card in `<Link>`. A stretched link in the header (`after:absolute after:inset-0`) keeps the whole tile tappable, and the amount button sits above it at `relative z-10`. So no button is nested inside a link. Count tiles render exactly as today.

### MotionMoney

- Every usage becomes `<Money>`, passing the same `currency`, `rate` and `decimalPlaces`.
- Delete `MotionMoney.tsx` and its barrel entry.
- Remove `motion-number` from `apps/erp/package.json`, then run a bare `pnpm install`.
- The share page keeps `CompanySettingsProvider` and `CurrenciesProvider`. Its `unitPriceformatter` moves to `<Money rate>`, which also fixes the trailing-zeros gap.

### Table totals across currencies (shared table change, needs your approval)

- `ColumnMeta` gets `totalValue?: (row: TData) => number`. When it is set, `aggregateForCol` (`Table.tsx:290`) aggregates `totalValue(row.original)` instead of `row.getValue(columnId)`, for every aggregate function. The existing `formatter` keeps formatting the result.
- PaymentsTable then sets `totalValue: r => toBaseAmount(r.totalAmount, r.exchangeRate)` and a base-currency `formatter`.
- Nothing else changes for existing columns.

### Currency bugs (reproduce each first, against a non-base-currency row)

1. `Payment/PaymentsTable.tsx:56,169-181`
   - Cell: `<Money currency={row.currencyCode}>`.
   - Footer: converts each row to base with `totalValue`, then formats in base.
2. `Dashboard/InvoicingDashboard.tsx:352`: recent payments use `p.currencyCode`.
3. `Memo/MemosTable.tsx:75,187,194`: `memo.amount` is in document currency. Same fix as payments.
4. `SupplierQuote/SupplierQuoteSummary.tsx:354-357`: the row total adds base `unitPrice*qty + shippingCost` to supplier-currency `supplierTaxAmount`. Fix: use base `taxAmount`, which the Tax column already shows.
5. I'll re-check the rest of the ~60 bare calls in the worktree. The explorer cleared the invoice and order tables (their views convert to base), plus `InvoicePaymentsPanel`, `PurchaseOrderSummary`, the quote pricing, projects, service, accounting and the reports.

### Mechanical migration

- A throwaway codemod: a TypeScript AST script in the scratchpad, not committed.
  - It rewrites `{X.format(expr)}` JSX children, where `X` comes from `useCurrencyFormatter({...})`, into `<Money value={expr} currency={…} rate compact wholeUnits />`, carrying over `X`'s options. Bare formatters get `currency={baseCurrency}` from `useBaseCurrency()`.
  - It removes formatters that are no longer used.
- Then I fix the fallout by hand.
- These stay as strings, each listed in the report:
  - `aria-*` and `title`;
  - toasts, `t`/`<Trans>` sentences and `helperRight`;
  - chart axes and tooltips;
  - `<option>` and SVG `<text>`;
  - table `meta.formatter` footers;
  - CSV, sort and search.
- Strings keep the ASCII minus.

### Check: `packages/checks/src/conformance/no-currency-string-in-jsx.ts`

- It sits next to `no-inline-fraction-digits` and is registered in `TS_CHECKS`.
- It uses the TypeScript AST through `typescript5` with `ScriptKind.TSX`, the pattern `service-fn-file.ts` uses. A regex cannot tell a child from an attribute.
- It flags a `JsxExpression` that is a direct child of an element or fragment and contains a `.format(…)` call on an identifier bound to `useCurrencyFormatter(…)` or `formatMoney(…)`.
- By rule it skips children of `<Trans>`, `<option>`, `<text>` and `<tspan>`. Attributes are never children, so they are never flagged.
- Its test feeds in strings, covering a flagged child, an attribute, a `<Trans>` child, `<option>` and a ternary inside a child.
- Baseline target is zero. Any single justified entry gets named in the report.

### Docs and translations

- `.claude/rules/numeric-precision.md`: `<Money>`, the symbol rule, MotionMoney removed, the new check.
- `carbon-design` `foundations.md`: change the line saying KPI values are `text-4xl` (a stale fact).
- `pnpm lingui:extract`, then `/translate` for the new strings.

## Tasks (one commit each, no AI attribution, no push)

- [ ] 0. `git fetch`, then `git worktree add -b feat/money-display .claude/worktrees/money-display origin/main` (the repo's existing worktree location). Copy this plan to `.ai/plans/2026-11-30-money-display.md`. Re-count everything and read `.ai/lessons.md`.
- [ ] 1. `feat(utils): currency symbol rule and money parts`. Run `pnpm --filter @carbon/utils exec vitest run src/format.test.ts`.
- [ ] 2. `feat(erp): one currency symbol rule for every amount` (the hook plus `useBaseCurrency`).
- [ ] 3. `feat(react,erp): Money renders dimmed decimals` (`MoneyText` plus the `Money` rewrite, and fold in `ContractMoney` and `RentalMoney`).
- [ ] 4. `feat(erp): whole-unit headline figures with the exact amount on click` (MetricCard).
- [ ] 5. `refactor(erp): replace MotionMoney with Money`, then delete it, remove the dependency and run `pnpm install`.
- [ ] 6. `feat(erp): table totals can aggregate a per-row value` (after your approval).
- [ ] 7. `fix(invoicing): payments and memos show their own currency`, plus the SupplierQuoteSummary total, plus any further fixes found.
- [ ] 8. `refactor(erp): render amounts with Money`, split into a few commits by module.
- [ ] 9. `refactor(mes): maintenance cost uses the shared money text`.
- [ ] 10. `feat(checks): no-currency-string-in-jsx`. Run `pnpm --filter @carbon/checks exec vitest run src/conformance/no-currency-string-in-jsx.test.ts src/run.test.ts`.
- [ ] 11. `chore(locale): fill money display strings`.
- [ ] 12. `docs: numeric precision describes Money and the symbol rule`.
- [ ] 13. Verify:
  - scoped tests for utils, react, checks, erp and mes;
  - `pnpm run lint`;
  - `pnpm --filter @carbon/checks license-headers`;
  - then once: `pnpm exec turbo run typecheck --filter=erp --concurrency=1`. MES typecheck is scoped too.
- [ ] 14. Browser, desktop and phone, light and dark:
  - invoicing dashboard;
  - payments list;
  - sales order summary;
  - purchase invoice;
  - share quote page.
  - Send the screenshots.

## Added after a second pass

- **Money the inventory missed:**
  - The public supplier-quote share page, `share+/supplier-quote.$id.tsx:629,841,888,914`. It uses 4 raw `Intl` currency formatters, has no `CompanySettingsProvider` or `CurrenciesProvider`, and ignores the configured decimals and trailing zeros. Moving it needs the same loader and provider wiring as the quote share page.
  - `onboarding+/plan.tsx:156`: the Carbon subscription price, a raw `Intl` with inline digits (USD, whole units). It moves to `<Money currency="USD" wholeUnits>`.
- **Indirect formatter calls:**
  - Many are wrapped first: `const money = (v) => f.format(v)` in `ElementPlanLines` and `ContractLineSummary`, `formatMoney` used as a variable name, and formatters passed down as props (the share-page `LineItems`).
  - The codemod and the check must follow helpers one hop inside the file.
  - Formatters passed as props cannot be traced without the type checker. The check doc says so, and the migration finds those by hand (lesson 1067: a check is only as good as its source).
- **Table footers** stay plain strings through `meta.formatter`, so they would not dim like the cells above them. Proposal: when `meta.currency` is set, `AggregateSelector` renders `MoneyText`. This goes with decision 1.
- **Copy-paste:** a table amount selected and copied now carries U+2212. Excel and Sheets read it as text, not a negative number. Only the headline popover offers a plain copy. Decide whether to accept that or add a copy handler.
- **Docs:** update `.claude/skills/carbon-design/references/foundations.md:144` (MetricCard `text-4xl`) together with `numeric-precision.md`.
- **Worktree setup:** before any tests, lingui or dev server, it needs a bare `pnpm install` (no global virtual store, lesson 4487) and the env files copied (lesson 2479).
- **Reuse:** the popover's copy button should reuse `@carbon/react` `Copy` if it can show the plain number. Otherwise use `copyToClipboard`.

## Revised after the composition and React performance review

- **One `kind` prop on `<Money>`, not three booleans.**
  - `rate`, `wholeUnits` and `compact` exclude one another, and booleans would let a caller write `rate compact`.
  - `<Money>` takes `kind?: "amount" | "rate" | "whole" | "compact"`, default `"amount"`, and maps it onto the hook's existing options.
  - `signed` stays a boolean, because it combines with any kind.
- **MetricCard stays money-agnostic.** There is no `amount` mode prop. The caller composes `value={<HeadlineMoney value={ar.total} currency={baseCurrency} />}`.
  - `HeadlineMoney` is its own explicit variant, next to `Money`: whole units, `text-2xl`, and a popover with the exact `<Money>` and Copy.
  - MetricCard changes only two things, both for every tile:
    - the phone tile uses a stretched link instead of wrapping the card, so any interactive value is legal;
    - the value is no longer `truncate`d.
  - Count tiles keep their size because the money size lives in `HeadlineMoney`.
- **Display-only layering stays explicit:**
  - `MoneyText` (`@carbon/react`): parts in, markup out, no hooks;
  - `Money` (ERP): the hook plus `MoneyText`;
  - `HeadlineMoney` (ERP): `Money` plus the popover.
  - MES uses `MoneyText`.
- **One formatter per kind, not one per cell.**
  - The hook's `useMemo` builds a new `Intl.NumberFormat` for every mounted `<Money>`, which means hundreds per table.
  - A module-level cache in the hook, keyed by locale, currency, decimals, minimum decimals, kind, sign and display, returns a shared instance. `currencyDisplay` is cached the same way.
  - Formatters are immutable, so sharing them across requests on the server is safe.
- **Currency decimals per cell.** Each `<Money>` calls `useCurrencyDecimals`, which reads the `CurrenciesProvider` context or the shared query.
  - Measure one ~200-row table with the React profiler before and after.
  - If it regresses, add an optional `decimalPlaces` prop filled from one `useCurrencyDecimalsLookup` per table. The hook already supports that.
- **Hydration.** Node's ICU and the browser's CLDR can disagree on a `narrowSymbol` or a grouping. A mismatch now affects the markup, not just a string.
  - During browser checks, read the console for hydration warnings.
  - Do not reach for `suppressHydrationWarning`. If ICU versions differ, the fix belongs in the formatter, not in hiding the warning.
- **Codemod output** writes `<Money>` inline in table `cell` renderers and never declares components inside a component body. `Money` is a plain function component; `memo` is not worth it for primitive props until the profiler says otherwise.
- **Copy feedback** reuses `@carbon/react` `Copy`, whose state is set in its click handler, not in an effect. No new timer code.
- **Bundle.** Removing `MotionMoney` drops `motion-number` from the dashboard, summary and share-page chunks. `framer-motion` remains for other users.
- **Table footers:** `meta.totalValue` (a per-row number) plus `meta.currency`.
  - When the aggregate is money (sum, average, min, max, median), the footer renders `<Money currency>`.
  - `count` stays a plain number.

## Revised after the design-engineering review

- **No motion on amounts at all.** A value change swaps the text instantly. `tabular-nums` and `nowrap` keep the width steady, so nothing shifts.
- **Popover:** keep the shared `PopoverContent` as it is. It already scales from the trigger (`origin-(--radix-popover-content-transform-origin)`), uses `zoom-in-95` with a fade and `ease-out`, and runs 150ms. On phones it is a bottom sheet. No fork for the headline.
  - One deviation from "never animate keyboard-initiated actions": the popover also animates when opened with Enter. The headline popover opens a few times a day, not hundreds, and matching every other popover is worth more.
- **Headline trigger:**
  - a dotted underline on hover, gated by `@media (hover:hover) and (pointer:fine)` (Tailwind `pointer-fine:hover:`), so it never sticks on touch;
  - a `focus-visible` ring;
  - `cursor-pointer`;
  - no scale on press, because a 24px number that shrinks reads as a glitch.
  - The Copy control is the existing `Copy` / `Button`, which already has the house `active:scale-[0.98]`.
- **Dimming is an opacity class on the fraction span.**
  - It follows `currentColor`, does not animate, and leaves text selection and copy whole.
- **Ask first (packages/react AGENTS.md):** adding `MoneyText` to the `@carbon/react` barrel needs approval. Fallback: the component stays in the ERP, and MES gets its own copy of the small markup.
- **Phone tap target (decision):** the figure is the biggest thing on a phone link tile. If tapping it opens the exact-amount sheet, most taps meant for navigation open the sheet instead. Options:
  - (a) phones: the figure is part of the link, and there is no popover;
  - (b) phones: the figure opens the sheet, and the rest of the tile navigates;
  - (c) phones: a small trailing info button opens the sheet.
  - Recommend (a). Exact amounts are a desktop task, and the list one tap away shows them.

## Resolved decisions (2026-11-30)

1. **Table totals: approved.** `meta.totalValue` (a per-row number) plus `meta.currency`. A count total stays a plain number.
2. **`MoneyText` in `@carbon/react`: approved**, including the barrel export.
3. **Phone link tile: keep the existing `<Link>` wrap, unchanged.**
   - On a link tile (phone and `to`), `HeadlineMoney` renders as plain text with no popover, so no button is nested inside a link and the tile behaves exactly as it does today.
   - It learns this from a small context that MetricCard provides (`inLinkTile`).
   - Anywhere else (desktop, or a phone tile without `to`, such as AR/AP overdue) the figure opens the popover. On phones that popover is a bottom sheet.
   - Reason: the figure is the biggest target on the tile, so most taps are meant to navigate, and the list is one tap away. This gives the smallest diff and nothing regresses for count tiles.
4. **Size: `text-2xl max-md:text-xl`** (24px and 20px, about 22px on average).
   - Both are on the design scale, and both are rem, so they follow the user's text-size setting. An arbitrary `px` would not.
   - At 24px a 7-digit "$5,961,634" overflows a phone 2-column tile (about 138px of content), which is why phones get 20px.
   - Check with a screenshot using the largest seeded amount.
5. **Share pages keep `symbol` and get no base currency.**
   - The reader is the customer or the supplier, not the company, so the company's base currency means nothing to them.
   - A single-currency quote shown in the reader's own locale symbol ("US$" for a UK reader) is the unambiguous choice.
   - Giving the quote's own currency the narrow symbol would show a Canadian reader "$" for USD.
- **Supplier-quote share page: in scope.** It falls under "every on-screen amount". `<Money>` needs `CurrenciesProvider` there, because the fallback fetches an authenticated API, so this copies the quote share page's loader and provider wiring.
- **Copy-paste U+2212: no handler.** A document-wide copy listener would be a global side effect nobody asked for. The headline popover gives a plain number, and CSV exports keep ASCII. Report it as known behaviour.
- **null keeps "—".** A missing value is not zero. Zero is "$0.00".

## origin/main changes since the first draft (now pulled locally: `78e719e244`)

- `@carbon/utils` has no index. Import from `@carbon/utils/format`.
- `toBaseAmount` comes from `@carbon/database/accounting-currency`.
- Lint is `pnpm run lint` (oxlint). Formatting is `pnpm run format` (oxfmt); `pnpm exec oxfmt --check` verifies it.
- The pre-commit hook runs the conformance gate (`src/run.test.ts`). The new check's sites must be fixed before each commit; never baseline them, and never skip the gate.
- `e2e/` now exists (`e2e/ui`, `@carbon/testing`). There are no "US$" matches today. Grep it again after the change for `$` and amount text.
- MES imports with `#/*`.
- Answer `.claude/rules/write-time-checklist.md` before writing each file and again over the diff.

## Risks

- Every `<Money>` mounts `useCurrencyDecimals`, as today's `Money` and `MotionMoney` do. Tables with hundreds of cells could slow down. I'll measure one large table, and if needed pass `decimalPlaces` from a single per-table lookup.
- Mixed-text children (`{qty} × {f.format()}`) need hand edits.
- Dimmed fraction contrast on destructive text in dark mode may force a milder opacity.
