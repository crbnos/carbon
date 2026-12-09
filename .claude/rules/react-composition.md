---
paths:
  - "apps/*/app/components/**/*.tsx"
  - "packages/react/src/**/*.tsx"
  - "packages/form/src/**/*.tsx"
---

# React composition

How a shared component exposes its API, for React 18. The parts of Vercel's `composition-patterns` skill (MIT) that fit Carbon. State and render cost: `react-patterns.md`.

## Do

- Give a shared component a `variant` prop or a named part, not booleans that switch modes. Two booleans that cannot both be true are one variant.
- Build a composite from parts the caller arranges (`Card`, `CardHeader`, `CardContent`). The parts share state through one context the root provides (`CardContext`).
- Keep how the root stores state inside the root. Parts read a small interface from the context: the state, the actions, and facts about them.
- When siblings need the same state, lift it into the root's context instead of passing it through each parent.
- Pass content as `children`. Use a render prop only when the parent must give data to what it renders.
- Keep `forwardRef`: React 18 needs it to pass a ref.

## Never

- Never add a boolean prop to change what a shared component renders: add a variant or a part.
- Never apply the skill's React 19 rules (`use()` for context, no `forwardRef`).

## Copy from

- Parts sharing a context: `packages/react/src/Card.tsx`.
- Variants: `Button` (`packages/react/src/Button.tsx`).
