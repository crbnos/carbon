# @carbon/config

- A Vitest config split in projects (`shareWorkers`) ignores `vitest run --exclude`.
- A large generated data file gets a declaration file, so TypeScript does not infer a type from its literals.
- No runtime app code in `packages/config`; never repeat the Tailwind plugins in an app. Ask before changing the theme, the compiler options or the Vitest preset.
