// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MaterialRequestDelivery } from "@carbon/database/material-request";
import { Hidden, NumberControlled, ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ChoiceCardGroup,
  cn,
  ModalBody,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  toast,
  useKeyboardWedge,
  VStack
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuInfo, LuPlus, LuScanLine } from "react-icons/lu";
import type {
  MaterialRequestBin,
  MaterialRequestForDelivery
} from "#/services/material-request.service";
import { materialRequestDeliveryValidator } from "#/services/models";
import {
  deliveryDefaults,
  listedBins,
  matchScannedBin
} from "#/utils/materialRequestDelivery";
import { path } from "#/utils/path";
import { AddStock } from "./AddStock";
import {
  ACTION_KEYS,
  type MaterialRequestTarget,
  type Result,
  useDialogRequest,
  useSubmittingTo
} from "./dialog";
import { ClosedMeanwhile } from "./RequestOutcome";

/** The bins a delivery lists before it offers the rest: two rows of the grid. */
const BINS_LISTED = 6;

export function DeliverBody({
  target,
  onClose
}: {
  target: MaterialRequestTarget;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const resolveAction = path.to.lineFeedResolve(target.id);
  // The page toasts the answer (`useMaterialRequestToasts`).
  const fetcher = useAction<Result>({
    key: ACTION_KEYS.deliver,
    onSuccess: (data) => data.success && onClose()
  });
  const isClosingHere = useSubmittingTo(ACTION_KEYS.close, resolveAction);
  const { query, request, delivery, bins, closedElsewhere } = useDialogRequest(
    target.id,
    (fetcher.isPending && fetcher.formAction === resolveAction) || isClosingHere
  );
  const job = request?.jobOperation?.job?.jobId ?? t`the job`;
  const what = request?.item?.readableIdWithRevision ?? target.what;
  const isOpen = !!request && !!delivery && !closedElsewhere;

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          {delivery === "bring" ? t`Bring ${what}` : t`Deliver ${what}`}
        </ModalTitle>
        {isOpen && (
          <ModalDescription>
            <DeliveryInstructions
              delivery={delivery}
              request={request}
              hasBins={bins.length > 0}
              job={job}
            />
          </ModalDescription>
        )}
      </ModalHeader>
      {isOpen ? (
        <OpenDelivery
          target={target}
          request={request}
          bins={bins}
          delivery={delivery}
          job={job}
          what={what}
          fetcher={fetcher}
          onClose={onClose}
        />
      ) : (
        <>
          <ModalBody>
            <DeliveryUnavailable
              isLoading={query.isLoading}
              isError={query.isError}
              request={request}
            />
          </ModalBody>
          <ModalFooter>
            <Button size="lg" onClick={onClose}>
              <Trans>Close</Trans>
            </Button>
          </ModalFooter>
        </>
      )}
    </>
  );
}

/** Why there is nothing to deliver: still reading, failed, gone or closed. */
function DeliveryUnavailable({
  isLoading,
  isError,
  request
}: {
  isLoading: boolean;
  isError: boolean;
  request: MaterialRequestForDelivery | null;
}) {
  if (isLoading) {
    return (
      <div className="flex w-full justify-center py-6">
        <Spinner className="size-6" />
      </div>
    );
  }
  if (isError) {
    return (
      <p className="text-sm text-destructive">
        <Trans>Failed to load the bins. Close this and try again.</Trans>
      </p>
    );
  }
  if (!request) {
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>This request is no longer on the board.</Trans>
      </p>
    );
  }
  return <ClosedMeanwhile request={request} />;
}

/**
 * An open request's delivery: the bin, how many, and stock added on the
 * spot. Only what the feeder did is state; the rest is derived from the read.
 */
