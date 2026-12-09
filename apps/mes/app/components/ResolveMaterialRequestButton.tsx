// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type MaterialRequestDelivery,
  materialRequestDelivery
} from "@carbon/database/material-request";
import {
  Combobox,
  Hidden,
  Number,
  NumberControlled,
  ValidatedForm
} from "@carbon/form";
import { actionOutcome, useAction, useLoaderQuery } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  ChoiceCardGroup,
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
  useDebounce,
  useKeyboardWedge,
  VStack
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  LuCheck,
  LuCircleCheck,
  LuCircleSlash,
  LuCircleX,
  LuInfo,
  LuPackageCheck,
  LuPlus,
  LuScanLine,
  LuX
} from "react-icons/lu";
import { useFetcher } from "react-router";
import { DateTime } from "#/components";
import type { loader as deliveryLoader } from "#/routes/api+/material-request.$materialRequestId.delivery";
import type { loader as shelvesLoader } from "#/routes/api+/material-request.$materialRequestId.shelves";
import { inventoryAdjustmentValidator } from "#/services/inventory.service";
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

type Result = { success: boolean; message?: string };

/**
 * The fetchers a request's actions submit through. A request that closes
 * leaves the board and unmounts its card before its answer arrives, so the
 * page reads the answer by key (`useMaterialRequestToasts`).
 */
const ACTION_KEYS = {
  deliver: "material-request-deliver",
  close: "material-request-close",
  dismiss: "material-request-dismiss"
} as const;

/** The bins a delivery lists before it offers the rest: two rows of the grid. */
const BINS_LISTED = 6;

const NO_BINS: MaterialRequestBin[] = [];

/** The request a dialog acts on, and how the dialog names it. */
export type MaterialRequestTarget = {
  id: string;
  /** What was asked for: the part number, or the note of a note-only request. */
  what: string;
  /** The station that asked. */
  station: string | null;
};

type Dialog = "deliver" | "dismiss";

const ActionsContext = createContext<{
  actions: { open: (dialog: Dialog, target: MaterialRequestTarget) => void };
} | null>(null);

/**
 * Hosts a page's material request dialogs and toasts their answers. The
 * dialogs live here rather than in a card: when realtime takes a request off
 * the board while a second feeder has it open, the dialog stays and says what
 * became of it.
 */
export function MaterialRequestActions({ children }: { children: ReactNode }) {
  useMaterialRequestToasts();
  // The target stays after a dialog closes, so it closes with its content.
  const [target, setTarget] = useState<MaterialRequestTarget | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const value = useMemo(
    () => ({
      actions: {
        open: (next: Dialog, request: MaterialRequestTarget) => {
          setTarget(request);
          setDialog(next);
        }
      }
    }),
    []
  );
  const close = () => setDialog(null);

  return (
    <ActionsContext.Provider value={value}>
      {children}
      {target && (
        <>
          <Modal
            open={dialog === "deliver"}
            onOpenChange={(open) => !open && close()}
          >
            {/* Wide on a desk, so the bins sit in a grid, not a tall column. */}
            <ModalContent size="xlarge">
              <DeliverBody target={target} onClose={close} />
            </ModalContent>
          </Modal>
          <Modal
            open={dialog === "dismiss"}
            onOpenChange={(open) => !open && close()}
          >
            <ModalContent>
              <DismissBody target={target} onClose={close} />
            </ModalContent>
          </Modal>
        </>
      )}
    </ActionsContext.Provider>
  );
}

function useMaterialRequestActions() {
  const context = useContext(ActionsContext);
  if (!context) {
    throw new Error(
      "Render material request buttons inside MaterialRequestActions"
    );
  }
  return context.actions;
}

/** Toasts the answers to a page's material request actions. */
function useMaterialRequestToasts() {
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
  // Declared first, so the answer below reads this render's callback.
  useEffect(() => {
    latest.current = onAnswer;
  });
  useEffect(() => {
    if (data === shown.current) return;
    shown.current = data;
    const outcome = actionOutcome(data);
    if (outcome) latest.current(data as Result, outcome === "success");
  }, [data]);
}

/**
 * Says what delivering a request does to its job, where it is not simply
 * issued: an extra part, or one the feeder only brings.
 */
export function DeliveryBadge({
  delivery
}: {
  delivery: MaterialRequestDelivery;
}) {
  if (delivery === "extra") {
    return (
      <Badge variant="yellow">
        <Trans>Extra part</Trans>
      </Badge>
    );
  }
  if (delivery === "bring") {
    return (
      <Badge variant="secondary">
        <Trans>Bring only</Trans>
      </Badge>
    );
  }
  return null;
}

/**
 * A request's actions on the boards. A request for a part opens the delivery:
 * pick or scan the bin, confirm how many, deliver. One the feeder only brings
 * opens the same dialog to resolve it. A note-only request only closes. Any
 * can be dismissed with a reason. Needs `MaterialRequestActions` around it.
 */
