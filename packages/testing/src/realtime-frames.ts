// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Realtime's websocket frames, as lines of a failed test's `network`
 * attachment. A page that misses a live update shows there whether its
 * channel joined, was refused, was closed, or never got the broadcast.
 *
 * Realtime sends text as a Phoenix array, `[joinRef, ref, topic, event,
 * payload]`, and a broadcast as binary: a kind byte (4), the topic, event and
 * metadata lengths, the payload encoding (1 is JSON), then those parts
 * (`Serializer` in `@supabase/realtime-js`).
 */

type Frame = [
  string | null,
  string | null,
  string,
  string,
  Record<string, unknown> | null
];

const USER_BROADCAST = 4;
const JSON_ENCODING = 1;

/** The ids a broadcast names, or "all" for a resync (null ids). */
const idsOf = (payload: unknown) => {
  const { table, op, ids } = (payload ?? {}) as {
    table?: string;
    op?: string;
    ids?: string[] | null;
  };
  const which = Array.isArray(ids) ? `${ids.length} ids` : "all rows";
  return `${op ?? "?"} ${table ?? "?"} (${which})`;
};

function describeBinary(frame: Uint8Array): string | undefined {
  if (frame[0] !== USER_BROADCAST || frame.length < 5) return undefined;
  const topicSize = frame[1]!;
  const eventSize = frame[2]!;
  const metadataSize = frame[3]!;
  const encoding = frame[4]!;
  const text = new TextDecoder();
  let at = 5;
  const topic = text.decode(frame.subarray(at, at + topicSize));
  at += topicSize + eventSize + metadataSize;
  if (encoding !== JSON_ENCODING) return `← broadcast ${topic}`;
  try {
    const payload: unknown = JSON.parse(text.decode(frame.subarray(at)));
    return `← broadcast ${topic} ${idsOf(payload)}`;
  } catch {
    return `← broadcast ${topic}`;
  }
}

/**
 * One line for a frame, or undefined for one not worth a line: heartbeats,
 * token refreshes, and what the page itself broadcasts.
 */
export function describeRealtimeFrame(
  payload: string | Uint8Array,
  direction: "sent" | "received"
): string | undefined {
  if (typeof payload !== "string") {
    return direction === "received" ? describeBinary(payload) : undefined;
  }
  let frame: Frame;
  try {
    frame = JSON.parse(payload) as Frame;
  } catch {
    return undefined;
  }
  if (!Array.isArray(frame)) return undefined;
  const [, , topic, event, body] = frame;
  if (topic === "phoenix") return undefined;
  if (direction === "sent") {
    if (event === "phx_join") return `→ join ${topic}`;
    if (event === "phx_leave") return `→ leave ${topic}`;
    return undefined;
  }
  switch (event) {
    case "phx_reply": {
      const { status, response } = (body ?? {}) as {
        status?: string;
        response?: { reason?: string };
      };
      const reason = response?.reason ? `: ${response.reason}` : "";
      return `← reply ${status ?? "?"} ${topic}${reason}`;
    }
    case "phx_close":
      return `← close ${topic}`;
    case "phx_error":
      return `← error ${topic}`;
    case "system": {
      const { status, message } = (body ?? {}) as {
        status?: string;
        message?: string;
      };
      return `← system ${status ?? "?"} ${topic}: ${message ?? ""}`;
    }
    case "broadcast":
      return `← broadcast ${topic} ${idsOf((body as { payload?: unknown } | null)?.payload)}`;
    default:
      return undefined;
  }
}
