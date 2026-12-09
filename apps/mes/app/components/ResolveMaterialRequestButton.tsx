// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Combobox,
  Hidden,
  Number,
  NumberControlled,
  ValidatedForm
} from "@carbon/form";
import { actionOutcome, useAction, useLoaderQuery } from "@carbon/query";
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
  Textarea,
  toast,
  useKeyboardWedge,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  LuCheck,
  LuPackageCheck,
  LuPlus,
  LuScanLine,
  LuX
} from "react-icons/lu";
import { useFetcher } from "react-router";
import type { loader as deliveryLoader } from "#/routes/api+/material-request.$materialRequestId.delivery";
import type { loader as shelvesLoader } from "#/routes/api+/material-request.$materialRequestId.shelves";
import { inventoryAdjustmentValidator } from "#/services/inventory.service";
import { materialRequestDeliveryValidator } from "#/services/models";
import {
  deliveryDefaults,
  matchScannedBin
} from "#/utils/materialRequestDelivery";
import { path } from "#/utils/path";

type Result = { success: boolean; message?: string };

/**
 * The fetchers a request's actions submit through. A request that closes
 * leaves the board and unmounts its card, dialog and all, before its answer
 * arrives, so the page reads the answer by key (`useMaterialRequestToasts`).
 */
const ACTION_KEYS = {
  deliver: "material-request-deliver",
  close: "material-request-close",
  dismiss: "material-request-dismiss"
} as const;

/**
 * Toasts the answers to a page's material request actions. Call it once in
 * each page that shows `ResolveMaterialRequestButton`: the page outlives the
 * cards whose requests close.
 */
export function useMaterialRequestToasts() {
  const { t } = useLingui();
  useAnswers(ACTION_KEYS.deliver, (data, ok) =>
    ok
      ? toast.success(data.message ?? t`Delivered`)
      : toast.error(data.message ?? t`Failed to deliver`)
  );
  useAnswers(ACTION_KEYS.close, (data, ok) =>
    ok
      ? toast.success(data.message ?? t`Request closed`)
      : toast.error(data.message ?? t`Failed to close the request`)
  );
  useAnswers(ACTION_KEYS.dismiss, (data, ok) =>
    ok
      ? toast.success(data.message ?? t`Request dismissed`)
      : toast.error(data.message ?? t`Failed to dismiss the request`)
  );
}

/**
 * Calls `onAnswer` once for each answer the keyed fetcher gets, wherever it
 * was submitted, as `useAction` judges it; field errors are the form's to
 * show. Each answer is a new object, so a new identity is a new answer; the
 * one already there when the page mounts is not.
 */
function useAnswers(
  key: string,
  onAnswer: (data: Result, ok: boolean) => void
) {
  const { data } = useFetcher<Result>({ key });
  const shown = useRef(data);
  const latest = useRef(onAnswer);
  latest.current = onAnswer;
  useEffect(() => {
    if (data === shown.current) return;
    shown.current = data;
    const outcome = actionOutcome(data);
    if (outcome) latest.current(data as Result, outcome === "success");
  }, [data]);
}

/**
 * A request's actions on the boards. A request for a part opens the delivery:
 * pick or scan the bin, confirm how many, deliver. A note-only request only
 * closes. Either can be dismissed with a reason.
 */
export function ResolveMaterialRequestButton({
  materialRequestId,
  hasItem
}: {
  materialRequestId: string;
  hasItem: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div className="flex w-full gap-2">
      {hasItem ? (
        <>
          <Button
            variant="primary"
            size="lg"
            leftIcon={<LuPackageCheck />}
            className="flex-1"
            onClick={() => setIsOpen(true)}
          >
            <Trans>Deliver</Trans>
          </Button>
          <Modal
            open={isOpen}
            onOpenChange={(open) => !open && setIsOpen(false)}
          >
            <ModalContent>
              <DeliverBody
                materialRequestId={materialRequestId}
                isOpen={isOpen}
                onClose={() => setIsOpen(false)}
              />
            </ModalContent>
          </Modal>
        </>
      ) : (
        <CloseRequestButton materialRequestId={materialRequestId} />
      )}
      <DismissRequestButton materialRequestId={materialRequestId} />
    </div>
  );
}

/**
 * Takes a request off the board without delivering anything, with the reason
 * why, as a buyer dismisses a purchase requisition.
 */
