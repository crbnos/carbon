# @carbon/ai

Every AI call in Carbon goes through this package. A call site names a feature (`importColumnMapping`), never a vendor or a model. The package resolves the feature to a model, builds a TanStack AI adapter for it, and records one OpenTelemetry span per call.

## The rules are the test titles

```bash
cd packages/ai && pnpm exec vitest list
```

## Rules no test proves yet

- `./features` and `./choose` are client-safe: `./features` imports nothing, and `./choose` imports only `./features` and types. The settings drawer and ERP hooks import them. Never import `@tanstack/*` or `@carbon/env` there.
- `instanceAiConfig()` reads env once per process.
- `providerCapabilities` assumes every chat model can return structured output and use tools. Only image input comes from the adapter's model metadata.
- In a controlled environment (`CONTROLLED_ENVIRONMENT`) a company feature never falls back to the server's key, but an `instance` feature (lead classification) still uses it: `getInstanceAi` passes `controlled: false`. Changing that is an ITAR policy decision, not a fix.
- Bedrock goes through Converse, the only Bedrock API that serves Claude. `BundledBedrockConverse` imports the AWS client by name, so the server build bundles it; TanStack's own import is a variable no bundler follows.

## Where to start reading

- The features and their slots: `AI_FEATURES` in `src/features.ts`.
- Which model serves a feature: `chooseModel` in `src/choose.ts`. `resolveModel` (`src/resolve.ts`) adds the credentials and the capability check. The settings drawer runs `chooseModel` on the unsaved form, through `previewAiSettings` in `@carbon/ee`, to show each feature's model.
- The adapters: `src/providers.ts`. The default model per provider: `PROVIDER_DEFAULT_MODELS` in `src/features.ts`.
- The server's own key: `readInstanceAiConfig` in `src/instance.ts`.
- The call helpers: `createAi` and `getInstanceAi` in `src/ai.ts`.
- The span attributes: `src/telemetry.ts`.
- A company's settings: `getAi` in `@carbon/ee/ai.server`, which builds `CompanyAiConfig` from the AI integration (`parseAiSettings`).

## Domain terms

- Feature — one AI use in Carbon, with a slot and the capabilities it needs.
- Slot — `smart` or `fast`, the company's two model choices. An `instance` feature serves Carbon itself and always uses the server's key.
- Pin — a company's model for one feature, in place of its slot.
- Model reference — `provider:model`, split on the first colon (`compatible:llama3.3:70b`).
- Instance key — `AI_API_KEY` (alias `OPENAI_API_KEY`), `AI_BASE_URL` and `AI_MODEL`. One OpenAI-protocol provider and one model for every feature.
- Key source — `company` or `instance`, on every span.

## Default models

`PROVIDER_DEFAULT_MODELS` names one model per provider. A test checks that each is in its adapter's model list and is not a model OpenAI retires on 2027-01-14 (`gpt-4o`, `gpt-4o-mini`, `gpt-4.1`, `gpt-4.1-mini`).

| Provider          | Default                                        |
| ----------------- | ---------------------------------------------- |
| openai            | `gpt-6-luna`                                   |
| anthropic         | `claude-sonnet-5-6`                            |
| gemini            | `gemini-3.8-flash`                             |
| bedrock           | `us.anthropic.claude-sonnet-4-5-20250929-v1:0` |
| openrouter        | `openai/gpt-6-luna`                            |
| azure, compatible | none: the admin names a deployment or a model  |

## Never

- Call `chat()` from a call site for a one-off call. Use `ai.structured` or `ai.text`, which return `{ data, error }` and never throw.
- Pass `temperature`. GPT-6 models refuse it unless reasoning is off, and each provider names it differently. The helpers take none.
- Put prompt or completion text on a span. Customer data must not reach Carbon's traces.
- Add a hardcoded price table. The span carries the provider's token counts and `gen_ai.usage.cost` when the provider reports it.
- Use `getInstanceAi` for a company feature. It skips the company's settings.

## How it connects

- @carbon/env — the instance key.
- @carbon/logger — the tracer (`@carbon/logger/span`) and the logger.
- @carbon/ee — the AI integration: `getAi` and `getAiSettingsDrawer` read it, and `aiHealthcheck` proves each model it names.
- apps/erp — the settings drawer body, `AiSettings` (`app/modules/settings/ui/Integrations/AiSettings.tsx`). It owns the drawer's copy; `config.tsx` keeps only the fields and their defaults.
- apps/erp, @carbon/jobs, @carbon/ee — the call sites.

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/ai-integration.md`, which loads for those files and points here.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ai
```
