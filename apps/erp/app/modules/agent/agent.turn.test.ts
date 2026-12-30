// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A turn runs the real chat loop and tools against a scripted model.

import { type StreamChunk, toServerSentEventsResponse } from "@tanstack/ai";
import { ChatClient } from "@tanstack/ai-react";
import { type FakeResponseStep, fakeText } from "@tanstack/ai/testing";
import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./agent.models";
import { answerTurn, type TurnResult } from "./agent.service";

const question: ChatMessage = {
  id: "agm_question",
  role: "user",
  parts: [{ type: "text", text: "where are my jobs" }]
};
const findJobs = { name: "find_page", input: { query: "jobs" } };

/** `disconnectAt`: the browser leaves once an event of that type reaches it. */
async function runTurn(responses: FakeResponseStep[], disconnectAt?: string) {
  const adapter = fakeText();
  adapter.setResponses(responses);
  const abortController = new AbortController();
  const events: Array<Record<string, unknown>> = [];
  let result: TurnResult | undefined;
  for await (const event of answerTurn({
    model: { adapter, middleware: [], threadId: "thread-1" },
    history: [question],
    today: "2026-12-30",
    abortController,
    onEnd: async (ended) => {
      result = ended;
    }
  })) {
    events.push(event as unknown as Record<string, unknown>);
    if (event.type === disconnectAt) abortController.abort();
  }
  return { events, result: result!, modelCalls: adapter.state.callCount };
}

describe("answerTurn", () => {
  it("streams one answer, its tool steps and text, under the id it is saved with", async () => {
    const { events, result } = await runTurn([
      { toolCalls: [findJobs] },
      { text: "Here are your jobs." }
    ]);

    const named = events.flatMap((event) =>
      [event.messageId, event.parentMessageId].filter(
        (id) => typeof id === "string"
      )
    );
    expect(new Set(named)).toEqual(new Set([result.message.id]));
    expect(result).toMatchObject({ failed: false, finishReason: "stop" });
    expect(result.message.parts).toEqual([
      {
        type: "tool",
        toolCallId: expect.any(String),
        name: "find_page",
        state: "done",
        input: { query: "jobs" },
        output: { pages: expect.any(Array) }
      },
      { type: "text", text: "Here are your jobs." }
    ]);
  });

  it("reaches the browser's chat client as one message, also when the model reasons before each step", async () => {
    const { events, result } = await runTurn([
      { thinking: "Find the page first.", toolCalls: [findJobs] },
      { thinking: "Now answer.", text: "Here are your jobs." }
    ]);
    async function* replay() {
      yield* events as unknown as StreamChunk[];
    }
    const client = new ChatClient({
      threadId: "thread-1",
      fetcher: async () => toServerSentEventsResponse(replay())
    });

    await client.sendMessage("where are my jobs");

    const answers = client
      .getMessages()
      .filter((message) => message.role === "assistant");
    expect(answers.map((message) => message.id)).toEqual([result.message.id]);
  });

  it("keeps an answer the browser left mid-stream as aborted, with what it had streamed", async () => {
    const { result } = await runTurn(
      [{ toolCalls: [findJobs] }, { text: "Here are your jobs." }],
      "TOOL_CALL_RESULT"
    );

    expect(result).toMatchObject({ failed: false, finishReason: "aborted" });
    expect(result.message.parts).toMatchObject([
      { type: "tool", name: "find_page", state: "done" }
    ]);
  });

  it("hands the turn back to the user after present_choice", async () => {
    const { result, modelCalls } = await runTurn([
      {
        toolCalls: [
          {
            name: "present_choice",
            input: {
              prompt: "Which plant?",
              options: [{ id: "a", label: "Plant A", value: "a" }]
            }
          }
        ]
      },
      { text: "Never asked for." }
    ]);

    expect(modelCalls).toBe(1);
    expect(result.message.parts).toMatchObject([
      { type: "tool", name: "present_choice", state: "done" }
    ]);
  });

  it("forbids tools on the last allowed step, so the turn ends with an answer", async () => {
    const { result, modelCalls } = await runTurn([
      ...Array.from({ length: 5 }, () => ({ toolCalls: [findJobs] })),
      ({ request }) => ({
        text: `toolChoice: ${String((request as { toolChoice?: unknown }).toolChoice)}`
      })
    ]);

    expect(modelCalls).toBe(6);
    expect(result.message.parts.at(-1)).toEqual({
      type: "text",
      text: "toolChoice: none"
    });
  });

  it("shows a failed model call as a plain message of its run, and keeps nothing of it", async () => {
    const { events, result } = await runTurn([
      { error: "upstream 500: internal detail" }
    ]);

    const started = events.find((event) => event.type === "RUN_STARTED");
    expect(events.filter((event) => event.type === "RUN_ERROR")).toEqual([
      expect.objectContaining({
        message: "The assistant couldn't answer that. Please try again.",
        runId: started?.runId,
        threadId: "thread-1"
      })
    ]);
    expect(JSON.stringify(events)).not.toContain("internal detail");
    expect(result.failed).toBe(true);
  });
});
