// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCallback, useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import { path } from "#/utils/path";

/** How long the question waits for an answer before the timer stops. */
export const IDLE_ANSWER_MS = 60_000;

const INPUT_EVENTS = [
  "pointerdown",
  "pointermove",
  "keydown",
  "wheel"
] as const;
const TICK_MS = 1000;
/** The server's view of activity may lag this much (`idle-timers` allows for it). */
const HEARTBEAT_MS = 60_000;

/**
 * Asks "Are you still working?" once the screen has seen no input for
 * `timeoutMinutes` while the operator's timer runs, and stops their timer if
 * nobody answers within `IDLE_ANSWER_MS`. Off when `timeoutMinutes` is null.
 * Input lives in refs, so only asking and answering re-render.
 *
 * While the timer runs, input also sends a throttled heartbeat: the server
 * sweep ends the time of an operator whose screen went away without asking
 * (a closed tab, a sleeping tablet). The screen only asks: the server ends
 * the time at the operator's last heartbeat (`@carbon/database/idle-time`).
 */
export function useIdleTimerCheck({
  timeoutMinutes,
  running
}: {
  timeoutMinutes: number | null;
  running: boolean;
}) {
  const { submit } = useFetcher();
  const lastInputAt = useRef(0);
  const lastHeartbeatAt = useRef(0);
  const askedAtRef = useRef<number | null>(null);
  // When the question appeared: the countdown runs to it plus IDLE_ANSWER_MS.
  const [askedAt, setAskedAt] = useState<number | null>(null);

  const close = useCallback(() => {
    askedAtRef.current = null;
    setAskedAt(null);
  }, []);

  // A plain fetch, not a fetcher: a heartbeat must not revalidate the page.
  const heartbeat = useCallback((now: number) => {
    lastHeartbeatAt.current = now;
    void fetch(path.to.idleHeartbeat, {
      method: "POST",
      credentials: "same-origin",
      keepalive: true
    }).catch(() => {
      // Best effort: a missed beat only brings the sweep closer.
    });
  }, []);

  const stop = useCallback(() => {
    // Not asked again while the stop is on its way.
    lastInputAt.current = Date.now();
    close();
    submit({}, { method: "post", action: path.to.endIdleTimers });
  }, [close, submit]);

  const stillWorking = useCallback(() => {
    const now = Date.now();
    lastInputAt.current = now;
    close();
    heartbeat(now);
  }, [close, heartbeat]);

  const enabled = !!timeoutMinutes && running;
  useEffect(() => {
    if (!enabled || !timeoutMinutes) return;
    const idleMs = timeoutMinutes * 60_000;
    // A timer that just started, or a page just opened, counts as input.
    const start = Date.now();
    lastInputAt.current = start;
    heartbeat(start);
    // Input while asking is not an answer: only the buttons answer.
    const onInput = () => {
      if (askedAtRef.current !== null) return;
      const now = Date.now();
      lastInputAt.current = now;
      if (now - lastHeartbeatAt.current >= HEARTBEAT_MS) heartbeat(now);
    };
    for (const name of INPUT_EVENTS) {
      window.addEventListener(name, onInput, { passive: true, capture: true });
    }
    const tick = window.setInterval(() => {
      const now = Date.now();
      if (askedAtRef.current === null) {
        if (now - lastInputAt.current < idleMs) return;
        askedAtRef.current = now;
        setAskedAt(now);
      } else if (now - askedAtRef.current >= IDLE_ANSWER_MS) {
        stop();
      }
    }, TICK_MS);
    return () => {
      for (const name of INPUT_EVENTS) {
        window.removeEventListener(name, onInput, { capture: true });
      }
      window.clearInterval(tick);
      // The timer stopped some other way: nothing left to ask about.
      close();
    };
    // `close`, `heartbeat` and `stop` are stable (`useFetcher`'s submit is
    // memoized per fetcher), so only the setting or the timer restarts this.
  }, [enabled, timeoutMinutes, close, heartbeat, stop]);

  return { askedAt, stillWorking, stop };
}
