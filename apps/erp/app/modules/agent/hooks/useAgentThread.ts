// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import type { UIMessage } from "@tanstack/ai";
import { useChat } from "@tanstack/ai-react";
import posthog from "posthog-js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ChatMessage,
  type ChatRequest,
  fromUIMessage,
  toUIMessage
} from "~/modules/agent/agent.models";
import { useAgentStore } from "~/stores/agent";
import { path } from "~/utils/path";
import { useBrowsingContext } from "./useBrowsingContext";

const logger = getLogger("erp", "agent", "thread");

/** The text of the newest user message — the only thing a send puts on the wire. */
function lastUserText(messages: UIMessage[]): string | undefined {
  const last = messages.findLast((m) => m.role === "user");
  return last?.parts
    .map((p) => (p.type === "text" ? p.content : ""))
    .join("")
    .trim();
}

const TURN_FAILED_MESSAGE =
  "The assistant couldn't answer that. Please try again.";

/**
 * Owns the agent's chat transport and thread lifecycle (send / load / reset),
 * so AgentPanel stays presentational. Sends are serialized to one turn at a time
 * and thread pre-creation is deduped, so neither the input nor a block action can
 * stack turns or spawn duplicate threads.
 */
export function useAgentThread() {
  const threadId = useAgentStore((s) => s.threadId);
  const setThread = useAgentStore((s) => s.setThread);
  const context = useBrowsingContext();

  // Refs so the transport closure and the send guard always read the latest values.
  const threadIdRef = useRef<string | null>(threadId);
  threadIdRef.current = threadId;
  const contextRef = useRef<typeof context | null>(context);
  contextRef.current = context;

  // Set just before reload(), so the request says it retries the stored question.
  const retryingRef = useRef(false);

  // The chat client reads the fetcher once, so it reads the latest values from refs.
  // Only the newest question travels: the server loads the thread's history itself,
  // so nothing held in the browser reaches the model. A retry sends it too, for when
  // the first attempt was refused before the server saved it.
  const fetcher = useCallback(
    async (
      { messages, runId }: { messages: UIMessage[]; runId: string },
      { signal }: { signal: AbortSignal }
    ) => {
      const trigger: ChatRequest["trigger"] = retryingRef.current
        ? "regenerate-message"
        : "submit-message";
      retryingRef.current = false;
      const response = await fetch(path.to.api.agentChat, {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId: threadIdRef.current,
          runId,
          trigger,
          text: lastUserText(messages),
          context: contextRef.current
        })
      });
      // A refusal (rate limit, AI off) carries the reason to show as its body.
      if (!response.ok) {
        throw new Error((await response.text()) || TURN_FAILED_MESSAGE);
      }
      return response;
    },
    []
  );

  // One chat client for the panel's lifetime: its id is not the thread's, because the
  // thread is created on the first send and a new id would replace the client mid-send.
  const [clientId] = useState(() => `agent-${crypto.randomUUID()}`);
  const {
    messages: uiMessages,
    sendMessage,
    setMessages,
    status,
    stop,
    clear,
    reload,
    error: chatError
  } = useChat({ threadId: clientId, fetcher });
  const messages = useMemo(
    () =>
      uiMessages.flatMap((message) => {
        const shown = fromUIMessage(message);
        return shown ? [shown] : [];
      }),
    [uiMessages]
  );
  // Set when a send could not even start (no thread); the chat's own error covers the rest.
  const [sendError, setSendError] = useState<Error | null>(null);
  const error = chatError ?? sendError ?? undefined;

  const isStreaming = status === "streaming" || status === "submitted";
  const isStreamingRef = useRef(isStreaming);
  isStreamingRef.current = isStreaming;

  // Fire agent_stream_completed when a streaming turn returns to idle.
  const prevStatus = useRef(status);
  useEffect(() => {
    if (
      (prevStatus.current === "streaming" ||
        prevStatus.current === "submitted") &&
      status === "ready"
    ) {
      posthog.capture("agent_stream_completed", {
        messageCount: messages.length
      });
    }
    prevStatus.current = status;
  }, [status, messages.length]);

  // Pre-create the thread so the server and client agree on its id. Concurrent
  // callers (e.g. a burst of block clicks) share one in-flight request so we never
  // spawn duplicate threads.
  const createInFlight = useRef<Promise<string | null> | null>(null);
  function ensureThread(): Promise<string | null> {
    if (threadIdRef.current) return Promise.resolve(threadIdRef.current);
    if (!createInFlight.current) {
      createInFlight.current = fetch(path.to.api.agentThreads, {
        method: "POST",
        body: new FormData()
      })
        .then((res) => {
          if (!res.ok) throw new Error(`Thread create failed: ${res.status}`);
          return res.json() as Promise<{ data: { threadId: string } | null }>;
        })
        .then((result) => {
          const id = result.data?.threadId ?? null;
          // Don't clobber a thread that loadThread/newThread selected while this
          // create was in flight — only adopt the new id if nothing was set meanwhile.
          if (id && !threadIdRef.current) {
            threadIdRef.current = id;
            setThread(id);
          }
          return threadIdRef.current ?? id;
        })
        .catch((error) => {
          logger.warning("Failed to create an agent thread", { error });
          return null;
        })
        .finally(() => {
          createInFlight.current = null;
        });
    }
    return createInFlight.current;
  }

  // Guards the async gap between the isStreaming check and sendMessage, so rapid
  // clicks can't fire duplicate turns before the stream status flips.
  const isPreparingRef = useRef(false);
  // A question whose thread could not be created never reached useChat, so Retry resends it.
  const unsentRef = useRef<string | null>(null);
  async function send(text: string) {
    // One turn at a time: ignore sends (from the input or a block action) mid-stream.
    if (isStreamingRef.current || isPreparingRef.current) return;
    isPreparingRef.current = true;
    try {
      posthog.capture("agent_message_sent", {
        hasContext: !!contextRef.current
      });
      setSendError(null);
      const id = await ensureThread();
      if (!id) {
        unsentRef.current = text;
        setSendError(new Error("Could not start a conversation"));
        return;
      }
      unsentRef.current = null;
      void sendMessage(text);
    } finally {
      isPreparingRef.current = false;
    }
  }

  // Re-answer the last question after a failed turn, from the stored thread — or resend
  // a question that never left the browser.
  const retry = () => {
    if (isStreamingRef.current) return;
    const unsent = unsentRef.current;
    if (unsent) {
      void send(unsent);
      return;
    }
    setSendError(null);
    retryingRef.current = true;
    void reload();
  };

  // Switching threads stops the current answer, and a slow response for a thread the
  // user has already left is ignored, so one thread's messages never show under another.
  const loadSeq = useRef(0);

  // Reset in place (no navigation) so the panel never flickers closed.
  const newThread = useCallback(() => {
    ++loadSeq.current;
    unsentRef.current = null;
    stop();
    // clear() empties the messages and the chat's error.
    clear();
    setSendError(null);
    setThread(null);
    threadIdRef.current = null;
  }, [clear, setThread, stop]);

  const loadThread = useCallback(
    async (id: string) => {
      const seq = ++loadSeq.current;
      stop();
      clear();
      setSendError(null);
      setThread(id);
      threadIdRef.current = id;
      const res = await fetch(path.to.api.agentThread(id));
      if (seq !== loadSeq.current) return;
      if (!res.ok) {
        // Stale/archived thread (e.g. a persisted id resumed from a previous
        // session) — fall back to a fresh chat so sends don't post to a dead thread.
        newThread();
        return;
      }
      // The server returns the thread ready to show (`toDisplayMessages`).
      const data = (await res.json()) as { messages: ChatMessage[] };
      if (seq !== loadSeq.current) return;
      setMessages(data.messages.map(toUIMessage));
    },
    [clear, newThread, setMessages, setThread, stop]
  );

  // Resume the last chat when the panel opens: if it mounted with a persisted thread
  // id (restored from sessionStorage), load that thread's history. A new chat
  // (threadId null) stays blank — so the agent resumes until the user starts a new one.
  const didResume = useRef(false);
  useEffect(() => {
    if (didResume.current) return;
    didResume.current = true;
    if (threadIdRef.current) void loadThread(threadIdRef.current);
  }, [loadThread]);

  return {
    messages,
    error,
    isStreaming,
    send,
    retry,
    stop,
    loadThread,
    newThread,
    // Escape hatch for the dev-only block viewer; not for feature code.
    showMessage: useCallback(
      (message: ChatMessage) =>
        setMessages([...uiMessages, toUIMessage(message)]),
      [setMessages, uiMessages]
    )
  };
}
