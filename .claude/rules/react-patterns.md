---
paths:
  - "apps/*/app/**/*.tsx"
  - "packages/react/src/**/*.tsx"
  - "packages/form/src/**/*.tsx"
---

# React patterns

State, effects, rendering, data and hot paths for React 18 on React Router v7. Every rule of Vercel's `react-best-practices` skill (MIT) that does not need Next.js or React 19. Component APIs: `react-composition.md`.

## State and effects

- Keep in state only what the user did or the server sent. Derive the rest during render.
- When async data fills in rows the user can edit, store only the edits and lay them over the rows during render (`shownRows`).
- Update state from state with a functional update, and change only the field the user changed.
- Put what a user action causes in its handler, not in state plus an effect.
- Pass a function to `useState` when the first value is costly to build.
- Depend on primitives in an effect (`user.id`, not `user`). Split a hook whose parts have independent dependencies.
- Subscribe to a derived boolean (is the screen wide), not the raw value it comes from (the width).
- Do not subscribe to state only a callback reads: read it from the setter or a ref when the callback runs.
- Keep a value that changes often and never renders (pointer position, a timer) in a ref.
- Keep the latest callback prop in a ref, so a listener or an effect does not resubscribe when the prop changes.
- Run app-wide setup once per page load at module level, not in an effect that remounts.

## Re-renders

- Define every component at module level. One defined inside another remounts every render and loses focus.
- Move a costly subtree into a `memo` component, so unrelated state does not render it again.
- Hoist a non-primitive default prop (`items = EMPTY_ITEMS`). An inline `[]` default breaks `memo`.
- Use `useMemo` for a costly derivation or an identity something compares. Skip it for a cheap expression.
- Hoist static JSX and constant objects to module level.
- Wrap a non-urgent update in `startTransition`, and show its `isPending` instead of a hand-kept loading flag.
- Render a costly view of fast input from `useDeferredValue`.

## Rendering

- Render a number condition as `{count > 0 && …}`. `{count && …}` shows `0`.
- Give a long list of off-screen sections `content-visibility: auto`.
- Animate a `div` around an SVG, not the SVG. Round generated SVG coordinates to 1–2 decimals.
- Render a client-only value (theme, timezone, storage) from an inline script before hydration or after mount, never from `typeof window` in render. Use `suppressHydrationWarning` only on an expected mismatch.
- Load a third-party script with `defer` or `async`, and analytics after hydration.

## Data and server

- Check a cheap synchronous condition before you await. Await inside the branch that uses the value.
- Start independent reads together with `Promise.all`. Start each dependent read as soon as its inputs exist.
- In a loader or action, start promises early and await them late.
- Stream slow, non-critical loader data: return its promise and render it with `<Await>` inside `Suspense`.
- Return from a loader only what the page renders.
- Never keep per-request state in a module-level variable on the server. One process serves every company.
- Read static files (a logo, a font) once at module level.
- Cache a costly shared read in `@carbon/kv`, with `companyId` in the key.
- Share one query key for one read, so `useLoaderQuery` fetches it once.

## Browser and bundle

- Share one global event listener through a hook, not one per component. Mark scroll and touch listeners `passive`.
- Version a `localStorage` key and keep its value small. Read it once, inside `try`.
- Load a heavy component most screens never open with `lazy()`, and a module only a user action needs with `import()`.
- Start such an import on hover or focus. Link with `prefetch="intent"`.
- Write import paths as literals, so the bundler can follow them.

## Hot paths

- Look up through a `Set` or `Map` built once (`indexBy`, `@carbon/utils/arrays`), never `.find` inside `.map`.
- Combine `filter` and `map` into one loop or `flatMap`. Return early.
- Compare lengths before comparing arrays. Find a minimum or maximum in one loop, not by sorting.
- Use `toSorted` to sort a copy. Hoist a `RegExp` out of a loop.
- Cache a property read in a hot loop, a pure function's results in a module-level `Map`, and storage reads.
- Change the DOM's styles through one class, not property by property. Defer non-critical work with `requestIdleCallback`.

## Never

- Never copy props or loaded data into state, or sync that copy from an effect.
- Never write back a whole row or object a handler captured in an earlier render.
- Never use a ref to record "this already happened": derive it.
- Never apply the skill's Next.js rules (Server Components, `React.cache`, `next/dynamic`, server actions, `after()`) or React 19 APIs (`<Activity>`, `useEffectEvent`, resource hints).

## Enforced by a check

- oxlint: `react/rules-of-hooks`, `react/exhaustive-deps`, `react/jsx-key`.

## Copy from

- Edits over filled-in rows: `apps/mes/app/utils/trackedMaterials.ts` (`shownRows`).
- `Promise.all` loader: `apps/erp/app/routes/x+/sales-order+/$orderId.tsx`. `<Await>`: `apps/erp/app/components/DeferredFiles.tsx`.
- `lazy()`: `apps/erp/app/components/Form/EmojiPicker.tsx`. `useDeferredValue`: `DemandProjectionForm`.
