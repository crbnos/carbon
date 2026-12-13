// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useState } from "react";
import type { FetcherWithComponents } from "react-router";
import { PauseReasonModal } from "#/components/JobOperation/components/PauseReasonModal";
import {
  outOfOrderRefusal,
  StepOrderConfirm
} from "#/components/StepOrderConfirm";
import { path } from "#/utils/path";
import { presentFields, type TimerFields } from "#/utils/startGates";

/**
 * The Start/Pause button's gate: a step order Warn refusal asks before
 * resubmitting the Start, and a required pause reason opens its dialog instead
 * of submitting. Render `dialogs` beside the form.
 */
export function useTimerGate({
  fetcher,
  fields,
  openEventId,
  requirePauseReason
}: {
  fetcher: FetcherWithComponents<unknown>;
  fields: TimerFields;
  openEventId: string | undefined;
  requirePauseReason: boolean;
}) {
  // Dismissal is keyed to the response, so the next refusal asks again.
  const refusal = outOfOrderRefusal(fetcher.data);
  const [dismissed, setDismissed] = useState<unknown>(null);
  // The open event the pause dialog is for: it closes if that event ends elsewhere.
  const [pausingId, setPausingId] = useState<string | null>(null);
  const asksPauseReason = requirePauseReason && !!openEventId;

  const confirmStart = () => {
    setDismissed(fetcher.data);
    fetcher.submit(
      Object.fromEntries(
        // A Start names no event.
        presentFields({
          ...fields,
          id: undefined,
          action: "Start",
          allowOutOfOrder: "true"
        })
      ),
      { method: "post", action: path.to.productionEvent }
    );
  };

  return {
    /** Pause opens the reason dialog, so the button must not submit. */
    asksPauseReason,
    onPress: () => {
      if (asksPauseReason && openEventId) setPausingId(openEventId);
    },
    dialogs: (
      <>
        <StepOrderConfirm
          open={!!refusal && dismissed !== fetcher.data}
          steps={refusal?.outOfOrder ?? []}
          onCancel={() => setDismissed(fetcher.data)}
          onConfirm={confirmStart}
        />
        <PauseReasonModal
          open={!!openEventId && pausingId === openEventId}
          fetcher={fetcher}
          fields={fields}
          onClose={() => setPausingId(null)}
        />
      </>
    )
  };
}
