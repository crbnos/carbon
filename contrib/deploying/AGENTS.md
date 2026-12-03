# Self-host: single-VPS Docker Swarm + Caddy

Applies when you change the self-host stack in `contrib/deploying/simple-docker-caddy/`: ERP, MES, the Supabase data plane, Redis and Inngest on one Linux host as a single-node Swarm (`docker stack deploy`) behind Caddy. It is the alternative to the managed path in `.claude/rules/sst-deployment-infrastructure.md`. Both build from the root `Dockerfile` (`--build-arg APP=erp|mes`).

## Do

- Keep `docker-compose.prod.yml` a Swarm stack: use `deploy:` (replicas, resources, `update_config`, `restart_policy`) and top-level `secrets: external: true`.
- Give every secret-reading service `entrypoint:` the shim `bin/secrets-entrypoint.sh`. It replaces each `__SECRET_NAME__` placeholder in the environment with `/run/secrets/<secret_name>`, then runs the command.
- When you set that entrypoint, set `command:` to the image's own entrypoint and command (read them with `docker image inspect`). Overriding `entrypoint` drops the image's launch argv.
- Add a new secret in three places: the `secrets:` block, the right list at the top of `deploy.sh` (`GENERATED_SECRETS`, `TRIO_SECRETS` or `SUPPLIED_SECRETS`), and the services that read it.
- Write `postgres_password` and `postgrest_db_uri` only through `set_postgres_password` in `deploy.sh`. A mismatch shows as "password authentication failed for user authenticator".
- Mint `jwt_secret`, `anon_key` and `service_role_key` together (`gen-supabase-keys.sh` in `contrib/deploying/simple-docker-caddy/scripts/`): the two keys are signed with the secret.
- Generate the Inngest signing key as plain hex. Self-hosted Inngest rejects the `signkey-` prefix.
- Point every healthcheck at `127.0.0.1`. `localhost` resolves to `::1`, services bind IPv4, and busybox `wget` does not fall back.
- Set `HOSTNAME: 0.0.0.0` on Studio: Next.js standalone binds `$HOSTNAME`, which Docker sets to the container id.
- Publish ports only on `caddy`, in `mode: host` with `update_config.order: stop-first`. Ingress mode is not routing yet when Caddy starts its ACME HTTP-01 challenge, so every certificate fails.
- Order startup in `deploy.sh`, not in the stack file. `up` builds, deploys, waits for `postgres` and `storage` to be healthy, runs `migrate`, then force-rolls `erp` and `mes`.
- Run migrations and the seed in the `migrate` job (`--mode replicated-job`) on the bootstrap image (`CARBON_IMAGE_BOOTSTRAP`, the root `Dockerfile`'s `bootstrap` target). The app images have no Supabase CLI. The job then sends `carbon/permission-cache.flush` to the stack's Inngest.
- Set `INNGEST_BASE_URL: http://inngest:8288/` on `erp` and `mes`. Without it the SDK registers and sends to Inngest Cloud, since `NODE_ENV=production`.
- The new `erp` sends the flush again itself once its boot self-sync has registered its functions with the stack's Inngest (`apps/erp/app/utils/inngest-self-sync.server.ts`). The `migrate` job's event can reach the old `erp`, which may have no `permission-cache-flush` function, and Inngest drops it. With no `CARBON_COMMIT_SHA` set, every `erp` start sends one; that only costs one claims read per user. A failed send only warns, as on the managed path: cached claims expire within the hour.
- Keep `?sslmode=disable` on the database URLs and `PGSSLMODE=disable` in `migrate`: Postgres has no TLS here.
- Keep `.env.example` to non-secret config: hosts, URLs, `CARBON_REPO`, image tags, Postgres tuning, toggles.
- Put Postgres first-boot setup in `postgres/*.sh` (mounted into `docker-entrypoint-initdb.d`). Server flags that `ALTER SYSTEM` cannot set go in the `postgres` service's `command:`.
- After an edit, run `docker stack config -c docker-compose.prod.yml` with `.env` sourced. It must parse, leave no `${...}`, and keep the `__SECRET__` placeholders (the shim fills them at run time).

## Never

- Never add `build:`, `depends_on`, `profiles` or `restart:` to the stack file. Swarm ignores them.
- Never put the shim on `postgrest`. Its image is `FROM scratch` with no shell; it reads secrets with PostgREST's `@/run/secrets/<name>` syntax instead.
- Never override `shared_preload_libraries` on `postgres`. The image already preloads `pg_net`, `pg_cron` and others; a `-c shared_preload_libraries=…` replaces that list and breaks the migrations that need them.
- Never put a secret in `.env` or `.env.example`.
- Never publish Studio. It has no auth; it is off unless `STUDIO_REPLICAS=1`.
- Never assume more than one node. The stack bind-mounts files from `${CARBON_REPO}` on the host. More nodes need registry images, Swarm `configs` and shared storage.

## Enforced by a check

- None. No check reads this folder. `deployments-set-required-env` covers `sst.config.ts`, local `crbn up` and Vercel, not this stack.

## Copy from

- A service that reads secrets through the shim: `erp` in `contrib/deploying/simple-docker-caddy/docker-compose.prod.yml`.
- A service that reads secrets as files: `postgrest` in the same file.
- A lifecycle command: `cmd_migrate` in `contrib/deploying/simple-docker-caddy/deploy.sh`.
- Registry mode: `cmd_build` and `cmd_deploy` in `deploy.sh`, which skip the build and resolve images when `CARBON_REGISTRY` is set.

## Terms

- Shim — `bin/secrets-entrypoint.sh`. Swarm gives secrets as files; most images read only environment variables, including Postgres connection strings that hold the password.
- Gateway — the Envoy service (`envoy/`) that fronts auth, REST, storage, realtime and functions. Caddy sends `{$SUPABASE_HOST}` to `gateway:8000`.
- Bind-mounted repo paths — the stack mounts `packages/database/supabase/functions` and `packages/dev/docker/edge-main` from the checkout; it does not copy them.

## See also

- `contrib/deploying/simple-docker-caddy/README.md` — operator steps, Postgres upgrades
- `.claude/rules/sst-deployment-infrastructure.md` — the managed AWS path
- `packages/dev/docs/dev-shared-redis.md` — Redis in development
