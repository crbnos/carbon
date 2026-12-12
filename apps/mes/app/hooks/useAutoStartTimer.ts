// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useEffect, useRef } from "react";
import { useFetcher } from "react-router";
import { path } from "#/utils/path";

/**
 * Decided once per operation, at its first render: a block that clears later
 * (maintenance ends, an earlier step finishes) must not start a timer with
 * nobody at the station.
 */
export function autoStartDecision(
  asked: string | null,
  operationId: string,
  untouched: boolean
): { asked: string; submit: boolean } {
  if (asked === operationId) return { asked, submit: false };
  return { asked: operationId, submit: untouched };
}

/**
 * Asks the server once per operation to start the operator's timer on its
 * first open. `untouched` is only a hint (no time on the operation yet, and
 * nothing blocks a Start) that saves a request; the server decides.
 */
export function useAutoStartTimer(operationId: string, untouched: boolean) {
  const { submit } = useFetcher();
  const asked = useRef<string | null>(null);
  useEffect(() => {
    const decision = autoStartDecision(asked.current, operationId, untouched);
    asked.current = decision.asked;
    if (!decision.submit) return;
    submit(
      {},
      { method: "post", action: path.to.autoStartOperation(operationId) }
    );
  }, [operationId, untouched, submit]);
}
