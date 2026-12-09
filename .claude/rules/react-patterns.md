---
paths:
  - "apps/*/app/**/*.tsx"
  - "packages/react/src/**/*.tsx"
  - "packages/form/src/**/*.tsx"
---

# React patterns

State, effects, component APIs and render cost, for React 18 on React Router v7. The parts of Vercel's `react-best-practices` and `composition-patterns` skills (MIT) that fit Carbon.

## Do

- Keep in state only what the user did or the server sent. Derive the rest during render.
- When async data fills in rows the user can edit, store only the edits and lay them over the rows during render (`shownRows`).
- Change only the field the user changed, with a functional update. A handler can run with an earlier render's values.
- Put what a user action causes in its handler, not in state plus an effect.
- Use a ref only for a value that must not render (a timer, the last result handled), never to record "this already happened".
- Give a shared component a `variant` prop or a named part, not booleans that switch modes.
- Build a composite from parts that share one context from the root (`Card`, `CardHeader`, `CardContext`). Lift shared state into that context.
- Pass content as `children`; use a render prop only to give the child data.
- Use `useMemo` for a costly derivation or an identity a dependency compares, not for a cheap expression.
- Use `useDeferredValue` for a costly view of fast input, and `lazy()` for a heavy component most screens never open.
- In a loader, start independent reads together with `Promise.all`.
- In a loop, look up through a `Map` built once (`indexBy`, `@carbon/utils/arrays`), never `.find` inside `.map`.

## Never

- Never copy props or loaded data into state, or sync that copy from an effect.
- Never write back a whole row or object a handler captured in an earlier render.
- Never define a component inside another: it remounts every render and loses focus.
- Never render `{count && …}`: a `0` shows as text.
- Never apply the skills' Next.js rules (Server Components, `next/dynamic`, server actions, `after()`) or React 19 APIs (`use`, `<Activity>`). Keep `forwardRef`.

## Enforced by a check

- oxlint: `react/rules-of-hooks`, `react/exhaustive-deps`, `react/jsx-key`.

## Copy from

- Edits over filled-in rows: `apps/mes/app/utils/trackedMaterials.ts` (`shownRows`).
- Parts sharing a context: `packages/react/src/Card.tsx`.
- `Promise.all` loader: `apps/erp/app/routes/x+/sales-order+/$orderId.tsx`.
