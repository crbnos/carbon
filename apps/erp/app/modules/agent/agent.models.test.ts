// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type ChatMessage,
  chatRequest,
  fromUIMessage,
  MAX_MESSAGE_CHARS,
  toUIMessage
} from "./agent.models";

describe("chatRequest", () => {
  it("accepts a new question and defaults the trigger", () => {
    const parsed = chatRequest.parse({
      threadId: "agt_1",
      text: "  what is batching "
    });
    expect(parsed).toMatchObject({
      threadId: "agt_1",
      trigger: "submit-message",
      text: "what is batching"
    });
  });

  it("accepts a retry with no text", () => {
    expect(
      chatRequest.safeParse({
        threadId: "agt_1",
        trigger: "regenerate-message"
      }).success
    ).toBe(true);
  });

  it("refuses a new question with no text, or one over the cap", () => {
    expect(chatRequest.safeParse({ threadId: "agt_1" }).success).toBe(false);
    expect(
      chatRequest.safeParse({ threadId: "agt_1", text: "   " }).success
    ).toBe(false);
    expect(
      chatRequest.safeParse({
        threadId: "agt_1",
        text: "x".repeat(MAX_MESSAGE_CHARS + 1)
      }).success
    ).toBe(false);
  });
});

describe("toUIMessage → fromUIMessage", () => {
  it("shows a reopened answer as it was stored, failed tool calls included", () => {
    const stored: ChatMessage = {
      id: "agm_answer",
      role: "assistant",
      parts: [
        { type: "text", text: "Batching groups operations." },
        {
          type: "tool",
          toolCallId: "c1",
          name: "present_link",
          state: "done",
          input: { label: "Batching docs", url: "https://docs.carbon.ms/x" },
          output: { shown: true }
        },
        {
          type: "tool",
          toolCallId: "c2",
          name: "navigate",
          state: "error",
          input: { key: "nope" },
          output: { error: "That page could not be opened" }
        }
      ]
    };
    expect(fromUIMessage(toUIMessage(stored))).toEqual(stored);
  });
});
