# Design language (real, current)

The shipped docs are **light-only**, warm-paper, calm and editorial. The governing principle: _restraint_ — lots of whitespace, few type sizes, one accent used for meaning, motion that paces rather than performs. Match the existing components; don't introduce a new palette or font.

> Legacy note: the old version of this file described Geist fonts, a dark mode, a "Vercel-black" base, and signature-touch components (reading-progress ruler, scroll-reveal, chapter rail, interactive checklist, framed media). **None of that shipped.** The real system is below.

## Palette — warm paper (light only)

The palette is a set of `ed-*` @theme tokens in `docs/app/global.css` (`--color-ed-*`). Read that file for the hex values.

| Role | Token |
| --- | --- |
| Page background | `ed-paper` |
| Header / nav surface | `#F5F5F2` (inline in `main-header.tsx`) |
| Ink (body) | `ed-ink` (+ `ed-ink-78` / `-66` / `-60` / `-45` for fainter) |
| Accent — links | `ed-brand-ink` |
| Accent — focus / brand highlight | `ed-brand` |
| Hairline border (primary) | `ed-hairline` |
| Hairline border (subtle / inputs) | `ed-warm-*` ramp (`ed-warm-300` most often) |

Callout tone fills/borders (Guide `Callout`, via `Badge` tones in `components/editorial/mdx.tsx`): neutral `ed-warm-150`/`ed-warm-400`, blue `ed-blue-bg`/`ed-blue-border`, green `ed-green-bg`/`ed-green-border`, amber `ed-amber-fill`/`ed-amber-stroke`.

There is **no dark mode**. `source.config.ts` even maps both shiki "light" and "dark" to `github-dark-default` because the site is light-only (and a real `github-light` would break the build).

## Fonts

- **Body and display:** Archivo. **Mono:** JetBrains Mono (`font-mono`). Both are self-hosted with `next/font` in `app/layout.tsx`. (Not Geist.)
- Inline code: JetBrains Mono, quiet bg `rgba(38,35,35,0.055)` + 1px border.
- Code blocks: dark panel (`github-dark-default`) — used on Reference/API surfaces, not in Guides.

## Styling convention — `ed-*` tokens

This app does **not** import `@carbon/react`. `global.css` imports the ERP `theme.css`, then overrides its fonts and palette. Styling uses the **`ed-*` token utilities**: colors (`text-ed-ink`, `bg-ed-paper`, `border-ed-hairline`), sizes (`text-ed-15`) and weights (`font-book`, `font-demi`, `font-semi`). When you add or edit a component, **match the surrounding component's exact tokens** (sizes, weights, colors, radii) — copy from a sibling rather than inventing. New `bg-*`/`text-*` palettes are how the warm-paper coherence breaks.

## Layout anatomy

**Shared header** (`components/main-header.tsx`, fixed, `#F5F5F2`, bottom hairline): Carbon wordmark left (the `carbon-word-light.svg` lockup — mark + "carbon"), primary nav (Guides · Reference · API · MCP), ⌘K search, one dark "Open Carbon" CTA right.

**Guide page** (`how-to-layout.tsx`):

- _Flow subnav_ (top, under header) — the flow switcher.
- _Left sidebar_ (desktop ≥1000px) — the **active flow's** chapters, each with its `##` section dots (`sidebar-nav.tsx`). Active section tracked by scrollspy.
- _Center column_ — `max-w-[620px]` reading measure; a small `label — SLUG` eyebrow pill above the body; the chapter MDX; a "read next (within flow)" link.
- Chapter/flow switches animate via the **View Transitions API** (reduced-motion → instant). This crossfade is the one real "signature" motion — there is no progress ruler or scroll-reveal.

**Reference page** (`app/docs/layout.tsx`): left `DocsNav` sidebar (280px) · center prose · right "On this page" TOC (232px, ≥xl). Active nav link: `bg-ed-brand/10` + `text-ed-brand-ink` + `font-demi`.

**API reference** (`app/api/layout.tsx`): left config + nav · center 3-col endpoint docs · right TOC.

## Visual rhythm

- One idea per screen in Guides; whitespace separates thoughts. Generous heading spacing (`pt-[44px]`+).
- Guide `##` headings are large editorial titles (`text-ed-32`/`md:text-ed-40`); body `text-ed-15`, leading ~1.6.
- `<Figure>` (registry SVGs) and `<Screenshot>` (placeholder frames) sit in rounded, hairline-bordered cards with a centered caption — the "framed media" treatment, built into the components.
- Tabular numerals where figures align (quantities, costs).

## Motion

- View Transitions crossfade on chapter/flow switch (the reader). Reduced-motion → instant swap.
- Hover: quick (~150–200ms) color/translate nudges on links/cards (e.g. arrow `group-hover:translate-x-[2px]`, chevron `group-data-[state=open]:rotate-180`).
- Nothing loops or animates on a timer.

## Do / don't

**Do:** match the surrounding component's exact `ed-*` tokens; keep the warm-paper palette; lead Guide chapters with a strong opinionated paragraph; one accent (`ed-brand-ink`) for interactive/active states.

**Don't:** import `@carbon/react` or ERP theme tokens here; add a dark mode or a second accent/font; invent `bg-*`/`text-*` colors; add code fences to Guide chapters; reach for the legacy template components — the live components in `docs/components/{editorial,api}/` are the source of truth.