function DismissRequestButton({
  materialRequestId
}: {
  materialRequestId: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <Button
        variant="secondary"
        size="lg"
        leftIcon={<LuX />}
        onClick={() => setIsOpen(true)}
      >
        <Trans>Dismiss</Trans>
      </Button>
      <Modal open={isOpen} onOpenChange={(open) => !open && setIsOpen(false)}>
        <ModalContent>
          <DismissBody
            materialRequestId={materialRequestId}
            onClose={() => setIsOpen(false)}
          />
        </ModalContent>
      </Modal>
    </>
  );
}

function DismissBody({
  materialRequestId,
  onClose
}: {
  materialRequestId: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [reason, setReason] = useState("");
  // The page toasts the answer (`useMaterialRequestToasts`).
  const fetcher = useAction<Result>({
    key: ACTION_KEYS.dismiss,
    onSuccess: (data) => data.success && onClose()
  });
  return (
    <fetcher.Form
      method="post"
      action={path.to.lineFeedDismiss(materialRequestId)}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Dismiss request</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>Nothing is delivered. The request leaves the board.</Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <Textarea
          name="reason"
          aria-label={t`Reason`}
          value={reason}
          placeholder={t`Why isn't this needed? Not needed any more, a duplicate…`}
          onChange={(event) => setReason(event.target.value)}
        />
      </ModalBody>
      <ModalFooter>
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
      </ModalFooter>
    </fetcher.Form>
  );
}

function CloseRequestButton({
  materialRequestId
}: {
  materialRequestId: string;
}) {
  const action = path.to.lineFeedResolve(materialRequestId);
  // Shared by every card, so it is busy only for its own request. The page
  // toasts the answer (`useMaterialRequestToasts`).
  const fetcher = useAction<Result>({
    key: ACTION_KEYS.close
  });
  const isPending = fetcher.isPending && fetcher.formAction === action;
  return (
    <fetcher.Form method="post" action={action} className="flex-1">
      <Button
        type="submit"
        variant="secondary"
        size="lg"
        leftIcon={<LuCheck />}
        isLoading={isPending}
        isDisabled={isPending}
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
  const [isAddingStock, setIsAddingStock] = useState(false);
  const { bin, quantity: suggested } = deliveryDefaults({
    bins,
    chosenBinId,
    requested: request?.quantity ?? null
  });
  const quantity = typedQuantity ?? suggested;
  // A quantity typed for one bin may be more than the next one holds.
  const chooseBin = (storageUnitId: string) => {
    setChosenBinId(storageUnitId);
    setTypedQuantity(null);
  };

  useKeyboardWedge({
    active: isOpen && !isTracked && !isAddingStock && bins.length > 0,
    inTextFields: true,
    test: (input) => matchScannedBin(bins, input) !== null,
    callback: (input) => {
      const scanned = matchScannedBin(bins, input);
      if (scanned) chooseBin(scanned.storageUnitId);
    },
    onUnrecognized: () => toast.error(t`That bin does not hold this part`)
  });

  // The page toasts the answer (`useMaterialRequestToasts`).
  const fetcher = useAction<Result>({
    key: ACTION_KEYS.deliver,
    onSuccess: (data) => data.success && onClose()
  });

  const item = request?.item;
  const unit = item?.unitOfMeasureCode;
  const formId = `deliver-${materialRequestId}`;
  const canStock = !!request && !!item && !isTracked;

  return (
    <>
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
          ) : request && bins.length === 0 ? (
            <Trans>
              Add the stock you have to a bin, then deliver it from there. It is
              issued to the operation that asked for it.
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
              <Trans>This request is no longer open.</Trans>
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
                    onClick={() => chooseBin(option.storageUnitId)}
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
          <ValidatedForm
            id={formId}
            method="post"
            action={path.to.lineFeedResolve(materialRequestId)}
            validator={materialRequestDeliveryValidator}
            fetcher={fetcher}
            className="w-full"
          >
            {!isTracked && (
              <Hidden name="storageUnitId" value={bin?.storageUnitId ?? ""} />
            )}
            {!isTracked && bin && (
              <NumberControlled
                name="quantity"
                label={unit ? `${t`Quantity`} (${unit})` : t`Quantity`}
                value={quantity}
                onChange={setTypedQuantity}
                minValue={0}
                maxValue={bin.quantity}
                // Optional in the validator only because closing without a
                // bin sends none; a delivery needs it.
                isOptional={false}
                size="lg"
              />
            )}
          </ValidatedForm>
          {canStock &&
            (isAddingStock ? (
              <AddStock
                materialRequestId={materialRequestId}
                itemId={item.id}
                locationId={request.locationId}
                unit={unit ?? null}
                requested={request.quantity ?? null}
                onAdded={(storageUnitId) => {
                  setIsAddingStock(false);
                  chooseBin(storageUnitId);
                }}
                onCancel={() => setIsAddingStock(false)}
              />
            ) : (
              <Button
                variant="ghost"
                leftIcon={<LuPlus />}
                onClick={() => setIsAddingStock(true)}
              >
                <Trans>Add stock to a bin</Trans>
              </Button>
            ))}
        </VStack>
      </ModalBody>
      {/* Three actions do not fit one phone row: the sheet wraps, and closing
          without delivering takes a row of its own above Cancel and Deliver. */}
      <ModalFooter className="max-md:flex-wrap">
        {canStock && (
          <CloseWithoutDelivering
            materialRequestId={materialRequestId}
            isDisabled={fetcher.isPending}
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
          isLoading={fetcher.isPending}
          isDisabled={
            fetcher.isPending ||
            isAddingStock ||
            !request ||
            (!isTracked && (!bin || !(quantity > 0)))
          }
        >
          {isTracked ? <Trans>Resolve</Trans> : <Trans>Deliver</Trans>}
        </Button>
      </ModalFooter>
    </>
  );
}

/**
 * Closes the request and moves no stock: the part came from elsewhere, or is
 * no longer needed.
 */
function CloseWithoutDelivering({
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

/**
 * Books stock of the request's part into a bin at its location (a transfer
 * that arrived, a count that was wrong), so it can be delivered from there.
 * Posts the MES inventory adjustment; the delivery's bins read again after it.
 */
function AddStock({
  materialRequestId,
  itemId,
  locationId,
  unit,
  requested,
  onAdded,
  onCancel
}: {
  materialRequestId: string;
  itemId: string;
  locationId: string;
  unit: string | null;
  requested: number | null;
  onAdded: (storageUnitId: string) => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const query = useLoaderQuery<typeof shelvesLoader>(
    path.to.api.materialRequestShelves(materialRequestId)
  );
  const options = useMemo(
    () =>
      (query.data?.shelves ?? []).map((shelf) => ({
        value: shelf.id,
        label: shelf.name
      })),
    [query.data?.shelves]
  );
  const [chosenShelfId, setChosenShelfId] = useState<string | null>(null);
  const shelfId = chosenShelfId ?? query.data?.defaultStorageUnitId ?? null;

  const fetcher = useAction<Result>({
    onSuccess: (data) => {
      if (data.success === false) {
        toast.error(data.message ?? t`Failed to add the stock`);
      } else if (shelfId) {
        toast.success(t`Stock added`);
        onAdded(shelfId);
      }
    },
    onError: (data) => toast.error(data.message ?? t`Failed to add the stock`)
  });

  return (
    <ValidatedForm
      method="post"
      action={path.to.inventoryAdjustment}
      validator={inventoryAdjustmentValidator}
      defaultValues={{
        itemId,
        locationId,
        entryType: "Positive Adjmt.",
        quantity: requested ?? 1
      }}
      fetcher={fetcher}
      className="w-full rounded-lg border border-border p-3"
    >
      <Hidden name="itemId" value={itemId} />
      <Hidden name="locationId" value={locationId} />
      <Hidden name="entryType" value="Positive Adjmt." />
      <VStack spacing={3}>
        <p className="text-sm text-muted-foreground">
          <Trans>
            Stock that came by transfer, or was missing from the count. It is
            added to the bin, then delivered from there.
          </Trans>
        </p>
        {query.isError ? (
          <p className="text-sm text-destructive">
            <Trans>Failed to load the bins. Close this and try again.</Trans>
          </p>
        ) : (
          <Combobox
            name="storageUnitId"
            label={t`Bin`}
            options={options}
            value={shelfId ?? ""}
            onChange={(value) => setChosenShelfId(value?.value ?? null)}
            isLoading={query.isLoading}
            // The adjustment takes no bin elsewhere; stock to deliver needs one.
            isOptional={false}
          />
        )}
        <Number
          name="quantity"
          label={unit ? `${t`Quantity`} (${unit})` : t`Quantity`}
          minValue={1}
        />
        <div className="flex w-full justify-end gap-2">
          {/* The dialog's own Cancel sits just below; this one only folds the form. */}
          <Button variant="secondary" onClick={onCancel}>
            <Trans>Don't add</Trans>
          </Button>
          <Button
            type="submit"
            isLoading={fetcher.isPending}
            isDisabled={fetcher.isPending || !shelfId}
          >
            <Trans>Add to bin</Trans>
          </Button>
        </div>
      </VStack>
    </ValidatedForm>
  );
}
