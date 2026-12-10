// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { RoundingMode, round } from "@carbon/database/precision";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  useInterval
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { IDLE_ANSWER_MS, useIdleTimerCheck } from "#/hooks/useIdleTimerCheck";

/**
 * "Are you still working?", mounted once in the MES shell so it asks on every
 * page, when the company turns the idle check on (Settings → Production).
 * Watches only the operator's own Setup and Labor time: Machine time is the
 * machine's.
 */
export function IdleTimerCheck({
  timeoutMinutes,
  running
}: {
  timeoutMinutes: number | null;
  running: boolean;
}) {
  const { askedAt, stillWorking, stop } = useIdleTimerCheck({
    timeoutMinutes,
    running
  });

  return (
    <Modal
      open={askedAt !== null}
      onOpenChange={(open) => {
        // Closing the question is an answer from someone at the screen.
        if (!open) stillWorking();
      }}
    >
      {askedAt !== null && (
        <ModalContent withCloseButton={false}>
          <ModalHeader>
            <ModalTitle>
              <Trans>Are you still working?</Trans>
            </ModalTitle>
            <ModalDescription>
              <Trans>
                Your timer is running, but this screen has not been used for{" "}
                {timeoutMinutes} minutes.
              </Trans>
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            <Countdown deadline={askedAt + IDLE_ANSWER_MS} />
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" size="lg" onClick={stop}>
              <Trans>No, stop my timer</Trans>
            </Button>
            <Button size="lg" onClick={stillWorking}>
              <Trans>Yes, I'm still working</Trans>
            </Button>
          </ModalFooter>
        </ModalContent>
      )}
    </Modal>
  );
}

/**
 * Seconds until the question closes and the timer stops, read from the
 * deadline each tick so it never drifts from it. Ticks on its own, so only it
 * re-renders each second.
 */
function Countdown({ deadline }: { deadline: number }) {
  const remaining = () => Math.max(0, deadline - Date.now());
  const [left, setLeft] = useState(remaining);
  useInterval(() => setLeft(remaining()), left > 0 ? 250 : null);
  const seconds = round(left / 1000, 0, RoundingMode.Up);
  return (
    <div className="flex flex-col items-center gap-3 py-2" role="timer">
      <span
        className="text-5xl font-semibold tabular-nums text-foreground"
        aria-hidden
      >
        {seconds}
      </span>
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-destructive transition-[width] duration-300 ease-linear"
          style={{ width: `${(left / IDLE_ANSWER_MS) * 100}%` }}
        />
      </div>
      <p className="text-sm text-muted-foreground">
        <Trans>
          This closes and your timer stops in {seconds} seconds unless you
          answer.
        </Trans>
      </p>
    </div>
  );
}
