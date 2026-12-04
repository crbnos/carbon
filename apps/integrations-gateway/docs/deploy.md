# Deployment

Decided 2026-11-19; nothing is deployed yet. CI builds the image on every release branch (`build-images.yml`, `carbon/integrations-gateway:<sha>`, its own job like the assembler's). `sst.config.ts` is written against `apps/assembler/sst.config.ts` and has not been run. Deploys are by hand from this directory (`pnpm exec sst deploy --stage …`) until a staging stage exists; the gateway is not in `deploy.yml` or the release image manifest.

## Shape

- One image: static Go binary plus the AWS Lambda Web Adapter (`Dockerfile`, repo-root context), so the same binary serves plain HTTP locally and APIGW events on Lambda.
- One SST stack per region, in Carbon's commercial AWS account: `prod-us` in us-east-1, `prod-eu` in eu-central-1, `staging` in us-east-1.
- Each stack: Lambda (image, 512 MB, 15 s), API Gateway HTTP API (`GET /` and `GET /{proxy+}`), optional regional custom domain (`GATEWAY_ORIGIN_DOMAIN`, `GATEWAY_CERT_ARN`).
- Secrets as Lambda environment variables: `GATEWAY_LOOKUP_SECRET_US`, `GATEWAY_LOOKUP_SECRET_EU`. Same values as each instance's `INTEGRATIONS_GATEWAY_SECRET`.
- `GATEWAY_EXTRA_FRAME_ANCESTORS` is for a local stand-in for Onshape only: each origin may frame the gateway and is trusted as Onshape's `server`. `sst.config.ts` refuses it on a `prod-*` stage.
- `/healthz` counts lookup failures per process, so on Lambda per container; the CloudWatch metric filter below is the aggregate.
- A Lambda pulls only from a private ECR repository in its own account, so the image is copied from `IMAGE_REGISTRY` into that account's `carbon/integrations-gateway`, as `deploy.yml` does for the assembler.

## Routing

- `integrations.carbon.ms` is a Cloudflare Load Balancer hostname on Carbon's Cloudflare zone (paid add-on), proxied.
- Two origin pools, one per region, each with one origin: that region's APIGW custom domain (for example `us.integrations.carbon.ms`, `eu.integrations.carbon.ms`, CNAMEs to the `apiDomainTarget` output, proxy off).
- Geo steering: Europe to the EU pool, everything else to the US pool; failover to the other pool when a monitor on `/healthz` fails.
- Known weakness: an EU user outside Europe, and all EU traffic during an eu-central-1 outage, goes through the US region. This goes in the data-handling statement before EU go-live.

## Onshape

- One Onshape OAuth application (Integrated Cloud App) with both instances' OAuth callbacks registered and the gateway's start page as the OAuth URL.
- Extension action URL (right panel, Part Studio and assembly contexts): `https://integrations.carbon.ms/onshape/panel?documentId={$documentId}&wv={$workspaceOrVersion}&wvId={$workspaceOrVersionId}&elementId={$elementId}&partNumber={$partNumber}&revision={$revision}&nodeId={$nodeId}&occurrencePath={$occurrencePath}&configuration={$configuration}`. Onshape appends `server`, `companyId`, `sessionCompanyId`, `userId`, `clientId`, `locale` and `theme`.
- Each instance sets `INTEGRATIONS_GATEWAY_ORIGINS=https://integrations.carbon.ms` (space-separated; a staging gateway can be listed beside it during a rollout) so its panel accepts the gateway as a parent (`frame-ancestors`), and `INTEGRATIONS_GATEWAY_SECRET`.

## Alerts

- CloudWatch metric filter on `event=lookup_failed` per instance, alarmed separately from Lambda errors (GitLab Cells: router and classifier fail separately). An instance without `INTEGRATIONS_GATEWAY_SECRET` answers 404, which counts as a failure: every instance the gateway lists must carry the secret.
- `error=instance rejected the gateway signature` means a secret mismatch and deserves its own alarm.

## Order

1. Staging stage, instances pointed at a staging Carbon, the Onshape test app's extension pointed at the staging URL.
2. Instances deploy `INTEGRATIONS_GATEWAY_*` and the lookup route; US connections get the one-off company id backfill.
3. `prod-us` and `prod-eu`; Cloudflare LB; the public Onshape app's extension URL moves to the gateway.
4. EU companies reconnect once (their connections were authorised against the EU Integrated app); the EU Integrated app is retired.
