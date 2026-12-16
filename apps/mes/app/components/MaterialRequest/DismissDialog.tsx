// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import {
  Button,
  ModalBody,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Textarea
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { path } from "#/utils/path";
import {
  ACTION_KEYS,
  type MaterialRequestTarget,
  type Result,
  useDialogRequest
} from "./dialog";
import { ClosedMeanwhile } from "./RequestOutcome";

export function DismissBody({
  target,
  onClose
}: {
  target: MaterialRequestTarget;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [reason, setReason] = useState("");
  const action = path.to.lineFeedDismiss(target.id);
  // The page toasts the answer (`useMaterialRequestToasts`).
  const fetcher = useAction<Result>({
    key: ACTION_KEYS.dismiss,
    onSuccess: (data) => data.success && onClose()
  });
  const { request, closedElsewhere } = useDialogRequest(
    target.id,
    fetcher.isPending && fetcher.formAction === action
  );
  const { what, station } = target;

  return (
    <fetcher.Form method="post" action={action}>
      <ModalHeader>
        <ModalTitle>{t`Dismiss the request for ${what}`}</ModalTitle>
        <ModalDescription>
          {station ? (
            <Trans>
              {station} asked for it. Nothing is delivered, and the request
              leaves the board.
            </Trans>
          ) : (
            <Trans>
              Nothing is delivered, and the request leaves the board.
            </Trans>
          )}
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        {closedElsewhere && request ? (
          <ClosedMeanwhile request={request} />
        ) : (
          <Textarea
            name="reason"
            aria-label={t`Reason`}
            value={reason}
            placeholder={t`Why isn't this needed? Not needed any more, a duplicate…`}
            onChange={(event) => setReason(event.target.value)}
          />
        )}
      </ModalBody>
      <ModalFooter>
        {closedElsewhere ? (
          <Button size="lg" onClick={onClose}>
            <Trans>Close</Trans>
          </Button>
        ) : (
          <>
            <Button variant="secondary" size="lg" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              type="submit"
              variant="destructive"
              size="lg"
              isLoading={fetcher.isPending}
              isDisabled={fetcher.isPending || reason.trim() === ""}
            >
              <Trans>Dismiss</Trans>
            </Button>
          </>
        )}
      </ModalFooter>
    </fetcher.Form>
  );
}
