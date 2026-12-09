---
description: SST + AWS ECS production deployment path (sst.config.ts, ECR-built Docker images, CI workspace fan-out). The managed/cloud alternative to the self-hosted Swarm stack.
paths:
  - "sst.config.ts"
  - "ci/**"
  - ".github/workflows/deploy.yml"
  - ".github/workflows/build-images.yml"
  - ".github/workflows/post-deploy.yml"
  - "Dockerfile"
  - "apps/erp/app/utils/inngest-self-sync.server.ts"
  - "apps/erp/app/entry.server.tsx"
---

# SST / AWS ECS deployment (managed path)

## Do

- Change the ERP and MES services together in `sst.config.ts` unless one must differ. They share CPU, memory, ports, the `/health` check, idle timeout and scaling.
- Give the ERP only what the ERP uses. MES gets a smaller set (no Stripe, Slack, Jira, QuickBooks or Xero).
- Keep image builds split by what deploys them (`apps`, `services`, `assembler`), so a failed assembler build does not hold back an app release.
- Copy the assembler image into each AWS account's own ECR before it deploys there: a Lambda pulls only from its own account.
- Keep both Inngest syncs: the ERP's boot self-sync (`scheduleInngestSelfSync`) and the post-deploy PUT to every workspace's `url_erp` (`ci/src/post-deploy.ts`). MES has no `/api/inngest` route.

## Never

- Never deploy with `:latest`. Production runs the commit's image.
- Never give `post-deploy.yml` a concurrency group. GitHub keeps one waiting job per group and cancels the rest, which marks the deploy's run cancelled.
- Never block or fail server boot on the Inngest self-sync. It is fire-and-forget.
- Never treat root `pnpm run deploy` (`turbo run deploy`) as the production deploy. Production goes through CI (`pnpm --filter ci ci:deploy`).

## Copy from

- A service: `CarbonERPService` in `sst.config.ts`.
- A workspace fan-out: `ci/src/deploy.ts`; the same shape in `ci/src/migrations.ts` and `ci/src/post-deploy.ts`.
- An image job and its deploy: `apps` and `deploy` in `.github/workflows/build-images.yml`.

## Terms

- `/health` — `apps/erp/app/routes/health.ts` and `apps/mes/app/routes/_public+/health.tsx`, used by the load balancer. Under maintenance mode it still answers 200, so tasks are not replaced.
- Inngest sync on Vercel — the boot self-sync skips itself when `VERCEL_DEPLOYMENT_ID` is set: a serverless function has no port to call. Vercel's own Inngest integration syncs through a deploy webhook, and `post-deploy.yml` also runs on a successful production deploy of the ERP's Vercel projects.