function OpenDelivery({
  target,
  request,
  bins,
  delivery,
  job,
  what,
  fetcher,
  onClose
}: {
  target: MaterialRequestTarget;
  request: MaterialRequestForDelivery;
  bins: MaterialRequestBin[];
  delivery: MaterialRequestDelivery;
  job: string;
  what: string;
  fetcher: ReturnType<typeof useAction<Result>>;
  onClose: () => void;
}) {
  const { draws, requested, unit, stockItem } = deliveryFacts(
    request,
    delivery
  );
  const [isAddingStock, setIsAddingStock] = useState(false);
  const choice = useBinChoice({
    bins,
    requested,
    isScanning: draws && !isAddingStock
  });
  const formId = `deliver-${target.id}`;
  const showsAddStock = stockItem !== null && !isAddingStock;

  return (
    <>
      <ModalBody>
        <VStack spacing={4}>
          {delivery === "extra" && <ExtraPartNotice job={job} what={what} />}
          <BinChoice
            draws={draws}
            bins={bins}
            listed={choice.listed}
            chosenBinId={choice.chosenBinId}
            unit={unit}
            onChoose={choice.chooseBin}
            onShowAll={choice.showAll}
          />
          <DeliveryQuantity
            formId={formId}
            materialRequestId={target.id}
            fetcher={fetcher}
            bin={draws ? choice.bin : null}
            quantity={choice.quantity}
            unit={unit}
            onQuantity={choice.setTypedQuantity}
            onAddStock={showsAddStock ? () => setIsAddingStock(true) : null}
          />
          {stockItem && isAddingStock && (
            <AddStock
              materialRequestId={target.id}
              itemId={stockItem.id}
              locationId={request.locationId}
              unit={unit || null}
              requested={requested}
              onAdded={(storageUnitId) => {
                setIsAddingStock(false);
                choice.chooseBin(storageUnitId);
              }}
              onCancel={() => setIsAddingStock(false)}
            />
          )}
        </VStack>
      </ModalBody>
      <DeliveryFooter
        formId={formId}
        materialRequestId={target.id}
        draws={draws}
        isPending={fetcher.isPending}
        isReady={canDeliver({ draws, isAddingStock, ...choice })}
        onClose={onClose}
      />
    </>
  );
}

/** What an open request's delivery takes from the read, before any choice. */
function deliveryFacts(
  request: MaterialRequestForDelivery,
  delivery: MaterialRequestDelivery
) {
  // Issued or added as an extra, the part is drawn from a bin.
  const draws = delivery === "issue" || delivery === "extra";
  const item = request.item ?? null;
  return {
    draws,
    requested: request.quantity ?? null,
    unit: item?.unitOfMeasureCode ?? "",
    /** The item stock can be added for on the spot; only a draw takes stock. */
    stockItem: draws ? item : null
  };
}

/** A draw needs a bin and a quantity; a request only brought needs neither. */
function canDeliver({
  draws,
  isAddingStock,
  bin,
  quantity
}: {
  draws: boolean;
  isAddingStock: boolean;
  bin: MaterialRequestBin | null;
  quantity: number;
}) {
  if (isAddingStock) return false;
  return !draws || (bin !== null && quantity > 0);
}

/**
 * The bin a delivery draws from and how many: the fullest bin and the asked
 * quantity until the feeder picks, types or scans otherwise.
 */
function useBinChoice({
  bins,
  requested,
  isScanning
}: {
  bins: MaterialRequestBin[];
  requested: number | null;
  isScanning: boolean;
}) {
  const { t } = useLingui();
  const [chosenBinId, setChosenBinId] = useState<string | null>(null);
  const [typedQuantity, setTypedQuantity] = useState<number | null>(null);
  const [isShowingAll, setIsShowingAll] = useState(false);
  const { bin, quantity: suggested } = deliveryDefaults({
    bins,
    chosenBinId,
    requested
  });
  // A quantity typed for one bin may be more than the next one holds.
  const chooseBin = (storageUnitId: string) => {
    setChosenBinId(storageUnitId);
    setTypedQuantity(null);
  };

  useKeyboardWedge({
    active: isScanning && bins.length > 0,
    inTextFields: true,
    test: (input) => matchScannedBin(bins, input) !== null,
    callback: (input) => {
      const scanned = matchScannedBin(bins, input);
      if (scanned) chooseBin(scanned.storageUnitId);
    },
    onUnrecognized: () => toast.error(t`That bin does not hold this part`)
  });

  return {
    bin,
    chosenBinId: bin?.storageUnitId ?? null,
    quantity: typedQuantity ?? suggested,
    listed: listedBins({
      bins,
      chosenBinId: bin?.storageUnitId ?? null,
      limit: isShowingAll ? null : BINS_LISTED
    }),
    chooseBin,
    setTypedQuantity,
    showAll: () => setIsShowingAll(true)
  };
}

