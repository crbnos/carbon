# Bugfix run: Safari freezes after ERP → Shop Floor

- Date: 2026-12-09
- Mode: fully-autonomous
- Request: "I have a bug in safari where if you route to the MES from the ERP the browser crashes."
- Phase plan: root-cause [done in session] · instrument [done: live `sample` of the Safari web process] · fix [run] · test [run: Playwright WebKit on the real flow, plus a stacking parity check] · commit [skip — not asked]

## Decisions

- root-cause: HIGH. The hang was sampled live in Safari on production and reproduced in WebKit on a local stack.
- #2494 (service-worker navigation preload off, Shop Floor link to `/x`): reverted. Nobody reproduced its cause. Safari's log shows the MES page load finished in about 1 s, before the freeze started.
- Proof: scratch only. Nothing in the repo runs WebKit timing or CSS matching, so no committed test can turn red. The comment above the rule in `theme.css` says why `:has(~ * …)` must not come back.

## Phase log

- root-cause: Safari runs the ERP tab and the MES tab in one web process (same site). That process ran one core at 100% for minutes. `sample` showed the main thread in one React task, in one `Node.insertBefore`. The time went to `Style::ChildChangeInvalidation::invalidateForHasAfterMutation` → `invalidateStyleForDescendants`. The rule that forces this is `body > :has(~ * [data-backdrop][data-state="open"]) [data-backdrop]` in `packages/config/tailwind/theme.css`.
- red: WebKit, real flow (sign in, Shop Floor, schedule of 16,989 elements, local data). Worst main-thread stall as shipped: 11.8 s, 14.4 s and 10.2 s. Chromium as shipped: 0.4 s.
- rewrites tried:

| Rule | Worst stall (WebKit) |
|---|---|
| As shipped | 10.2–14.4 s |
| Backdrop rule deleted | 1.2 s |
| Every `:has()` deleted | 1.2 s |
| Same shape, dedicated attribute, still `~ *` | 15.1 s |
| Sibling-only, no `~ *` | 0.9 s |
| Final rule (below) | 1.0–1.1 s, 4 runs |

- fix:
  1. `theme.css`: the rule compares `<body>` children only. A layer is a backdrop, or a Drawer wrapper marked `data-backdrop-layer`.
  2. `theme.css`: a backdrop that is not a layer never paints. A call site's inline `<ModalOverlay />` stays hidden, as before.
  3. `Drawer.tsx`: `DrawerPortal` sets `data-backdrop-layer` on its wrapper when the drawer has a backdrop.
- parity: the old rule and the final rule paint the same backdrops in 17 stacking cases, in WebKit and Chromium. The cases cover modal over modal, modal over drawer, drawer over modal, closing layers, a drawer without a backdrop, 3-deep stacks and an inline `<ModalOverlay />`.
- gates: oxlint PASS (2 TS files) · oxfmt PASS · typecheck `@carbon/react` PASS · typecheck `erp` PASS. `@carbon/config` has no tests.

## Part 2: the schedule board renders every card

- cause: the schedule board renders every operation card at once. One card is about 200 elements. On local data, the board renders 82 cards and shows 6.
- cause: the progress timer builds a new progress map every 5 s. Every card receives the whole map, so React renders every card again.
- tried: `content-visibility: auto` on the cards. The longest freeze stayed at 1.2 s, so the cost is building the cards, not their layout.
- decision: the user chose to virtualize each column and to add `@tanstack/react-virtual` to the MES. The ERP and `@carbon/react` already use the same version.
- fix:
  1. `ColumnCard` renders only the cards in view, plus 2 above and below. The virtualizer measures each card.
  2. `ScrollArea` takes an optional `viewportRef`, so the virtualizer can read the scroll position.
  3. `ItemCard` is a `memo` component with primitive props (`progress`, `active`, `activeCount`). The progress tick renders again only the cards whose values changed.
  4. `Kanban` groups the items by column once. `useProgressByOperation` finds each operation through a `Map`.
  5. The `{0} Active` message is now `{activeCount} Active`. A script copied each locale's translation to the new id.
- proof: WebKit, this worktree's stack on a copy of the main checkout's local database. Each value is 3 runs.

| Board | Elements | Longest freeze | Total freeze in 45 s |
|---|---|---|---|
| Before (CSS fix only) | 17,877 | 0.99–1.24 s | 4.5–5.3 s |
| After | 5,214 | 0.34–0.35 s | 0.84–1.09 s |

- layout: no cards overlap at 1440 × 900 or at 390 × 844. The gap between cards stays 8 px. A column's scroll height changes by less than 2% as the column scrolls.
- gates: oxlint PASS · oxfmt PASS · typecheck `mes` and `@carbon/react` PASS. No unit test covers the Kanban folder.

## Outcome

- READY, not committed. Safari itself still needs one check after deploy: ERP → Shop Floor on production.
