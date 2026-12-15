// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useRouteData } from "@carbon/react";
import { useEffect, useRef } from "react";
import { useFetcher } from "react-router";
import { path } from "#/utils/path";

/**
 * Decided once per operation and operator (`key`), at its first render: a
 * block that clears later (maintenance ends, an earlier step finishes) must
 * not start a timer with nobody at the station. An operator who pins in over
 * the screen is a new decision.
 */
export function autoStartDecision(
  asked: string | null,
  key: string,
  untouched: boolean
): { asked: string; submit: boolean } {
  if (asked === key) return { asked, submit: false };
  return { asked: key, submit: untouched };
}

/**
 * Asks the server once per operation to start the timer of the operator
 * pinned in at a console terminal, on its first open, while the company has
 * it on. `untouched` and the shell's `autoStartOperationTimer` are only hints
 * (no time on the operation yet, nothing blocks a Start) that save a request;
 * the server decides.
 */
export function useAutoStartTimer(operationId: string, untouched: boolean) {
  const { submit } = useFetcher();
  const asked = useRef<string | null>(null);
  const shell = useRouteData<{
    autoStartOperationTimer?: boolean;
    pinnedInUser?: { userId: string } | null;
  }>(path.to.authenticatedRoot);
  const wanted = shell?.autoStartOperationTimer === true && untouched;
  const key = `${operationId}:${shell?.pinnedInUser?.userId ?? ""}`;
  useEffect(() => {
    const decision = autoStartDecision(asked.current, key, wanted);
    asked.current = decision.asked;
    if (!decision.submit) return;
    submit(
      {},
      { method: "post", action: path.to.autoStartOperation(operationId) }
    );
  }, [operationId, key, wanted, submit]);
}
