---
paths:
  - "apps/*/app/components/**/*.tsx"
  - "packages/react/src/**/*.tsx"
  - "packages/form/src/**/*.tsx"
---

# React composition

How a shared component exposes its API, for React 18. Every rule of Vercel's `composition-patterns` skill (MIT) except the React 19 one. State and render cost: `react-patterns.md`.

## Do

- Give a shared component a `variant` prop or a named part, not booleans that switch modes. Two booleans that cannot both be true are one variant.
- When variants differ in structure, not only in style, make each a named component that composes the shared parts.
- Build a composite from parts the caller arranges (`Card`, `CardHeader`, `CardContent`). The parts share state through one context the root provides (`CardContext`).
- Give the context a small interface: the state, the actions, and facts about them (`{ state, actions, meta }`). Parts read only that interface.
- Keep how state is stored inside the provider. A part works the same whether the provider keeps local state, a form store or server data.
- When siblings need the same state, lift it into the provider instead of passing it through each parent.
- Pass content as `children`. Use a render prop only when the parent must give data to what it renders.
- Keep `forwardRef`: React 18 needs it to pass a ref.

## Never

- Never add a boolean prop to change what a shared component renders: add a variant or a part.
- Never reach into a provider's storage from a part: read the context interface.
- Never apply the skill's React 19 rule (`use()` for context, no `forwardRef`).

## Copy from

- Parts sharing a context: `packages/react/src/Card.tsx`.
- Variants: `Button` (`packages/react/src/Button.tsx`).
