# Carbon — Agent Guidelines

Carbon is a manufacturing ERP/MES. pnpm + Turborepo monorepo: apps in apps/, packages in packages/.

- Use pnpm, never npm. The ERP package is named `erp`.
- Typecheck one package: `pnpm exec turbo run typecheck --filter=<pkg>`. Unit tests: `pnpm --filter <pkg> exec vitest run <file>`. Lint: `pnpm run lint`.
- Never rebuild or migrate the database. Never push.
