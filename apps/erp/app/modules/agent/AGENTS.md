# The in-app agent's chat

The agent answers questions about Carbon and takes people to pages. Its model is the company's `agentChat` choice in `@carbon/ai` (`ai.model`). It runs on TanStack AI: `chat()` on the server, `useChat` from `@tanstack/ai-react` in the browser. Every other AI call uses `ai.structured` or `ai.text`: read `packages/ai/AGENTS.md`. The docs corpus, the threads and the tools: `.claude/rules/agent-knowledge-base.md`.

## The rules are the test titles

```bash
cd apps/erp && pnpm exec vitest list app/modules/agent
```

## Rules no test proves yet

- The chat route resolves the model before `startAgentTurn` saves the question. An "off" model answers 409 with its reason. The plan gate is in `resolveModel`: a company with its own provider has the agent on every plan.
- The panel shows a refusal's body text. The chat client drops a non-2xx body, so the `fetcher` in `useAgentThread` reads it and throws it.
- `useChat` keys on one client id for the panel's life, not on the thread id. A new `threadId` replaces the chat client, and the thread is created during the first send.
- A browser that disconnects stops the run (`toServerSentEventsResponse` cancels it). The answer so far is saved with the finish reason "aborted".
- A retry sets `retryingRef` before `reload()`, so the request says `trigger: "regenerate-message"`. `reload()` has no such field.
- The agent is hidden where the server would refuse it (`useAgentAvailable`, from `aiShellState` in the layout loader).

## Do

- Show and store messages as `ChatMessage` (`agent.models.ts`). TanStack's `UIMessage` stays in `fromUIMessage`, `toUIMessage` and the hook; its stream events stay in `answerTurn`.
- Add a tool in `createAgentTools` with `toolDefinition({ name, description, inputSchema }).server(fn)`. Keep its output small: it is re-sent on every later step.
- Take `@tanstack/ai` and `@tanstack/ai-react` from the pnpm catalog (`pnpm-workspace.yaml`) as `catalog:`, at the versions `@carbon/ai` uses.
- Test a turn against `fakeText` from `@tanstack/ai/testing`, as `agent.turn.test.ts` does.

## Never

- Send the browser's messages to the model. The server builds the history from the stored thread (`buildModelHistory`), and the fetcher sends only the newest question.
- Stream a model error's text. `answerTurn` sends a plain message and logs the error.
- Name a vendor or a model in this module. The company's AI settings choose them.

## Copy from

- A turn against a scripted model: `agent.turn.test.ts`.
- The browser side: `useChat` with a `fetcher` (`apps/erp/app/modules/agent/hooks/useAgentThread.ts`).

## Terms

- Turn — one question and its answer: up to `MAX_STEPS` model calls, ending early after `present_choice` (`continueAnswering`).
- Answer id — minted by the server per turn. Every stream event names it (`withAnswerId`), so the browser shows one message and its feedback targets the saved row.

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/in-app-agent.md`, which loads for those files and points here.
