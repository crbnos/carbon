// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ModalFooter,
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuCheck, LuInfo, LuShoppingCart } from "react-icons/lu";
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

/**
 * Nothing in stock to deliver: asks purchasing for what the request asked
 * for, or says that purchasing already has it. The request stays open until
 * the part arrives.
 */
export function RequestPurchase({
  materialRequestId,
  isRequested
}: {
  materialRequestId: string;
  isRequested: boolean;
}) {
  const { t } = useLingui();
  const fetcher = useAction<Result>({
    onSuccess: (data) =>
      data.success
        ? toast.success(data.message ?? t`Sent to purchasing`)
        : toast.error(data.message ?? t`Failed to send to purchasing`),
    onError: (data) =>
      toast.error(data.message ?? t`Failed to send to purchasing`)
  });
  if (isRequested) {
    return (
      // Beside "Add stock to a bin": centred on the button, not on its foot.
      <p className="flex items-center gap-2 text-sm text-muted-foreground md:self-center">
        <LuCheck aria-hidden className="size-4" />
        <Trans>Purchasing has been asked for this part.</Trans>
      </p>
    );
  }
  return (
    <Button
      variant="secondary"
      size="lg"
      leftIcon={<LuShoppingCart />}
      className="md:shrink-0"
      isLoading={fetcher.isPending}
      isDisabled={fetcher.isPending}
      onClick={() =>
        fetcher.submit(null, {
          method: "post",
          action: path.to.lineFeedPurchase(materialRequestId)
        })
      }
    >
      <Trans>Request purchase</Trans>
    </Button>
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
