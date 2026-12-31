// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { chat } from "@tanstack/ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { type CreateAiArgs, createAi } from "./ai";

vi.mock("@tanstack/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/ai")>()),
  chat: vi.fn()
}));

const chatMock = vi.mocked(chat);

const schema = z.object({ partId: z.string() });

const withInstance: CreateAiArgs = {
  companyId: "company-1",
  company: null,
  instance: {
    creds: { provider: "openai", apiKey: "sk-test" },
    model: { provider: "openai", model: "gpt-6-luna" }
  },
  controlled: false,
  gates: { AI_AGENT: true }
};

beforeEach(() => {
  chatMock.mockReset();
});

describe("createAi", () => {
  it("returns off and makes no call when no key is set up", async () => {
    const ai = createAi({ ...withInstance, instance: null });
    const result = await ai.structured("quoteLineFromFile", {
      schema,
      prompt: "P-100 rev B.step"
    });
    expect(result.error).toEqual({ kind: "off", reason: "AI is not set up" });
    expect(chatMock).not.toHaveBeenCalled();
  });

  it("calls chat once with the schema, a thread id and the middleware", async () => {
    chatMock.mockResolvedValue({ partId: "P-100" } as never);
    const ai = createAi(withInstance);
    const result = await ai.structured("quoteLineFromFile", {
      schema,
      system: "Read part numbers.",
      prompt: "P-100 rev B.step",
      threadId: "quote-1"
    });

    expect(result).toEqual({ data: { partId: "P-100" }, error: null });
    expect(chatMock).toHaveBeenCalledTimes(1);
    const options = chatMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(options.outputSchema).toBe(schema);
    expect(options.threadId).toBe("quote-1");
    expect(options.stream).toBe(false);
    expect(options.systemPrompts).toEqual(["Read part numbers."]);
    expect(options.middleware).toHaveLength(1);
    expect((options.adapter as { model: string }).model).toBe("gpt-6-luna");
  });

  it("sends images as base64 data parts after the prompt", async () => {
    chatMock.mockResolvedValue({ partId: "P-100" } as never);
    await createAi(withInstance).structured("inspectionBalloon", {
      schema,
      prompt: "Read the callout.",
      images: [{ data: new Uint8Array([1, 2, 3]), mediaType: "image/png" }]
    });
    const options = chatMock.mock.calls[0]![0] as {
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(options.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", content: "Read the callout." },
          {
            type: "image",
            source: { type: "data", value: "AQID", mimeType: "image/png" }
          }
        ]
      }
    ]);
  });

  it("returns the error and does not throw when the call fails", async () => {
    chatMock.mockRejectedValue(new Error("401 Incorrect API key"));
    const result = await createAi(withInstance).structured(
      "quoteLineFromFile",
      { schema, prompt: "P-100.step" }
    );
    expect(result).toEqual({
      data: null,
      error: {
        kind: "error",
        message: "401 Incorrect API key",
        cause: new Error("401 Incorrect API key")
      }
    });
  });

  // TanStack ends a cancelled run without an error: a text call resolves with
  // the text it had, a structured call fails with "produced no result".
  const answersOnAbort = (answer: () => unknown) =>
    chatMock.mockImplementation(
      ((options: { abortController: AbortController }) =>
        new Promise((resolve, reject) =>
          options.abortController.signal.addEventListener("abort", () => {
            try {
              resolve(answer());
            } catch (error) {
              reject(error);
            }
          })
        )) as never
    );

  it("fails with the timeout, not the partial text, when a text call runs out of time", async () => {
    answersOnAbort(() => ({ text: "Shop fl", chunks: [] }));
    const result = await createAi(withInstance).text("agentTitle", {
      prompt: "Name this thread",
      timeoutMs: 5
    });
    expect(result.data).toBeNull();
    expect(result.error).toMatchObject({
      kind: "error",
      message: "AI call timed out after 5 ms"
    });
  });

  it("fails with the timeout when a structured call runs out of time", async () => {
    answersOnAbort(() => {
      throw new Error("structured output finalization produced no result");
    });
    const result = await createAi(withInstance).structured(
      "documentExtraction",
      { schema, prompt: "Read the invoice.", timeoutMs: 5 }
    );
    expect(result.error).toMatchObject({
      kind: "error",
      message: "AI call timed out after 5 ms"
    });
  });

  it("returns the text of a text call", async () => {
    chatMock.mockResolvedValue({
      text: "Shop floor setup",
      chunks: []
    } as never);
    const result = await createAi(withInstance).text("agentTitle", {
      prompt: "Name this thread"
    });
    expect(result).toEqual({ data: "Shop floor setup", error: null });
    const options = chatMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(options.stream).toBe(false);
    expect(options.outputSchema).toBeUndefined();
  });

  it("gives a streaming caller the adapter and middleware it needs", () => {
    const resolved = createAi(withInstance).model("agentChat", "thread-1");
    expect(resolved).toMatchObject({
      kind: "model",
      keySource: "instance",
      ref: { provider: "openai", model: "gpt-6-luna" },
      threadId: "thread-1"
    });
  });
});