export function ResolveMaterialRequestButton({
  request
}: {
  request: MaterialRequestTarget & { delivery: MaterialRequestDelivery };
}) {
  const { open } = useMaterialRequestActions();
  return (
    <div className="flex w-full gap-2">
      {request.delivery === "close" ? (
        <CloseRequestButton materialRequestId={request.id} />
      ) : (
        <Button
          variant="primary"
          size="lg"
          leftIcon={<LuPackageCheck />}
          className="flex-1"
          onClick={() => open("deliver", request)}
        >
          {request.delivery === "bring" ? (
            <Trans>Bring</Trans>
          ) : (
            <Trans>Deliver</Trans>
          )}
        </Button>
      )}
      <Button
        variant="secondary"
        size="lg"
        leftIcon={<LuX />}
        onClick={() => open("dismiss", request)}
      >
        <Trans>Dismiss</Trans>
      </Button>
    </div>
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
        variant="primary"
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

/**
 * The request a dialog shows, read when it opens and again whenever the
 * request changes, and whether someone else closed it meanwhile. A request
 * this dialog is settling reads closed before its own answer lands, so
 * `settling` holds that off.
 */
function useDialogRequest(materialRequestId: string, settling: boolean) {
  const query = useLoaderQuery<typeof deliveryLoader>(
    path.to.api.materialRequestDelivery(materialRequestId)
  );
  const request = query.data?.request ?? null;
  return {
    query,
    request,
    bins: query.data?.bins ?? NO_BINS,
    closedElsewhere: !!request && request.status !== "Open" && !settling
  };
}

/** Is a keyed fetcher submitting to this action now? */
function useSubmittingTo(key: string, action: string) {
  const fetcher = useFetcher<Result>({ key });
  return fetcher.state !== "idle" && fetcher.formAction === action;
}

function DismissBody({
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

function DeliverBody({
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
  const { query, request, bins, closedElsewhere } = useDialogRequest(
    target.id,
    (fetcher.isPending && fetcher.formAction === resolveAction) || isClosingHere
  );
  const delivery = request
    ? materialRequestDelivery({ item: request.item, line: request.jobMaterial })
    : null;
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
function DeliveryInstructions({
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

/** What another feeder or the requester did while this dialog was open. */
function ClosedMeanwhile({ request }: { request: MaterialRequestForDelivery }) {
  return (
    <VStack spacing={3} className="w-full">
      <p className="text-sm text-muted-foreground">
        <Trans>This request was closed while you had it open.</Trans>
      </p>
      <RequestOutcome request={request} />
    </VStack>
  );
}

/** A closed request's outcome, as a history card and a dialog show it. */
export type ClosedRequestFields = Pick<
  MaterialRequestForDelivery,
  "status" | "deliveredQuantity" | "dismissedReason" | "updatedAt"
> & {
  item: { unitOfMeasureCode: string | null } | null;
  storageUnit: { name: string } | null;
  closedBy: { fullName: string | null } | null;
};

/** What became of a closed request, who closed it and when. */
export function RequestOutcome({ request }: { request: ClosedRequestFields }) {
  const unit = request.item?.unitOfMeasureCode;
  const delivered = request.deliveredQuantity;
  const bin = request.storageUnit?.name;
  const closedBy = request.closedBy?.fullName;

  return (
    <div className="flex w-full flex-col gap-1 rounded-md border px-3 py-2 text-sm">
      <span className="flex items-start gap-2 font-medium">
        {request.status === "Resolved" ? (
          <LuCircleCheck
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-emerald-600"
          />
        ) : request.status === "Dismissed" ? (
          <LuCircleX
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-red-600"
          />
        ) : (
          <LuCircleSlash
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          />
        )}
        <span className="min-w-0 whitespace-pre-wrap">
          {request.status === "Resolved" ? (
            delivered != null ? (
              bin ? (
                <Trans>
                  Delivered {delivered} {unit} from {bin}
                </Trans>
              ) : (
                <Trans>
                  Delivered {delivered} {unit}
                </Trans>
              )
            ) : (
              <Trans>Closed without delivering</Trans>
            )
          ) : request.status === "Dismissed" ? (
            request.dismissedReason
          ) : (
            <Trans>Cancelled by the requester</Trans>
          )}
        </span>
      </span>
      <span className="pl-6 text-muted-foreground">
        {closedBy && <>{closedBy} · </>}
        {request.updatedAt && (
          <DateTime value={request.updatedAt} variant="relative" />
        )}
      </span>
    </div>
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
 * The bins are searched on the server, so a site with many finds any of them.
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
  const [search, setSearch] = useState("");
  const onSearch = useDebounce(setSearch, 300);
  const query = useLoaderQuery<typeof shelvesLoader>(
    path.to.api.materialRequestShelves(materialRequestId, search),
    { keepPreviousData: true }
  );
  // The bin the feeder picked, kept by name: a later search may not list it.
  const [chosen, setChosen] = useState<{ value: string; label: string } | null>(
    null
  );
  const options = useMemo(() => {
    const found = (query.data?.shelves ?? []).map((shelf) => ({
      value: shelf.id,
      label: shelf.name
    }));
    return chosen && !found.some((option) => option.value === chosen.value)
      ? [chosen, ...found]
      : found;
  }, [query.data?.shelves, chosen]);
  const shelfId = chosen?.value ?? query.data?.defaultStorageUnitId ?? null;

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
            onChange={(value) =>
              setChosen(
                value
                  ? {
                      value: value.value,
                      label:
                        options.find((option) => option.value === value.value)
                          ?.label ?? value.value
                    }
                  : null
              )
            }
            onSearchChange={onSearch}
            isLoading={query.isFetching}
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
