# AI SDK Usage in Carbon

## Do

- Take `ai`, `@ai-sdk/openai`, `@ai-sdk/anthropic` and `@ai-sdk/react` from the pnpm catalog (`pnpm-workspace.yaml`) as `catalog:`.
- Move those four versions together. Each provider release pins one `@ai-sdk/provider-utils`, and `@ai-sdk/react` pins an exact `ai`.
- Write the v7 names. The v5 and v6 names still compile; do not use them:
  - `instructions`, not "system".
  - `isStepCount(n)`, not "stepCountIs".
  - `onEnd` (on `streamText` and on a UI stream), not "onFinish".
  - `event.usage` for all steps, not "totalUsage".
  - `usage.inputTokenDetails.cacheReadTokens`, not "cachedInputTokens".
  - `await convertToModelMessages(...)`: it is async.
  - `createUIMessageStreamResponse` with the standalone `toUIMessageStream`, not "result.toUIMessageStreamResponse".
  - `generateText` with `output: Output.object({ schema })`, then read `output`. Not `generateObject`, "schemaName" or "schemaDescription".
- Make every property of an `Output.object` schema required. `@ai-sdk/openai` sends the schema in OpenAI's strict mode, which refuses optional keys with "invalid_json_schema". Use `.nullable()` for "may be absent".
- Design the schema for the answer the model gives, not by reusing a data validator. A `.partial()` or `.optional()` validator fails in strict mode.
- Pass `consumeSseStream: consumeStream` to `createUIMessageStreamResponse`, so `onEnd` still runs after the browser disconnects.
- Record a model error in `streamText`'s `onError`, not from the UI stream's outcome.

## Never

- Import `@ai-sdk/anthropic` outside the provider registry, `agentModel` in `apps/erp/app/modules/agent/agent.service.ts`.
- Import `ai` in code that must run on Node below 22. v7 is ESM-only.
- Remove ai 4 from the lockfile. It comes from `linguito`, the dev-only translation CLI, and nothing imports it.

## Copy from

- Structured extraction with a strict schema: `apps/erp/app/routes/api+/ai+/csv+/$table.columns.tsx` (the action).
