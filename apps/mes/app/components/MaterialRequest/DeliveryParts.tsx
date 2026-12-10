// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ModalFooter
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { LuInfo } from "react-icons/lu";
import { path } from "#/utils/path";
import { ACTION_KEYS, type Result } from "./dialog";

// The parts a delivery shows whether it draws from a bin or takes scanned
// lots (`DeliverDialog`, `LotDelivery`).

/** Says that delivering adds the part to a job that does not list it. */
export function ExtraPartNotice({ job, what }: { job: string; what: string }) {
  return (
    <Alert>
      <LuInfo />
      <AlertTitle>
        <Trans>Extra part</Trans>
      </AlertTitle>
      <AlertDescription>
        <Trans>
          {job} does not list {what}. Delivering it adds it to the job as an
          unplanned material.
        </Trans>
      </AlertDescription>
    </Alert>
  );
}

/** Close without delivering, Cancel, and Deliver or Resolve. */
export function DeliveryFooter({
  formId,
  materialRequestId,
  draws,
  isPending,
  isReady,
  onClose
}: {
  formId: string;
  materialRequestId: string;
  draws: boolean;
  isPending: boolean;
  isReady: boolean;
  onClose: () => void;
}) {
  return (
    // Three actions do not fit one phone row: the sheet wraps, and closing
    // without delivering takes a row of its own above Cancel and Deliver.
    <ModalFooter className="max-md:flex-wrap">
      {draws && (
        <CloseWithoutDelivering
          materialRequestId={materialRequestId}
          isDisabled={isPending}
          onClosed={onClose}
        />
      )}
      <Button variant="secondary" size="lg" onClick={onClose}>
        <Trans>Cancel</Trans>
      </Button>
      <Button
        type="submit"
        form={formId}
        size="lg"
        isLoading={isPending}
        isDisabled={isPending || !isReady}
      >
        {draws ? <Trans>Deliver</Trans> : <Trans>Resolve</Trans>}
      </Button>
    </ModalFooter>
  );
}

/**
 * Closes the request and moves no stock: the part came from elsewhere, or is
 * no longer needed.
 */
export function CloseWithoutDelivering({
  materialRequestId,
  isDisabled,
  onClosed
}: {
  materialRequestId: string;
  isDisabled: boolean;
  onClosed: () => void;
}) {
  // The page toasts the answer (`useMaterialRequestToasts`).
  const fetcher = useAction<Result>({
    key: ACTION_KEYS.close,
    onSuccess: (data) => data.success && onClosed()
  });
  return (
    <Button
      variant="ghost"
      size="lg"
      className="mr-auto max-md:order-first max-md:min-w-full"
      isLoading={fetcher.isPending}
      isDisabled={isDisabled || fetcher.isPending}
      onClick={() =>
        fetcher.submit(null, {
          method: "post",
          action: path.to.lineFeedResolve(materialRequestId)
        })
      }
    >
      <Trans>Close without delivering</Trans>
    </Button>
  );
}