/** Says that delivering adds the part to a job that does not list it. */
function ExtraPartNotice({ job, what }: { job: string; what: string }) {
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
 * The delivery's form: the chosen bin and how many, beside the way to add
 * stock. A request only brought sends neither, so its form stays hidden.
 */
function DeliveryQuantity({
  formId,
  materialRequestId,
  fetcher,
  bin,
  quantity,
  unit,
  onQuantity,
  onAddStock
}: {
  formId: string;
  materialRequestId: string;
  fetcher: ReturnType<typeof useAction<Result>>;
  /** The bin drawn from; null when nothing is drawn or none is chosen. */
  bin: MaterialRequestBin | null;
  quantity: number;
  unit: string;
  onQuantity: (quantity: number | null) => void;
  onAddStock: (() => void) | null;
}) {
  const { t } = useLingui();
  return (
    <div className="flex w-full flex-col gap-4 md:flex-row md:items-end">
      <ValidatedForm
        id={formId}
        method="post"
        action={path.to.lineFeedResolve(materialRequestId)}
        validator={materialRequestDeliveryValidator}
        fetcher={fetcher}
        // Hidden, it still submits through the footer's button; it shows once
        // there is a quantity to confirm.
        className={cn("w-full md:flex-1", !bin && "hidden")}
      >
        {bin && (
          <>
            <Hidden name="storageUnitId" value={bin.storageUnitId} />
            <NumberControlled
              name="quantity"
              label={unit ? `${t`Quantity`} (${unit})` : t`Quantity`}
              value={quantity}
              onChange={onQuantity}
              minValue={0}
              maxValue={bin.quantity}
              // Optional in the validator only because closing without a bin
              // sends none; a delivery needs it.
              isOptional={false}
              size="lg"
            />
          </>
        )}
      </ValidatedForm>
      {onAddStock && (
        <Button
          variant="secondary"
          size="lg"
          leftIcon={<LuPlus />}
          className="md:shrink-0"
          onClick={onAddStock}
        >
          <Trans>Add stock to a bin</Trans>
        </Button>
      )}
    </div>
  );
}

/** Close without delivering, Cancel, and Deliver or Resolve. */
function DeliveryFooter({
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
 * The bins holding the part: a choice when it is drawn from one, a list of
 * where to find it when it is only brought.
 */
function BinChoice({
  draws,
  bins,
  listed,
  chosenBinId,
  unit,
  onChoose,
  onShowAll
}: {
  draws: boolean;
  bins: MaterialRequestBin[];
  listed: { bins: MaterialRequestBin[]; hidden: number };
  chosenBinId: string | null;
  unit: string;
  onChoose: (storageUnitId: string) => void;
  onShowAll: () => void;
}) {
  const { t } = useLingui();
  if (bins.length === 0) {
    return draws ? (
      <p className="text-sm text-destructive">
        <Trans>No bin at this location holds this part.</Trans>
      </p>
    ) : null;
  }
  return (
    <>
      {draws ? (
        <ChoiceCardGroup
          label={t`Bin to deliver from`}
          value={chosenBinId ?? ""}
          onChange={onChoose}
          // The fullest bin, or the one chosen, is focused when the bins
          // arrive; arrows move between them.
          autoFocus
          direction="grid"
          options={listed.bins.map((option) => ({
            value: option.storageUnitId,
            title: option.storageUnitName,
            description: `${option.quantity} ${unit}`
          }))}
        />
      ) : (
        <ul
          aria-label={t`Bins holding it`}
          className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3"
        >
          {listed.bins.map((option) => (
            <li
              key={option.storageUnitId}
              className="flex items-center gap-3 rounded-lg border p-3"
            >
              <span className="min-w-0 flex-1 truncate font-medium">
                {option.storageUnitName}
              </span>
              <span className="shrink-0 tabular-nums text-sm text-muted-foreground">
                {option.quantity} {unit}
              </span>
            </li>
          ))}
        </ul>
      )}
      {listed.hidden > 0 && (
        <Button variant="ghost" onClick={onShowAll}>
          <Plural
            value={listed.hidden}
            one="Show # more bin"
            other="Show # more bins"
          />
        </Button>
      )}
      {draws && bins.length > 1 && !chosenBinId && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <LuScanLine aria-hidden className="size-4" />
          <Trans>Scan a bin label to choose it</Trans>
        </p>
      )}
    </>
  );
}

/** What the feeder does, and what it does to the job. */
export function DeliveryInstructions({
  delivery,
  request,
  hasBins,
  job
}: {
  delivery: MaterialRequestDelivery;
  request: MaterialRequestForDelivery;
  hasBins: boolean;
  job: string;
}) {
  if (delivery === "bring") {
    const item = request.item;
    if (item?.itemTrackingType === "Non-Inventory") {
      return (
        <Trans>
          This part is not kept in stock. Bring it, then resolve the request.
        </Trans>
      );
    }
    if (item && item.itemTrackingType !== "Inventory") {
      return (
        <Trans>
          Serial and batch parts are scanned in at the station. Bring it from
          one of these bins, then resolve the request.
        </Trans>
      );
    }
    if (item?.type === "Tool" || item?.type === "Fixture") {
      return (
        <Trans>
          Tools and fixtures are lent, not used up. Bring it from one of these
          bins, then resolve the request. Nothing is issued to the job.
        </Trans>
      );
    }
    return (
      <Trans>
        {job} makes this part. Bring it from where it is made, then resolve the
        request.
      </Trans>
    );
  }
  if (!hasBins) {
    return (
      <Trans>
        Add the stock you have to a bin, then deliver it from there.
      </Trans>
    );
  }
  return delivery === "issue" ? (
    <Trans>
      Scan the bin you take it from, or choose it below. It is issued to {job}.
    </Trans>
  ) : (
    <Trans>Scan the bin you take it from, or choose it below.</Trans>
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
