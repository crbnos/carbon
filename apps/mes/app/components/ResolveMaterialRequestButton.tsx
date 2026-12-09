// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Hidden, NumberControlled, ValidatedForm } from "@carbon/form";
import { useAction, useLoaderQuery } from "@carbon/query";
import {
  Button,
  cn,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  toast,
  useKeyboardWedge,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuCheck, LuPackageCheck, LuScanLine } from "react-icons/lu";
import type { loader as deliveryLoader } from "#/routes/api+/material-request.$materialRequestId.delivery";
import { materialRequestDeliveryValidator } from "#/services/models";
import {
  deliveryDefaults,
  matchScannedBin
} from "#/utils/materialRequestDelivery";
import { path } from "#/utils/path";

type Result = { success: boolean; message?: string };

/**
 * A request's action on the boards. A request for a part opens the delivery:
 * pick or scan the bin, confirm how many, deliver. A note-only request only
 * closes.
 */
export function ResolveMaterialRequestButton({
  materialRequestId,
  hasItem
}: {
  materialRequestId: string;
  hasItem: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  if (!hasItem) {
    return <CloseRequestButton materialRequestId={materialRequestId} />;
  }
  return (
    <>
      <Button
        variant="primary"
        size="lg"
        leftIcon={<LuPackageCheck />}
        className="w-full"
        onClick={() => setIsOpen(true)}
      >
        <Trans>Deliver</Trans>
      </Button>
      <Modal open={isOpen} onOpenChange={(open) => !open && setIsOpen(false)}>
        <ModalContent>
          <DeliverBody
            materialRequestId={materialRequestId}
            isOpen={isOpen}
            onClose={() => setIsOpen(false)}
          />
        </ModalContent>
      </Modal>
    </>
  );
}

function CloseRequestButton({
  materialRequestId
}: {
  materialRequestId: string;
}) {
  const { t } = useLingui();
  const fetcher = useAction<Result>({
    onSuccess: (data) => {
      if (!data.success) {
        toast.error(data.message ?? t`Failed to resolve request`);
      }
    },
    onError: (data) => toast.error(data.message ?? t`Failed to resolve request`)
  });
  return (
    <fetcher.Form
      method="post"
      action={path.to.lineFeedResolve(materialRequestId)}
      className="w-full"
    >
      <Button
        type="submit"
        variant="secondary"
        size="lg"
        leftIcon={<LuCheck />}
        isLoading={fetcher.isPending}
        isDisabled={fetcher.isPending}
        className="w-full"
      >
        <Trans>Resolve</Trans>
      </Button>
    </fetcher.Form>
  );
}

function DeliverBody({
  materialRequestId,
  isOpen,
  onClose
}: {
  materialRequestId: string;
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  // Read when the delivery opens, so the bins show their stock now.
  const query = useLoaderQuery<typeof deliveryLoader>(
    isOpen ? path.to.api.materialRequestDelivery(materialRequestId) : null
  );
  const request = query.data?.request ?? null;
  const bins = query.data?.bins ?? [];
  const isTracked =
    !!request?.item && request.item.itemTrackingType !== "Inventory";

  // Only what the feeder did is state; the rest is derived from the read.
  const [chosenBinId, setChosenBinId] = useState<string | null>(null);
  const [typedQuantity, setTypedQuantity] = useState<number | null>(null);
  const { bin, quantity: suggested } = deliveryDefaults({
    bins,
    chosenBinId,
    requested: request?.quantity ?? null
  });
  const quantity = typedQuantity ?? suggested;

  useKeyboardWedge({
    active: isOpen && !isTracked && bins.length > 0,
    inTextFields: true,
    test: (input) => matchScannedBin(bins, input) !== null,
    callback: (input) => {
      const scanned = matchScannedBin(bins, input);
      if (scanned) setChosenBinId(scanned.storageUnitId);
    },
    onUnrecognized: () => toast.error(t`That bin does not hold this part`)
  });

  const fetcher = useAction<Result>({
    onSuccess: (data) => {
      if (data.success) {
        toast.success(data.message ?? t`Delivered`);
        onClose();
      } else {
        toast.error(data.message ?? t`Failed to deliver`);
      }
    },
    onError: (data) => toast.error(data.message ?? t`Failed to deliver`)
  });

  const item = request?.item;
  const unit = item?.unitOfMeasureCode;

  return (
    <ValidatedForm
      method="post"
      action={path.to.lineFeedResolve(materialRequestId)}
      validator={materialRequestDeliveryValidator}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>
          {item
            ? t`Deliver ${item.readableIdWithRevision ?? item.name}`
            : t`Deliver`}
        </ModalTitle>
        <ModalDescription>
          {isTracked ? (
            <Trans>
              Serial and batch parts are scanned in at the station. Bring it
              from one of these bins, then resolve the request.
            </Trans>
          ) : (
            <Trans>
              Scan the bin you take it from, or choose it below. It is issued to
              the operation that asked for it.
            </Trans>
          )}
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        {!isTracked && (
          <Hidden name="storageUnitId" value={bin?.storageUnitId ?? ""} />
        )}
        <VStack spacing={4}>
          {query.isLoading ? (
            <div className="flex w-full justify-center py-6">
              <Spinner className="size-6" />
            </div>
          ) : query.isError ? (
            <p className="text-sm text-destructive">
              <Trans>Failed to load the bins. Close this and try again.</Trans>
            </p>
          ) : !request ? (
            <p className="text-sm text-muted-foreground">
              <Trans>This request is already resolved.</Trans>
            </p>
          ) : bins.length === 0 ? (
            <p className="text-sm text-destructive">
              <Trans>No bin at this location holds this part.</Trans>
            </p>
          ) : (
            <div
              role="radiogroup"
              aria-label={t`Bin to deliver from`}
              className="flex w-full flex-col gap-2"
            >
              {bins.map((option) => {
                const isSelected =
                  !isTracked && bin?.storageUnitId === option.storageUnitId;
                return (
                  <button
                    key={option.storageUnitId}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    disabled={isTracked}
                    onClick={() => setChosenBinId(option.storageUnitId)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-lg border p-3 text-left",
                      isSelected ? "border-primary bg-accent" : "border-border"
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate text-base/6 font-medium">
                      {option.storageUnitName}
                    </span>
                    <span className="shrink-0 tabular-nums text-sm text-muted-foreground">
                      {option.quantity} {unit}
                    </span>
                    <LuCheck
                      aria-hidden
                      className={cn(
                        "size-5 shrink-0",
                        !isSelected && "invisible"
                      )}
                    />
                  </button>
                );
              })}
            </div>
          )}
          {!isTracked && bins.length > 1 && !bin && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <LuScanLine aria-hidden className="size-4" />
              <Trans>Scan a bin label to choose it</Trans>
            </p>
          )}
          {!isTracked && bin && (
            <NumberControlled
              name="quantity"
              label={unit ? `${t`Quantity`} (${unit})` : t`Quantity`}
              value={quantity}
              onChange={setTypedQuantity}
              minValue={0}
              maxValue={bin.quantity}
              size="lg"
            />
          )}
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" size="lg" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          type="submit"
          size="lg"
          isLoading={fetcher.isPending}
          isDisabled={
            fetcher.isPending ||
            !request ||
            (!isTracked && (!bin || !(quantity > 0)))
          }
        >
          {isTracked ? <Trans>Resolve</Trans> : <Trans>Deliver</Trans>}
        </Button>
      </ModalFooter>
    </ValidatedForm>
  );
}
