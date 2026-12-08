// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useEffect, useRef } from "react";
import { useFetcher } from "react-router";
import { path } from "#/utils/path";

/**
 * Asks the server once per operation to start the operator's timer on its
 * first open. `untouched` is only a hint (no time on the operation yet) that
 * saves a request; the server decides.
 */
export function useAutoStartTimer(operationId: string, untouched: boolean) {
  const { submit } = useFetcher();
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!untouched || asked.current === operationId) return;
    asked.current = operationId;
    submit(
      {},
      { method: "post", action: path.to.autoStartOperation(operationId) }
    );
  }, [operationId, untouched, submit]);
}
