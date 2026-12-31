// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { UIMessage } from "@tanstack/ai";
import { z } from "zod";
import type { BrowsingContext } from "./types";

/**
 * Caps on what one request can put into the model's context (every step re-sends it).
 */
export const MAX_MESSAGE_CHARS = 4_000;
const MAX_CONTEXT_CHARS = 500;

export const browsingContext = z.object({
  route: z.string().max(MAX_CONTEXT_CHARS),
  object: z.string().max(MAX_CONTEXT_CHARS).optional(),
  id: z.string().max(MAX_CONTEXT_CHARS).optional(),
  type: z.enum(["record", "list"]).optional(),
  label: z.string().max(MAX_CONTEXT_CHARS)
}) satisfies z.ZodType<BrowsingContext>;

/**
 * The browser sends only its newest question; the server loads the rest of the thread
 * from the database, so nothing the browser holds reaches the model. A retry
 * (`regenerate-message`) answers the stored, unanswered question, and uses `text` only when
 * that question never reached the database.
 */
export const chatRequest = z
  .object({
    threadId: z.string().min(1),
    /** The browser's id for the run, so its chat client can follow the run's events. */
    runId: z.string().min(1).max(200).optional(),
    trigger: z
      .enum(["submit-message", "regenerate-message"])
      .default("submit-message"),
    text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS).optional(),
    context: browsingContext.nullable().optional()
  })
  .refine((r) => r.trigger === "regenerate-message" || r.text !== undefined, {
    message: "text is required",
    path: ["text"]
  });
export type ChatRequest = z.infer<typeof chatRequest>;

// Messages

/** A tool call in an answer. `running` has no result yet; `done` and `error` returned. */
export type ChatToolPart = {
  type: "tool";
  toolCallId: string;
  name: string;
  state: "running" | "done" | "error";
  input: unknown;
  output?: unknown;
};
export type ChatPart = { type: "text"; text: string } | ChatToolPart;

/**
 * A chat message as Carbon stores, sends to the model and shows it. The AI
 * library's own message types stay in the stream (`collectAnswer`) and the
 * hook (`fromUIMessage`).
 */
export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  parts: ChatPart[];
};

export const messageText = (message: ChatMessage) =>
  message.parts.map((part) => (part.type === "text" ? part.text : "")).join("");

/** A tool's arguments or result as the stream carries them: JSON text, parsed. */
export const parseToolJson = (value: unknown) => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
};

/**
 * The chat client's message as the panel shows it: text, and each tool call
 * with its result folded in. Thinking and other parts are not shown.
 */
export function fromUIMessage(message: UIMessage): ChatMessage | null {
  if (message.role !== "user" && message.role !== "assistant") return null;
  const results = new Map(
    message.parts.flatMap((part) =>
      part.type === "tool-result" ? [[part.toolCallId, part] as const] : []
    )
  );
  const parts = message.parts.flatMap((part): ChatPart[] => {
    if (part.type === "text") return [{ type: "text", text: part.content }];
    if (part.type !== "tool-call") return [];
    const result = results.get(part.id);
    const output =
      part.output !== undefined ? part.output : parseToolJson(result?.content);
    const state: ChatToolPart["state"] =
      result?.state === "error" || part.state === "error"
        ? "error"
        : result?.state === "complete" || part.output !== undefined
          ? "done"
          : "running";
    return [
      {
        type: "tool",
        toolCallId: part.id,
        name: part.name,
        state,
        input: part.input ?? parseToolJson(part.arguments),
        ...(state === "running" ? {} : { output })
      }
    ];
  });
  return { id: message.id, role: message.role, parts };
}

/** A stored thread, loaded into the chat client. */
export function toUIMessage(message: ChatMessage): UIMessage {
  return {
    id: message.id,
    role: message.role,
    parts: message.parts.flatMap((part): UIMessage["parts"] => {
      if (part.type === "text") return [{ type: "text", content: part.text }];
      return [
        {
          type: "tool-call",
          id: part.toolCallId,
          name: part.name,
          arguments: JSON.stringify(part.input ?? {}),
          input: part.input,
          state: "complete",
          output: part.output
        },
        {
          type: "tool-result",
          toolCallId: part.toolCallId,
          content: JSON.stringify(part.output ?? null),
          state: part.state === "error" ? "error" : "complete"
        }
      ];
    })
  };
}

/**
 * The assistant message id is minted by the server and is the row's id, so feedback
 * lands on the exact answer the thumbs were shown under.
 */
export const feedbackValidator = z.object({
  messageId: z.string().min(1),
  feedback: z.enum(["up", "down"]),
  note: z.string().max(MAX_MESSAGE_CHARS).optional()
});

// UI blocks

/**
 * Input schemas for the agent's UI-block tools. Each schema IS the block's data shape,
 * validated by the AI SDK when the model calls the tool.
 */
export const choiceBlock = z.object({
  prompt: z.string().optional(),
  options: z
    .array(z.object({ id: z.string(), label: z.string(), value: z.string() }))
    .min(1),
  multiSelect: z.boolean().optional(),
  allowFreeText: z.boolean().optional(),
  freeTextPlaceholder: z.string().optional()
});
// Only allow safe link targets: absolute http(s) URLs or root-relative in-app paths.
// Blocks javascript:/data:/vbscript: and other script-bearing schemes the model could emit.
const safeUrl = z.string().refine(
  (u) => {
    if (u.startsWith("/")) return true; // in-app relative link
    try {
      const { protocol } = new URL(u);
      return protocol === "http:" || protocol === "https:";
    } catch {
      return false;
    }
  },
  { message: "Unsafe or invalid URL" }
);

export const linkBlock = z.object({ label: z.string(), url: safeUrl });
export const buttonBlock = z.object({ label: z.string(), message: z.string() });

/**
 * navigate never takes a freehand URL. The model discovers a page with `find_page` and sends
 * back its `key` (a `path.to` key) plus any `params` (e.g. a record id it looked up). The
 * client resolves that key against the generated page manifest (`PAGES` in agent.service.ts) — an unknown
 * key or one outside the safe /x page set simply no-ops. See `PAGES` in agent.service.ts for the allowlist.
 */
export const navigateBlock = z.object({
  key: z.string().min(1),
  // Positional args the page needs, in order — usually a single record id. Omit for a page
  // that takes none (a list/module page).
  params: z.array(z.string()).optional(),
  label: z.string().optional()
});

export type ChoiceBlock = z.infer<typeof choiceBlock>;
export type LinkBlock = z.infer<typeof linkBlock>;
export type ButtonBlock = z.infer<typeof buttonBlock>;
export type NavigateBlock = z.infer<typeof navigateBlock>;

/**
 * Tool names that render as rich UI blocks (vs the quiet read-tool step line).
 */
export const UI_BLOCK_TOOLS = [
  "present_choice",
  "present_link",
  "present_button",
  "navigate"
] as const;

/**
 * Ephemeral tools: never persisted, fire-once, never replayed on history load.
 */
export const EPHEMERAL_TOOLS = new Set<string>(["navigate"]);

export const isEphemeralTool = (name: string) => EPHEMERAL_TOOLS.has(name);
export const isUiBlockTool = (name: string) =>
  (UI_BLOCK_TOOLS as readonly string[]).includes(name);
