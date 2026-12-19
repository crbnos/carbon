---
description: SST + AWS ECS production deployment path (sst.config.ts, ECR-built Docker images, CI workspace fan-out). The managed/cloud alternative to the self-hosted Swarm stack.
paths:
  - "sst.config.ts"
  - "ci/src/**"
  - "ci/package.json"
  - "ci/sst-env.d.ts"
  - ".github/workflows/deploy.yml"
  - ".github/workflows/build-images.yml"
  - ".github/workflows/post-deploy.yml"
  - "Dockerfile"
  - "apps/erp/app/utils/inngest-self-sync.server.ts"
  - "apps/erp/app/entry.server.tsx"
---

# SST / AWS ECS deployment (managed path)

Applies when you change how the managed deployment builds images, deploys the apps to AWS ECS, or syncs Inngest after a deploy. The self-hosted alternative is `contrib/deploying/AGENTS.md`; both build from the root `Dockerfile`.

## Do

- Change the ERP and MES services together in `sst.config.ts` unless one must differ. They share CPU, memory, ports, the `/health` check, idle timeout and scaling.
- When the ERP or MES container needs a new variable, add it to that service's `environment` in `sst.config.ts` and to the per-workspace env in `ci/src/deploy.ts`. A value that is not on the `workspaces` row is forwarded from the deploying process's environment (`process.env.X`).
- Give the ERP only what the ERP uses. MES gets a smaller set (no Stripe, Slack, Jira, QuickBooks or Xero).
- Add a workspace setting as a column of the `workspaces` table and a field of its type in `ci/src/deploy.ts`. A missing required field skips that workspace with a log line; it does not fail the others.
- Pin the SST that deploys in `ci/src/deploy.ts` (`npx --yes sst@<version> deploy --stage prod`). The `sst` in the `pnpm-workspace.yaml` catalog is a different version, used only for type generation.
- Build images in `.github/workflows/build-images.yml`. Each image is tagged `carbon/<image>:<sha>` in `vars.IMAGE_REGISTRY`, and `:src-<hash>` of its inputs (`.github/scripts/build-images.sh`). An image whose inputs did not change is re-tagged, not rebuilt.
- Keep image builds split by what deploys them (`apps`, `services`, `assembler`), so a failed assembler build does not hold back an app release.
- Chain a deploy to its images with `needs:` in the same run; there is no polling. Only the default branch deploys; other release branches (`vars.RELEASE_BRANCHES`) only build.
- Deploy the exact commit: `deploy.yml` sets `IMAGE_TAG` to `github.sha`, and `sst.config.ts` builds the image ref from it. With `IMAGE_REGISTRY` unset, the workspace account's private ECR is used.
- Keep one apps deploy at a time (`concurrency: deploy-apps`, no cancel).
- Copy the assembler image into each AWS account's own ECR before it deploys there: a Lambda pulls only from its own account.
- Run migrations as their own step (`ci/src/migrations.ts`). SST does not run them. After the seed and one-off scripts, that step queues `carbon/permission-cache.flush` per workspace with an Inngest event key.
- Let the new ERP send the flush again itself, right after its boot self-sync succeeds (`syncInngestThenFlush`, `apps/erp/app/utils/inngest-self-sync.server.ts`), with event id `permission-cache-flush:<CARBON_COMMIT_SHA>` so every task of one build gives one flush. The migrations step is not ordered against the apps deploy, so its event can reach an ERP that has no `permission-cache-flush` function yet, and Inngest drops it. `sst deploy` does not wait for the new tasks (no `wait` on the services), so a PUT from CI can still reach an old task; the task that registered is the one that sends.
- Send a Vercel ERP's flush from `ci/src/post-deploy.ts`, after its Inngest PUT succeeds, for workspaces without `aws`: the self-sync skips Vercel. A failed or skipped send only warns, at every send point: cached claims expire within the hour.
- Keep both Inngest syncs: the ERP's boot self-sync (`scheduleInngestSelfSync`) and the post-deploy PUT to every workspace's `url_erp` (`ci/src/post-deploy.ts`). MES has no `/api/inngest` route.
- Retry the post-deploy Inngest PUT with backoff (`withRetry`, `ci/src/retry.ts`). Inngest answers 400 to a PUT that overlaps another.

## Never

- Never deploy with `:latest`. Production runs the commit's image.
- Never hand-edit an `sst-env.d.ts` file. SST generates them.
- Never give `post-deploy.yml` a concurrency group. GitHub keeps one waiting job per group and cancels the rest, which marks the deploy's run cancelled.
- Never block or fail server boot on the Inngest self-sync. It is fire-and-forget.
- Never add a Ramp OAuth state secret. OAuth state is signed with `SESSION_SECRET`.
- Never treat root `pnpm run deploy` (`turbo run deploy`) as the production deploy. Production goes through CI (`pnpm --filter ci ci:deploy`).

## Enforced by a check

- Every deployment sets each startup-required variable, `sst.config.ts` included: `deployments-set-required-env`.

## Copy from

- A service: `CarbonERPService` in `sst.config.ts`.
- A workspace fan-out: `ci/src/deploy.ts`; the same shape in `ci/src/migrations.ts` and `ci/src/post-deploy.ts`.
- An image job and its deploy: `apps` and `deploy` in `.github/workflows/build-images.yml`.

## Terms

- Workspace — one row of the `workspaces` table, one managed deployment. `ci/src/deploy.ts` deploys each row with `aws` set. It maps `SUPABASE_DB_URL` to the pooler URL and defaults `CARBON_EDITION` to `enterprise`.
- DNS and certificates — managed outside SST: services use `dns: false` and a certificate ARN per workspace.
- WAF — `AppAlbWebAcl` (a per-IP rate limit and the AWS common rule set), associated with both load balancers in `sst.config.ts`.
- `/health` — `apps/erp/app/routes/health.ts` and `apps/mes/app/routes/_public+/health.tsx`, used by the load balancer. Under maintenance mode it still answers 200, so tasks are not replaced.
- Inngest sync on Vercel — the boot self-sync skips itself when `VERCEL_DEPLOYMENT_ID` is set: a serverless function has no port to call. Vercel's own Inngest integration syncs through a deploy webhook, and `post-deploy.yml` also runs on a successful production deploy of the ERP's Vercel projects.
- Hosted Auth emails — for a workspace with a `project_id`, post-deploy copies the ERP's `/templates/*.html` into the project's Auth emails (`ci/src/auth-emails.ts`).

## See also

- `.claude/rules/environment-configuration.md` — adding a variable
- `contrib/deploying/AGENTS.md` — self-host
- `.claude/rules/event-system.md` — Inngest
