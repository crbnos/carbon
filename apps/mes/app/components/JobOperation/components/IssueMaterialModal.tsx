// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Number as FormNumberInput, Hidden, ValidatedForm } from "@carbon/form";
import { useLoaderQuery } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  Combobox as ComboboxBase,
  cn,
  HStack,
  IconButton,
  Input,
  InputGroup,
  InputRightElement,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  NumberDecrementStepper,
  NumberField,
  NumberIncrementStepper,
  NumberInput,
  NumberInputGroup,
  NumberInputStepper,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { INPUT_FORMAT, INPUT_STEP, SCALE_FORMAT } from "@carbon/utils/format";
import { getItemReadableId } from "@carbon/utils/items";
import type { Violation } from "@carbon/utils/rules";
import { displaySerial } from "@carbon/utils/string";
import { getLocalTimeZone, parseDate, today } from "@internationalized/date";
import { useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import { nanoid } from "nanoid";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LuCheck,
  LuChevronDown,
  LuChevronUp,
  LuCirclePlus,
  LuList,
  LuQrCode,
  LuTrash2,
  LuUndo2,
  LuX
} from "react-icons/lu";
import { useFetcher } from "react-router";
import ItemThumbnail from "#/components/ItemThumbnail";
import type {
  getIssueLotsForItem,
  SuggestedAllocationLot
} from "#/services/inventory.service";
import { issueValidator } from "#/services/models";
import type { JobMaterial, TrackedInput } from "#/services/types";
import { useItems } from "#/stores";
import { path } from "#/utils/path";
import {
  captureIssueSerial,
  issueSerialChildren,
  parseTravelerCode
} from "#/utils/traveler";
import { ShortStockBadge } from "./Materials";
import { ScrapEntityModal } from "./ScrapEntityModal";
import type { ScrappableEntity } from "./ScrapTab";
import { ScrapTab } from "./ScrapTab";

type TrackingType = "Serial" | "Batch" | "Inventory" | "Non-Inventory" | null;

type SerialSelection = {
  index: number;
  id: string;
  observedId?: string;
  expectedSerial?: string;
  confirmSerial?: string;
};

interface ItemDetails {
  id: string;
  name: string;
  unitOfMeasureCode: string;
  itemTrackingType: TrackingType;
}

type ExpiredEntityPolicy = "Warn" | "Block" | "BlockWithOverride";
type InventoryBin = {
  storageUnitId: string | null;
  storageUnitName: string | null;
  quantity: number;
};

type IssueMaterialModalProps = {
  operationId: string;
  // Opt-in from the call site to pre-select tracked entities from the picking
  // list. The process view passes true; the assembly view issues one unit at
  // a time and never opts in. Even when true, the modal only seeds when the
  // whole pick provably belongs to the parent entity being issued to: a
  // picking list exists AND (the parent is not serialized — one entity spans
  // the whole quantity — or the operation makes exactly one unit, so there is
  // exactly one parent serial). See canPrefill below.
  allowPrefill?: boolean;
  // How many units the operation makes (parent tracked entities for a serial
  // parent). Required for prefill when the parent is serialized — without it
  // a serialized parent never prefills.
  parentUnitCount?: number;
  // Issue one unit's worth per submission (the assembly view's build-one-at-
  // a-time flow) instead of defaulting to the whole remaining quantity.
  // Serial parents always behave this way regardless of this flag.
  issuePerUnit?: boolean;
  expiredEntityPolicy?: ExpiredEntityPolicy;
  autoSelectMaterialWithoutPickingList?: boolean;
  locationId?: string;
  workCenterId?: string;
  material?: JobMaterial;
  // Batch mode: the pick covers every member of this operation batch. The
  // posting splits the picked lots pro-rata by remaining requirement and
  // records per-member consumption, so no parent entity is sent.
  batchId?: string;
  // Batch mode: the WHOLE batch's outstanding requirement for this item. The
  // default pick must be this, not the member's share — the pick is split
  // pro-rata across every member, so defaulting to one member's quantity
  // under-serves all of them (4,000 of a 6,500 batch became 2461/1538).
  batchRemainingQuantity?: number;
  parentId?: string;
  parentIdIsSerialized?: boolean;
  // The parent unit is complete at this operation (a finished unit looked
  // back at): nothing is issued to it, but its parts can still be unconsumed.
  issueBlocked?: boolean;
  // Why it is blocked: the parent unit is on hold for an open quality issue,
  // not complete here. Changes the notice's title only.
  parentOnHold?: boolean;
  // Assembly view only: the step + 1-based unit the operator is on, stamped onto the
  // consume so issued quantities can be attributed per-unit/per-step even for a batch
  // parent (where all units share one lot entity). Omitted by the operation view.
  jobOperationStepId?: string;
  unitNumber?: number;
  trackedInputs?: TrackedInput[];
  open?: boolean;
  onClose: () => void;
};

export function IssueMaterialModal({
  open = true,
  onClose,
  ...props
}: IssueMaterialModalProps) {
  return (
    <Modal open={open} onOpenChange={onClose}>
      <ModalContent>
        {/* A scan can open another part while the dialog is open: start over. */}
        <IssueMaterialBody
          key={JSON.stringify([
            props.material?.id,
            props.operationId,
            props.parentId
          ])}
          onClose={onClose}
          {...props}
        />
      </ModalContent>
    </Modal>
  );
}

function IssueMaterialBody({
  operationId,
  allowPrefill = false,
  parentUnitCount,
  issuePerUnit = false,
  expiredEntityPolicy = "Block",
  autoSelectMaterialWithoutPickingList = false,
  locationId,
  workCenterId,
  material,
  batchId,
  batchRemainingQuantity,
  parentId,
  parentIdIsSerialized,
  issueBlocked = false,
  parentOnHold = false,
  jobOperationStepId,
  unitNumber,
  trackedInputs = [],
  onClose
}: Omit<IssueMaterialModalProps, "open">) {
  const { carbon } = useCarbon();
  const { t } = useLingui();
  const [items] = useItems();
  const numberFormatter = useNumberFormatter(SCALE_FORMAT);

  // Item selection state
  const [selectedItemId, setSelectedItemId] = useState<string>(
    material?.itemId ?? ""
  );
  const [itemDetails, setItemDetails] = useState<ItemDetails | null>(null);
  const [isLoadingItem, setIsLoadingItem] = useState(false);
  const [inventoryMode, setInventoryMode] = useState<"issue" | "unissue">(
    "issue"
  );

  // Determine tracking type from material or item details
  const trackingType: TrackingType = useMemo(() => {
    if (material) {
      if (material.requiresSerialTracking) return "Serial";
      if (material.requiresBatchTracking) return "Batch";
      return "Inventory";
    }
    return itemDetails?.itemTrackingType ?? null;
  }, [material, itemDetails]);
  const issuedQuantity = material?.quantityIssued ?? 0;
  const canUnissue =
    trackingType === "Inventory" && !!material?.id && issuedQuantity > 0;
  const inventoryBins = useLoaderQuery<{
    data: InventoryBin[];
    error: unknown;
  }>(
    trackingType === "Inventory" && inventoryMode === "issue" && selectedItemId
      ? path.to.api.issueInventoryBins(selectedItemId, operationId)
      : null
  );

  // Item options for the combobox
  const itemOptions = useMemo(() => {
    return items.map((item) => ({
      label: item.readableIdWithRevision,
      helper: item.name,
      value: item.id
    }));
  }, [items]);

  // Serial number state and options
  // Only the lots of the job's stock stripes: `issue` refuses any other.
  const { data: serialNumbers, isLoading: loadingSerialStock } =
    useSerialNumbers(
      trackingType === "Serial" ? selectedItemId : undefined,
      operationId
    );
  // Today in the local timezone — used for "is this entity expired"
  // comparisons throughout the modal. Memoized so we re-derive option
  // lists once a day rather than every render.
  const todayLocal = useMemo(() => today(getLocalTimeZone()), []);

  const isExpiryPast = useCallback(
    (date: string | null | undefined) => {
      if (!date) return false;
      try {
        return parseDate(date).compare(todayLocal) < 0;
      } catch {
        return false;
      }
    },
    [todayLocal]
  );

  // Format an expiration date as `MMM d, yyyy` for the option helper text.
  const formatExpiry = useCallback((date: string | null | undefined) => {
    if (!date) return "";
    return formatDate(date, {
      month: "short",
      day: "numeric",
      year: "numeric"
    });
  }, []);

  const serialOptions = useMemo(() => {
    return (
      serialNumbers?.data
        ?.filter((sn) =>
          // When policy = Block, expired stock is not a valid choice — drop
          // it from the picker entirely so operators can't even pick it.
          // Warn / BlockWithOverride keep it visible (overridable downstream).
          expiredEntityPolicy === "Block"
            ? !isExpiryPast(sn.expirationDate)
            : true
        )
        .map((sn) => {
          const expired = isExpiryPast(sn.expirationDate);
          const label = (
            <span key={sn.id} className="flex items-center gap-2">
              {sn.readableId && (
                <span className="font-medium">{sn.readableId}</span>
              )}
              <span className="text-xs text-muted-foreground font-mono truncate">
                {sn.id}
              </span>
              {expired && <Badge variant="red">Expired</Badge>}
            </span>
          );
          const helper = sn.expirationDate
            ? `${expired ? "Expired" : "Expires"} ${formatExpiry(sn.expirationDate)}`
            : undefined;
          return {
            label,
            value: sn.id,
            // One line under the lot: its bin, then its expiry.
            helper: [sn.storageUnitName ?? t`Location not known`, helper]
              .filter(Boolean)
              .join(" · "),
            expirationDate: sn.expirationDate ?? null,
            isExpired: expired
          };
        }) ?? []
    );
  }, [serialNumbers, isExpiryPast, formatExpiry, expiredEntityPolicy, t]);

  // Batch number state and options
  const { data: batchNumbers } = useBatchNumbers(
    trackingType === "Batch" ? selectedItemId : undefined,
    operationId
  );
  const batchOptions = useMemo(() => {
    return (
      batchNumbers?.data
        ?.filter((bn) => bn.status === "Available")
        .filter((bn) =>
          expiredEntityPolicy === "Block"
            ? !isExpiryPast(bn.expirationDate)
            : true
        )
        .map((bn) => {
          const expired = isExpiryPast(bn.expirationDate);
          const label = (
            <span key={bn.id} className="flex items-center gap-2">
              {bn.readableId && (
                <span className="font-medium">{bn.readableId}</span>
              )}
              <span className="text-xs text-muted-foreground font-mono truncate">
                {bn.id.slice(0, 10)}
              </span>
              <span className="text-xs text-muted-foreground">
                {bn.quantity} available
              </span>
              {expired && <Badge variant="red">Expired</Badge>}
            </span>
          );
          const helper = bn.expirationDate
            ? `${expired ? "Expired" : "Expires"} ${formatExpiry(bn.expirationDate)}`
            : undefined;
          return {
            label,
            value: bn.id,
            // One line under the lot: its bin, then its expiry.
            helper: [bn.storageUnitName ?? t`Location not known`, helper]
              .filter(Boolean)
              .join(" · "),
            availableQuantity: bn.quantity,
            expirationDate: bn.expirationDate ?? null,
            isExpired: expired
          };
        }) ?? []
    );
  }, [batchNumbers, isExpiryPast, formatExpiry, expiredEntityPolicy, t]);

  // Unconsume options for batch
  const unconsumeOptions = useMemo(() => {
    return trackedInputs.map((input) => ({
      label: (
        <span className="flex items-center gap-2">
          {input.readableId && (
            <span className="font-medium">{input.readableId}</span>
          )}
          <span className="text-xs text-muted-foreground font-mono truncate">
            {input.id.slice(0, 10)}
          </span>
          <span className="text-xs text-muted-foreground">
            qty {input.quantity}
          </span>
        </span>
      ),
      value: input.id
    }));
  }, [trackedInputs]);

  // Scrappable entities for this material: available (picked / in stock,
  // pulled from the item's available serials) + already-consumed (trackedInputs).
  const scrappableEntities = useMemo<ScrappableEntity[]>(() => {
    const consumed: ScrappableEntity[] = trackedInputs.map((input) => ({
      id: input.id,
      readableId: input.readableId,
      state: "Consumed" as const
    }));
    const consumedIds = new Set(consumed.map((e) => e.id));
    const availableSource =
      trackingType === "Batch"
        ? (batchNumbers?.data ?? [])
        : (serialNumbers?.data ?? []);
    const available: ScrappableEntity[] = availableSource
      // Batch numbers are not pre-filtered by status at the query, so guard here
      // (serial numbers already come back Available-only) — Reserved/On Hold/
      // Scrapped entities must never appear as scrap-from-stock targets.
      .filter((s) => s.status === "Available")
      .filter((s) => !consumedIds.has(s.id))
      .map((s) => ({
        id: s.id,
        readableId: s.readableId,
        state: "Available" as const
      }));
    return [...available, ...consumed];
  }, [trackedInputs, trackingType, serialNumbers?.data, batchNumbers?.data]);

  // Default issue quantity. Serial parents always issue per-unit
  // (material.quantity is the per-unit requirement and quantityIssued is
  // scoped to the parent entity). The assembly view issues per-unit for
  // EVERY parent type (issuePerUnit) — a 10-unit build consumes its parts
  // one unit at a time, never the whole remaining total in one shot.
  // Otherwise (process view, non-serial parent) default to the remaining
  // total for the operation.
  const initialQuantity = useMemo(() => {
    if (!material) return 1;
    // Batch mode: one pick covers every member, so the default is the batch's
    // outstanding requirement — the member's own share would be split again
    // across all members and satisfy none of them. Never rounded up to 1: the
    // batch refuses a pick above its requirement (0.000072 KG, say).
    if (batchId && batchRemainingQuantity !== undefined) {
      return batchRemainingQuantity || 1;
    }
    const perUnit = material.quantity ?? material.estimatedQuantity ?? 1;
    if (parentIdIsSerialized) {
      return Math.max(1, perUnit - (material.quantityIssued ?? 0));
    }
    if (issuePerUnit) {
      return Math.max(1, perUnit);
    }
    const total = material.estimatedQuantity ?? material.quantity ?? 1;
    return Math.max(1, total - (material.quantityIssued ?? 0));
  }, [
    material,
    parentIdIsSerialized,
    issuePerUnit,
    batchId,
    batchRemainingQuantity
  ]);

  // The Scan tab starts empty: only the Select tab is filled in for the
  // operator, so a scan always records the lot in their hands.
  const [activeTab, setActiveTab] = useState(
    issueBlocked && trackedInputs.length > 0 ? "unconsume" : "scan"
  );
  const isScanning = activeTab === "scan";

  // Serial numbers selection state
  const [selectedSerialNumbers, setSelectedSerialNumbers] = useState<
    SerialSelection[]
  >(
    // A batch material's quantity can be fractional (4.5 plate x 3 units), and
    // Array() throws "Invalid array length" on a non-integer.
    Array(Math.max(1, Math.ceil(initialQuantity)))
      .fill("")
      .map((_, index) => ({ index, id: "" }))
  );
  // A sole usable serial is unambiguous: with one unit to issue and one unit
  // on the shelf there is nothing to choose. Snapshot it like any selection.
  // Not once the requirement is met: the modal is then opened to take a unit
  // back, and a pre-filled lot would be one tap from issuing a second one.
  const stillNeeded =
    !material ||
    (material.quantityIssued ?? 0) <
      (material.quantity ?? material.estimatedQuantity ?? Infinity);
  const observeSerial = useCallback(
    (index: number, id: string, pairingScan = false): SerialSelection => ({
      index,
      id,
      ...captureIssueSerial(serialNumbers?.data ?? [], id, pairingScan)
    }),
    [serialNumbers?.data]
  );
  useEffect(() => {
    if (
      !isScanning &&
      stillNeeded &&
      (batchId || parentId) &&
      serialOptions.length === 1 &&
      selectedSerialNumbers.length === 1 &&
      !selectedSerialNumbers[0].id
    ) {
      setSelectedSerialNumbers([observeSerial(0, serialOptions[0].value)]);
    }
  }, [
    isScanning,
    stillNeeded,
    batchId,
    parentId,
    serialOptions,
    selectedSerialNumbers,
    observeSerial
  ]);
  const scanRows = loadingSerialStock ? [] : selectedSerialNumbers;
  // Preserve the piece and label identified by the original scan even if
  // another station changes which piece bears that label before submission.
  const resolvedIssueSerials = useMemo(
    () =>
      selectedSerialNumbers.map((row) => ({
        ...row,
        id: row.observedId ?? row.id
      })),
    [selectedSerialNumbers]
  );
  const pendingSerials = resolvedIssueSerials.filter(
    (sn): sn is typeof sn & { confirmSerial: string } =>
      sn.confirmSerial !== undefined
  );
  const needsSerialConfirmation = pendingSerials.length > 0;
  const partName = pendingSerials
    .map((sn) => displaySerial(sn.confirmSerial))
    .join(", ");
  const [serialErrors, setSerialErrors] = useState<Record<number, string>>({});
  const [scrapEntityTarget, setScrapEntityTarget] = useState<{
    id: string;
    readableId?: string | null;
    pairingId?: string;
  } | null>(null);
  const [isScrapEntityOpen, setIsScrapEntityOpen] = useState(false);
  const [scrapEntityKey, setScrapEntityKey] = useState(0);
  const [selectedTrackedInputs, setSelectedTrackedInputs] = useState<string[]>(
    []
  );

  // Batch numbers selection state
  const [selectedBatchNumbers, setSelectedBatchNumbers] = useState<
    Array<{ index: number; id: string; quantity: number }>
  >([{ index: 0, id: "", quantity: initialQuantity }]);
  // A sole usable lot is unambiguous even when automatic multi-lot allocation
  // is disabled. Derive the default so an async stock read needs no state effect.
  const issueBatchNumbers = useMemo(
    () =>
      !isScanning &&
      stillNeeded &&
      (batchId || parentId) &&
      batchOptions.length === 1 &&
      selectedBatchNumbers.length === 1 &&
      !selectedBatchNumbers[0].id
        ? [
            {
              index: 0,
              id: batchOptions[0].value,
              quantity: Math.min(
                initialQuantity,
                batchOptions[0].availableQuantity
              )
            }
          ]
        : selectedBatchNumbers,
    [
      isScanning,
      stillNeeded,
      batchId,
      parentId,
      batchOptions,
      selectedBatchNumbers,
      initialQuantity
    ]
  );
  const [batchErrors, setBatchErrors] = useState<Record<number, string>>({});
  const [unconsumedBatches, setUnconsumedBatches] = useState<
    Array<{ index: number; id: string }>
  >([{ index: 0, id: "" }]);

  // Pre-fill the selection with the picking list's recommendation (a default
  // only — fully editable below). Pre-selecting tracked entities is a
  // traceability hazard: a wrong default an operator blindly accepts records
  // the wrong genealogy. Every issue submission binds ALL children to ONE
  // parent tracked entity, so seeding is only trustworthy when the whole
  // pick provably belongs to that parent. That requires ALL of:
  //   - the call site opted in (`allowPrefill` — the process view; the
  //     assembly view issues one unit at a time so the pick can never be
  //     attributed to the unit on screen),
  //   - the material is actually on a picking list, and
  //   - the parent is a single entity: not serialized (one batch/lot spans
  //     the whole quantity) OR the operation makes exactly one unit (one
  //     parent serial).
  // Otherwise the modal opens on the Scan tab with nothing selected.
  // When seeding is allowed, two sources feed it, in priority order:
  //   1. the exact lots a picking list already PICKED for this material
  //      (`pickedAllocation`, from pickingListLineTrackedEntity), and
  //   2. the on-the-fly pickMethod suggestion of what to pick
  //      (`suggestedAllocation`, netted + FEFO/FIFO sorted).
  // A material can be on a picking list (quantityToPick > 0) with nothing picked
  // yet — e.g. a multi-line list where other lines were picked first. In that
  // state `pickedAllocation` is empty, so we must still surface the suggestion
  // rather than leaving the operator with the default first lot. Hence the
  // suggestion is ALWAYS loaded, not gated off whenever a picking allocation
  // merely exists. Whether the suggestion actually SEEDS the rows when there is
  // no picking list is gated by `autoSelectMaterialWithoutPickingList` (see
  // `seedAllocation` below).
  const pickedOverlay = material as
    | { quantityToPick?: number | null; quantityPicked?: number | null }
    | undefined;
  const hasPickingAllocation =
    (pickedOverlay?.quantityToPick ?? 0) > 0 ||
    (pickedOverlay?.quantityPicked ?? 0) > 0;
  // The genealogy safety gate: a seed is only trustworthy when the whole pick
  // provably belongs to ONE parent — the call site opted in (`allowPrefill`) and
  // the parent is a single entity (not a serialized multi-unit operation).
  const parentSafe =
    allowPrefill && (!parentIdIsSerialized || parentUnitCount === 1);
  // Picking-list seeding (picked lots): always requires a real allocation.
  const canPrefill = parentSafe && hasPickingAllocation;
  // No-picking-list FEFO seeding: opt-in per company via
  // `autoSelectMaterialWithoutPickingList`, still bound by the same parent
  // safety. Relaxes ONLY the picking-allocation requirement, never the
  // single-parent genealogy guard.
  const canSuggestWithoutList =
    parentSafe && autoSelectMaterialWithoutPickingList;
  const canSeedSuggestion = canPrefill || canSuggestWithoutList;
  const shouldSuggestAllocation =
    canSeedSuggestion &&
    !!material &&
    !!selectedItemId &&
    !!locationId &&
    (trackingType === "Batch" || trackingType === "Serial");
  const { data: suggestedAllocation } = useSuggestedAllocation(
    shouldSuggestAllocation
      ? {
          itemId: selectedItemId,
          locationId: locationId as string,
          quantity: initialQuantity,
          operationId
        }
      : undefined
  );
  const shouldLoadPickedAllocation =
    canPrefill &&
    !!material?.id &&
    (trackingType === "Batch" || trackingType === "Serial");
  const { data: pickedAllocation, resolved: pickedAllocationResolved } =
    usePickedAllocation(
      shouldLoadPickedAllocation ? (material?.id ?? undefined) : undefined
    );

  // Scanning the SHELF label must issue the allocated lineside child, not the
  // warehouse lot: after a partial pick the shelf entity keeps its id (and its
  // printed label) while the picked portion is a child entity staged at
  // lineside. Without this mapping, a shelf-label scan would consume the
  // warehouse parent at the wrong bin. Only remaps when the scanned id is not
  // itself an allocated lot and a picked child points back at it.
  const resolveScannedBatchId = useCallback(
    (scannedId: string) => {
      if (!scannedId || pickedAllocation.length === 0) return scannedId;
      if (pickedAllocation.some((lot) => lot.trackedEntityId === scannedId)) {
        return scannedId;
      }
      return (
        pickedAllocation.find((lot) => lot.splitFromEntityId === scannedId)
          ?.trackedEntityId ?? scannedId
      );
    },
    [pickedAllocation]
  );
  // Prefer the actual picks; fall back to the suggestion only when nothing's
  // been picked yet (allocated-but-not-picked) or when there's no picking list.
  // Wait for the picked-allocation request to resolve before falling back, so a
  // faster suggestion response can't be seeded and then locked in ahead of the
  // real picked lots.
  //
  // Seed the FEFO suggestion whenever seeding is allowed (`canSeedSuggestion`):
  // that's a real picking allocation (allocated-but-not-yet-picked) OR the
  // no-picking-list opt-in setting. Picked lots always seed. When there's no
  // picking list and the setting is off, `canSeedSuggestion` is false → the
  // operator stays on the Scan tab. This does NOT affect the Select-tab option
  // ordering or the add-row remainder fill below.
  const seedAllocation =
    shouldLoadPickedAllocation && !pickedAllocationResolved
      ? []
      : pickedAllocation.length
        ? pickedAllocation
        : canSeedSuggestion
          ? suggestedAllocation
          : [];
  const hasSeededSuggestionRef = useRef(false);
  const seedSelection = () => {
    if (issueBlocked || !seedAllocation.length) return;
    // Intersect the seed with what is actually still available before
    // applying it. The picked allocation is NOT netted by consumption
    // (pickingListLineTrackedEntity keeps the original picked qty, and a
    // partial consumption splits the entity into a new id), so re-opening
    // the modal after a partial issue would otherwise re-suggest lots that
    // were already consumed. Consumed/unavailable entities drop out of the
    // options lists, so waiting for those to resolve and filtering against
    // them nets the seed correctly.
    if (trackingType === "Batch") {
      if (batchNumbers?.data === undefined) return;
      // The operator already started a selection (the async suggestion
      // arrived after they scanned or picked): theirs stands, and the seed is
      // spent. Leaving it armed re-filled the field the moment they cleared
      // it to type or scan another lot.
      if (selectedBatchNumbers.some((b) => b.id)) {
        hasSeededSuggestionRef.current = true;
        return;
      }
      const availableById = new Map(
        batchOptions.map((o) => [o.value, o.availableQuantity])
      );
      const lots = seedAllocation
        .map((lot) => ({
          ...lot,
          quantity: Math.min(
            lot.quantity,
            availableById.get(lot.trackedEntityId) ?? 0
          )
        }))
        .filter((lot) => lot.quantity > 0);
      hasSeededSuggestionRef.current = true;
      if (!lots.length) return;
      setSelectedBatchNumbers(
        lots.map((lot, index) => ({
          index,
          id: lot.trackedEntityId,
          quantity: lot.quantity
        }))
      );
      setActiveTab("select");
    } else if (trackingType === "Serial") {
      if (serialNumbers?.data === undefined) return;
      if (selectedSerialNumbers.some((s) => s.id)) {
        hasSeededSuggestionRef.current = true;
        return;
      }
      const availableIds = new Set(serialOptions.map((o) => o.value));
      const lots = seedAllocation.filter((lot) =>
        availableIds.has(lot.trackedEntityId)
      );
      hasSeededSuggestionRef.current = true;
      if (!lots.length) return;
      setSelectedSerialNumbers((prev) =>
        prev.map((row, i) =>
          lots[i] ? observeSerial(row.index, lots[i].trackedEntityId) : row
        )
      );
      setActiveTab("select");
    }
  };
  useEffect(() => {
    if (!hasSeededSuggestionRef.current) seedSelection();
    // oxlint-disable-next-line react/exhaustive-deps -- seeds once, when the async reads land
  }, [
    // oxlint-disable-next-line react/exhaustive-deps -- seeds once, when the async reads land
    seedAllocation,
    trackingType,
    selectedBatchNumbers,
    selectedSerialNumbers,
    batchNumbers,
    serialNumbers,
    batchOptions,
    serialOptions
  ]);

  // Scan starts from empty rows; Select gets its suggestion back.
  const changeTab = (tab: string) => {
    // The operator chose a tab: nothing fills in on its own after this.
    hasSeededSuggestionRef.current = true;
    setActiveTab(tab);
    if (tab === "scan") {
      setSelectedBatchNumbers([
        { index: 0, id: "", quantity: initialQuantity }
      ]);
      setSelectedSerialNumbers((rows) =>
        rows.map(({ index }) => ({ index, id: "" }))
      );
      setBatchErrors({});
      setSerialErrors({});
    } else if (tab === "select") {
      seedSelection();
    }
  };

  // Expiry override state. Surfaced when a selected serial/batch is expired.
  // Server enforces the actual company policy (Warn / Block / BlockWithOverride);
  // this UI lets the operator type a reason that the server records when the
  // policy is BlockWithOverride and ignores otherwise.
  const [expiryOverrideReason, setExpiryOverrideReason] = useState("");
  const expiredSerialIds = useMemo(() => {
    const byId = new Map(
      (serialNumbers?.data ?? []).map((s) => [s.id, s.expirationDate])
    );
    return resolvedIssueSerials
      .filter((s) => s.id && isExpiryPast(byId.get(s.id)))
      .map((s) => s.id);
  }, [resolvedIssueSerials, serialNumbers, isExpiryPast]);
  const expiredBatchIds = useMemo(() => {
    const byId = new Map(
      (batchNumbers?.data ?? []).map((b) => [b.id, b.expirationDate])
    );
    return issueBatchNumbers
      .filter((b) => b.id && isExpiryPast(byId.get(b.id)))
      .map((b) => b.id);
  }, [issueBatchNumbers, batchNumbers, isExpiryPast]);
  const hasExpiredSelection =
    expiredSerialIds.length > 0 || expiredBatchIds.length > 0;

  // Fetchers
  const fetcher = useFetcher<{
    success: boolean;
    message: string;
    splitEntities?: Array<{
      originalId: string;
      newId: string;
      quantity: number;
      readableId?: string;
      remainingQuantity?: number;
    }>;
    overIssue?: boolean;
  }>();
  // The server refused the last issue because the requirement is filled. The
  // Issue button then confirms; the scanner's Enter key does nothing.
  const overIssueRefusal = fetcher.data?.overIssue
    ? fetcher.data.message
    : null;
  const unconsumeFetcher = useFetcher<{ success: boolean; message: string }>();
  const inventoryFetcher = useFetcher<{
    success?: boolean;
    message?: string;
    violations?: Violation[];
    ruleNames?: Record<string, string>;
  }>();

  // Fetch item details when item is selected (only when no material provided)
  const handleItemChange = useCallback(
    async (itemId: string) => {
      setSelectedItemId(itemId);
      setItemDetails(null);
      setSelectedSerialNumbers([{ index: 0, id: "" }]);
      setSelectedBatchNumbers([{ index: 0, id: "", quantity: 1 }]);
      setSerialErrors({});
      setBatchErrors({});

      if (itemId && carbon && !material) {
        setIsLoadingItem(true);
        const { data } = await carbon
          .from("item")
          .select("id, name, unitOfMeasureCode, itemTrackingType")
          .eq("id", itemId)
          .single();

        if (data) {
          setItemDetails(data as ItemDetails);
        }
        setIsLoadingItem(false);
      }
    },
    [carbon, material]
  );

  // Validation functions
  const validateSerialNumber = useCallback(
    (value: string, index: number) => {
      if (!value) return "Serial number is required";
      const isDuplicate = selectedSerialNumbers.some(
        (sn, i) => (sn.observedId ?? sn.id) === value && i !== index
      );
      if (isDuplicate) return "Duplicate serial number";
      const isValid = serialOptions.some((opt) => opt.value === value);
      if (!isValid) {
        const sn = serialNumbers?.data?.find((s) => s.id === value);
        if (sn) return `Serial number is ${sn.status}`;
        return "Serial number is not available";
      }
      return null;
    },
    [selectedSerialNumbers, serialOptions, serialNumbers?.data]
  );

  const validateBatchNumber = useCallback(
    (value: string, qty: number, index: number) => {
      if (!value) return "Batch number is required";
      const isDuplicate = selectedBatchNumbers.some(
        (bn, i) => bn.id === value && i !== index
      );
      if (isDuplicate) return "Duplicate batch number";
      const batchOption = batchOptions.find((opt) => opt.value === value);
      if (!batchOption) {
        const bn = batchNumbers?.data?.find((b) => b.id === value);
        if (bn) return `Batch number is ${bn.status}`;
        return "Batch number is not available";
      }
      if (qty <= 0) return "Quantity must be greater than 0";
      if (qty > batchOption.availableQuantity)
        return `Quantity cannot exceed available quantity (${batchOption.availableQuantity})`;
      return null;
    },
    [selectedBatchNumbers, batchOptions, batchNumbers?.data]
  );

  // Update functions for serial numbers
  const updateSerialNumber = useCallback((serialNumber: SerialSelection) => {
    setSelectedSerialNumbers((prev) => {
      const newSerialNumbers = [...prev];
      newSerialNumbers[serialNumber.index] = serialNumber;
      return newSerialNumbers;
    });
  }, []);

  const addSerialNumber = useCallback(() => {
    setSelectedSerialNumbers((prev) => {
      // When prefill is allowed, seed the new row with the next unused serial.
      // Prefer the remaining pick-method-ordered suggestion (FEFO/FIFO/LIFO),
      // so added rows stay consistent with the seeded ones; only fall back to
      // the picker's default FEFO/FIFO order once the suggestion is exhausted.
      // When prefill is off, the row starts empty — auto-picking a tracked
      // entity the operator never chose is a traceability hazard.
      if (!canSeedSuggestion) {
        return [...prev, { index: prev.length, id: "" }];
      }
      const used = new Set(prev.map((s) => s.id).filter(Boolean));
      const fromSuggestion = seedAllocation.find(
        (lot) => !used.has(lot.trackedEntityId)
      );
      const next = fromSuggestion
        ? serialOptions.find((o) => o.value === fromSuggestion.trackedEntityId)
        : serialOptions.find((o) => !used.has(o.value) && !o.isExpired);
      return [...prev, observeSerial(prev.length, next?.value ?? "")];
    });
  }, [serialOptions, seedAllocation, canSeedSuggestion, observeSerial]);

  const removeSerialNumber = useCallback((indexToRemove: number) => {
    setSelectedSerialNumbers((prev) => {
      const filtered = prev.filter((_, i) => i !== indexToRemove);
      return filtered.map((item, i) => ({ ...item, index: i }));
    });
    setSerialErrors((prev) => {
      const newErrors = { ...prev };
      delete newErrors[indexToRemove];
      const reindexedErrors: Record<number, string> = {};
      Object.entries(newErrors).forEach(([key, value]) => {
        const keyNum = parseInt(key);
        if (keyNum > indexToRemove) {
          reindexedErrors[keyNum - 1] = value;
        } else {
          reindexedErrors[keyNum] = value;
        }
      });
      return reindexedErrors;
    });
  }, []);

  // Update functions for batch numbers
  const updateBatchNumber = useCallback(
    (batchNumber: { index: number; id: string; quantity: number }) => {
      setSelectedBatchNumbers((prev) => {
        const newBatchNumbers = [...prev];
        newBatchNumbers[batchNumber.index] = batchNumber;
        return newBatchNumbers;
      });
    },
    []
  );

  const addBatchNumber = useCallback(() => {
    setSelectedBatchNumbers((prev) => {
      // When prefill is allowed, seed the new row with the next unused batch.
      // Prefer the remaining pick-method-ordered suggestion (FEFO/FIFO/LIFO) so
      // added rows match the seeded ones; fall back to the picker's default
      // FEFO/FIFO order once the suggestion is exhausted. Default qty is
      // clamped to the lot's on-hand. When prefill is off, the row starts
      // empty — auto-picking a tracked entity is a traceability hazard.
      if (!canSeedSuggestion) {
        return [...prev, { index: prev.length, id: "", quantity: 1 }];
      }
      const used = new Set(prev.map((b) => b.id).filter(Boolean));
      const fromSuggestion = seedAllocation.find(
        (lot) => !used.has(lot.trackedEntityId)
      );
      const next = fromSuggestion
        ? batchOptions.find((o) => o.value === fromSuggestion.trackedEntityId)
        : batchOptions.find((o) => !used.has(o.value) && !o.isExpired);
      return [
        ...prev,
        {
          index: prev.length,
          id: next?.value ?? "",
          quantity: next ? Math.min(1, next.availableQuantity) : 1
        }
      ];
    });
  }, [batchOptions, seedAllocation, canSeedSuggestion]);

  const removeBatchNumber = useCallback((indexToRemove: number) => {
    setSelectedBatchNumbers((prev) => {
      const filtered = prev.filter((_, i) => i !== indexToRemove);
      return filtered.map((item, i) => ({ ...item, index: i }));
    });
    setBatchErrors((prev) => {
      const newErrors = { ...prev };
      delete newErrors[indexToRemove];
      const reindexedErrors: Record<number, string> = {};
      Object.entries(newErrors).forEach(([key, value]) => {
        const keyNum = parseInt(key);
        if (keyNum > indexToRemove) {
          reindexedErrors[keyNum - 1] = value;
        } else {
          reindexedErrors[keyNum] = value;
        }
      });
      return reindexedErrors;
    });
  }, []);

  const validateBatchInput = useCallback(
    (value: string, index: number) => {
      if (!value) {
        setBatchErrors((prev) => ({
          ...prev,
          [index]: "Batch number is required"
        }));
        return false;
      }

      const duplicateIndices = selectedBatchNumbers
        .map((bn, i) => (bn.id === value && i !== index ? i : -1))
        .filter((i) => i !== -1);

      if (duplicateIndices.length > 0) {
        setBatchErrors((prev) => ({
          ...prev,
          [index]: "Duplicate batch number"
        }));
        return false;
      }

      const batchOption = batchOptions.find((opt) => opt.value === value);
      if (!batchOption) {
        setBatchErrors((prev) => ({
          ...prev,
          [index]: "Batch number is not available"
        }));
        return false;
      }

      const currentBatchNumber = selectedBatchNumbers[index];
      if (currentBatchNumber.quantity > batchOption.availableQuantity) {
        const remainingQuantity =
          currentBatchNumber.quantity - batchOption.availableQuantity;

        updateBatchNumber({
          ...currentBatchNumber,
          id: value,
          quantity: batchOption.availableQuantity
        });

        setSelectedBatchNumbers((prev) => {
          const newIndex = prev.length;
          return [
            ...prev,
            { index: newIndex, id: "", quantity: remainingQuantity }
          ];
        });
      }

      setBatchErrors((prev) => {
        const newErrors = { ...prev };
        delete newErrors[index];
        return newErrors;
      });
      return true;
    },
    [selectedBatchNumbers, batchOptions, updateBatchNumber]
  );

  const toggleTrackedInput = useCallback((id: string) => {
    setSelectedTrackedInputs((prev) => {
      if (prev.includes(id)) {
        return prev.filter((item) => item !== id);
      }
      return [...prev, id];
    });
  }, []);

  // Update functions for unconsume batch rows
  const updateUnconsumedBatch = useCallback(
    (batch: { index: number; id: string }) => {
      setUnconsumedBatches((prev) => {
        const newBatches = [...prev];
        newBatches[batch.index] = batch;
        return newBatches;
      });
    },
    []
  );

  const addUnconsumedBatch = useCallback(() => {
    setUnconsumedBatches((prev) => {
      // Pre-fill the new row with the next consumed batch not already selected
      const used = new Set(prev.map((b) => b.id).filter(Boolean));
      const next = trackedInputs.find((input) => !used.has(input.id));
      return [...prev, { index: prev.length, id: next?.id ?? "" }];
    });
  }, [trackedInputs]);

  const removeUnconsumedBatch = useCallback((indexToRemove: number) => {
    setUnconsumedBatches((prev) =>
      prev
        .filter((_, i) => i !== indexToRemove)
        .map((item, i) => ({ ...item, index: i }))
    );
  }, []);

  // Submit handlers
  function handleSubmitSerial(action: "scan" | "confirm") {
    if (
      issueBlocked ||
      fetcher.state !== "idle" ||
      (needsSerialConfirmation && !serialNumbers?.pairingDestination)
    )
      return;
    const children = issueSerialChildren(resolvedIssueSerials, action);
    if (!children) return;
    if (!parentId) {
      toast.error("Parent tracking ID is required for serial tracked items.");
      return;
    }

    // Either material.id or (operationId + selectedItemId) must be provided
    if (!material?.id && !selectedItemId) {
      toast.error("Please select an item to issue.");
      return;
    }

    let hasErrors = false;
    const newErrors: Record<number, string> = {};

    resolvedIssueSerials.forEach((sn) => {
      const error = validateSerialNumber(sn.id, sn.index);
      if (error) {
        newErrors[sn.index] = error;
        hasErrors = true;
      }
    });

    setSerialErrors(newErrors);

    if (!hasErrors) {
      const overrideFields =
        hasExpiredSelection && expiryOverrideReason.trim().length > 0
          ? {
              overrideExpired: true,
              overrideReason: expiryOverrideReason.trim()
            }
          : {};
      // Per-unit/per-step attribution context (assembly view only).
      const contextFields = {
        issueId: nanoid(),
        ...(jobOperationStepId ? { jobOperationStepId } : {}),
        ...(unitNumber !== undefined ? { unitNumber } : {})
      };
      // The route resolves the unit on this operation, so every unit issue
      // names the operation, a material line's too.
      const payload = material?.id
        ? {
            materialId: material.id,
            jobOperationId: operationId,
            parentTrackedEntityId: parentId,
            children,
            ...contextFields,
            ...overrideFields,
            ...(overIssueRefusal ? { allowOverIssue: true } : {})
          }
        : {
            jobOperationId: operationId,
            itemId: selectedItemId,
            parentTrackedEntityId: parentId,
            children,
            ...contextFields,
            ...overrideFields
          };

      fetcher.submit(JSON.stringify(payload), {
        method: "post",
        action: path.to.issueTrackedEntity,
        encType: "application/json"
      });
    }
  }

  const handleSubmitBatch = useCallback(() => {
    if (issueBlocked) return;
    if (!batchId && !parentId) {
      toast.error("Parent tracking ID is required for batch tracked items.");
      return;
    }

    // Either material.id or (operationId + selectedItemId) must be provided
    if (!material?.id && !selectedItemId) {
      toast.error("Please select an item to issue.");
      return;
    }

    let hasErrors = false;
    const newErrors: Record<number, string> = {};

    issueBatchNumbers.forEach((bn) => {
      const error = validateBatchNumber(bn.id, bn.quantity, bn.index);
      if (error) {
        newErrors[bn.index] = error;
        hasErrors = true;
      }
    });

    setBatchErrors(newErrors);

    if (!hasErrors) {
      const overrideFields =
        hasExpiredSelection && expiryOverrideReason.trim().length > 0
          ? {
              overrideExpired: true,
              overrideReason: expiryOverrideReason.trim()
            }
          : {};
      // Per-unit/per-step attribution context (assembly view only).
      const contextFields = {
        ...(jobOperationStepId ? { jobOperationStepId } : {}),
        ...(unitNumber !== undefined ? { unitNumber } : {})
      };
      const payload = batchId
        ? {
            batchId,
            itemId: material?.itemId ?? selectedItemId,
            children: issueBatchNumbers.map((bn) => ({
              trackedEntityId: bn.id,
              quantity: bn.quantity
            })),
            ...overrideFields
          }
        : material?.id
          ? {
              materialId: material.id,
              jobOperationId: operationId,
              parentTrackedEntityId: parentId,
              children: issueBatchNumbers.map((bn) => ({
                trackedEntityId: bn.id,
                quantity: bn.quantity
              })),
              ...contextFields,
              ...overrideFields,
              ...(overIssueRefusal ? { allowOverIssue: true } : {})
            }
          : {
              jobOperationId: operationId,
              itemId: selectedItemId,
              parentTrackedEntityId: parentId,
              children: issueBatchNumbers.map((bn) => ({
                trackedEntityId: bn.id,
                quantity: bn.quantity
              })),
              ...contextFields,
              ...overrideFields
            };

      fetcher.submit(JSON.stringify(payload), {
        method: "post",
        action: path.to.issueTrackedEntity,
        encType: "application/json"
      });
    }
  }, [
    issueBlocked,
    issueBatchNumbers,
    validateBatchNumber,
    batchId,
    parentId,
    material?.id,
    material?.itemId,
    operationId,
    selectedItemId,
    fetcher,
    hasExpiredSelection,
    expiryOverrideReason,
    jobOperationStepId,
    unitNumber,
    overIssueRefusal
  ]);

  const handleUnconsumeSerial = useCallback(() => {
    if (selectedTrackedInputs.length === 0) {
      toast.error("Please select at least one item to unconsume");
      return;
    }

    if (!material?.id || !parentId) {
      toast.error("Material and parent ID are required to unconsume");
      return;
    }

    const payload = {
      materialId: material.id,
      parentTrackedEntityId: parentId,
      pairingId: trackedInputs.find(
        (input) => selectedTrackedInputs.includes(input.id) && input.pairingId
      )?.pairingId,
      children: selectedTrackedInputs.map((id) => ({
        trackedEntityId: id,
        quantity: 1
      }))
    };

    unconsumeFetcher.submit(JSON.stringify(payload), {
      method: "post",
      action: path.to.unconsume,
      encType: "application/json"
    });
  }, [
    selectedTrackedInputs,
    trackedInputs,
    material?.id,
    parentId,
    unconsumeFetcher
  ]);

  const handleUnconsumeBatch = useCallback(() => {
    const selectedBatches = unconsumedBatches.filter((batch) => batch.id);
    if (selectedBatches.length === 0) {
      toast.error("Please select at least one batch to unconsume");
      return;
    }

    if (!material?.id || !parentId) {
      toast.error("Material and parent ID are required to unconsume");
      return;
    }

    const payload = {
      materialId: material.id,
      parentTrackedEntityId: parentId,
      children: selectedBatches.map((batch) => ({
        trackedEntityId: batch.id,
        quantity:
          trackedInputs.find((input) => input.id === batch.id)?.quantity ?? 0
      }))
    };

    unconsumeFetcher.submit(JSON.stringify(payload), {
      method: "post",
      action: path.to.unconsume,
      encType: "application/json"
    });
  }, [
    unconsumedBatches,
    material?.id,
    parentId,
    trackedInputs,
    unconsumeFetcher
  ]);

  // Handle fetcher responses
  const processedFetcherData = useRef<typeof fetcher.data | null>(null);

  useEffect(() => {
    if (
      fetcher.state === "idle" &&
      fetcher.data &&
      fetcher.data !== processedFetcherData.current
    ) {
      processedFetcherData.current = fetcher.data;

      if (fetcher.data.success) {
        const warning = (fetcher.data as { warning?: string }).warning;
        if (warning) toast.warning(warning);
        if (
          fetcher.data.splitEntities &&
          fetcher.data.splitEntities.length > 0
        ) {
          // A partial issue split the lot: the consumed portion departed as a
          // new child entity and the surviving lineside lot kept its id (and
          // its label). A one-line confirmation replaces the old full-screen
          // split ceremony — nothing to print, nothing to act on.
          for (const split of fetcher.data.splitEntities) {
            const lotLabel =
              split.readableId ||
              getItemReadableId(items, material?.itemId) ||
              "batch";
            const issuedQuantity = numberFormatter.format(split.quantity);
            const remainingQuantity =
              split.remainingQuantity !== undefined
                ? numberFormatter.format(split.remainingQuantity)
                : null;
            toast.success(
              remainingQuantity !== null
                ? t`Issued ${issuedQuantity} of ${lotLabel} — ${remainingQuantity} remains`
                : t`Issued ${issuedQuantity} of ${lotLabel}`
            );
          }
          onClose();
        } else {
          onClose();
          if (fetcher.data.message) {
            toast.success(fetcher.data.message);
          }
        }
      } else if (fetcher.data.message && !fetcher.data.overIssue) {
        toast.error(fetcher.data.message);
      }
    }
  }, [
    fetcher.state,
    fetcher.data,
    onClose,
    items,
    material?.itemId,
    numberFormatter,
    t
  ]);

  useEffect(() => {
    if (unconsumeFetcher.data?.success) {
      onClose();
      if (unconsumeFetcher.data.message) {
        toast.success(unconsumeFetcher.data.message);
      }
    } else if (unconsumeFetcher.data?.message) {
      toast.error(unconsumeFetcher.data.message);
    }
  }, [unconsumeFetcher.data, onClose]);

  const processedInventoryData = useRef<typeof inventoryFetcher.data | null>(
    null
  );

  useEffect(() => {
    const result = inventoryFetcher.data;
    if (
      inventoryFetcher.state !== "idle" ||
      !result ||
      result === processedInventoryData.current
    ) {
      return;
    }
    processedInventoryData.current = result;

    if (result.success) {
      onClose();
    } else if (result.violations?.length) {
      for (const violation of result.violations) {
        const ruleName = result.ruleNames?.[violation.ruleId];
        toast.error(
          ruleName ? `${ruleName}: ${violation.message}` : violation.message
        );
      }
    } else if (result.message) {
      toast.error(result.message);
    }
  }, [inventoryFetcher.state, inventoryFetcher.data, onClose]);

  // Determine what to render based on state
  const showItemSelector = !material?.itemId;
  const showContent = material?.itemId || itemDetails;

  const hasTrackedInputs = trackedInputs.length > 0;

  // Scrapping a tracked entity is attributed to a job material: the scrap
  // action requires a materialId, and it relieves that material's WIP /
  // reopens its requirement. The generic "Issue Material" button opens this
  // modal with no material, so there is nothing to scrap against — and building
  // the scrap URL with an empty materialId 404s (generatePath collapses the
  // empty segment to `/x/entity/:id/scrap`, which matches no route). Only offer
  // the Scrap tab when a material is in context.
  const canScrap = !!material?.id;

  // The tracked (Serial/Batch) tabs are: Scan + Select, plus Scrap when there's
  // a material, plus Unconsume when there are consumed inputs. Compute the grid
  // column count from what's actually rendered so the triggers stay evenly
  // spaced (Tailwind needs the literal class name).
  const trackedTabCount = 2 + (canScrap ? 1 : 0) + (hasTrackedInputs ? 1 : 0);
  const trackedTabsListClass = cn(
    "grid w-full mb-4",
    trackedTabCount === 2 && "grid-cols-2",
    trackedTabCount === 3 && "grid-cols-3",
    trackedTabCount === 4 && "grid-cols-4"
  );

  const headerItem = items.find(
    (item) => item.id === (material?.itemId ?? selectedItemId)
  );

  return (
    <>
      <ModalHeader>
        <HStack spacing={3}>
          {headerItem && (
            <div className="shrink-0">
              <ItemThumbnail
                size="xl"
                thumbnailPath={headerItem.thumbnailPath}
                type={(headerItem.type as "Part") ?? "Part"}
              />
            </div>
          )}
          <div className="min-w-0">
            <ModalTitle>
              {material?.description ??
                headerItem?.name ??
                getItemReadableId(items, selectedItemId) ??
                "Issue Material"}
            </ModalTitle>
            <ModalDescription>
              {headerItem?.readableIdWithRevision ??
                "Select an item and specify the quantity to issue"}
            </ModalDescription>
            {material && (
              <div className="mt-1">
                <ShortStockBadge material={material} />
              </div>
            )}
          </div>
        </HStack>
      </ModalHeader>

      {trackingType === "Inventory" ||
      trackingType === "Non-Inventory" ||
      trackingType === null ? (
        // Untracked item (Inventory or Non-Inventory, e.g. consumables and
        // services) - use ValidatedForm; the issue posting skips the
        // itemLedger for Non-Inventory items but still posts the WIP cost
        <ValidatedForm
          key={inventoryMode}
          method="post"
          action={path.to.issue}
          validator={issueValidator}
          defaultValues={{
            materialId: material?.id ?? "",
            jobOperationId: operationId,
            itemId: selectedItemId,
            // Default to the remaining qty (or one unit's worth in the
            // assembly view's one-at-a-time flow), but never submit
            // zero/negative — that's how this modal ends up posting an
            // invalid form and the server bouncing it silently when a
            // material has been fully issued already.
            quantity:
              inventoryMode === "unissue"
                ? issuedQuantity
                : Math.max(
                    1,
                    issuePerUnit
                      ? (material?.quantity ?? material?.estimatedQuantity ?? 1)
                      : (material?.estimatedQuantity ?? 0) - issuedQuantity
                  ),
            adjustmentType:
              inventoryMode === "unissue"
                ? "Positive Adjmt."
                : "Negative Adjmt."
          }}
          fetcher={inventoryFetcher}
        >
          <ModalBody>
            <Hidden name="jobOperationId" />
            <Hidden name="materialId" />
            {/* Scope an unplanned part (no materialId) to the step it's
                    issued on so the assembly view shows it on that step. */}
            {!material?.id && jobOperationStepId && (
              <Hidden name="jobOperationStepId" value={jobOperationStepId} />
            )}
            {material?.id && <Hidden name="adjustmentType" />}
            <div className="flex flex-col gap-4">
              {canUnissue && (
                <div
                  role="group"
                  aria-label={t`Inventory action`}
                  className="flex gap-2"
                >
                  <Button
                    type="button"
                    variant={
                      inventoryMode === "issue" ? "primary" : "secondary"
                    }
                    onClick={() => setInventoryMode("issue")}
                  >
                    {t`Issue`}
                  </Button>
                  <Button
                    type="button"
                    variant={
                      inventoryMode === "unissue" ? "primary" : "secondary"
                    }
                    onClick={() => setInventoryMode("unissue")}
                  >
                    {t`Unissue`}
                  </Button>
                </div>
              )}
              {showItemSelector && (
                <div>
                  <label className="block text-sm font-medium mb-1">Item</label>
                  <ComboboxBase
                    aria-label={t`Item`}
                    placeholder="Select an item..."
                    value={selectedItemId}
                    onChange={(value) => {
                      handleItemChange(value);
                    }}
                    options={itemOptions}
                  />
                  <input type="hidden" name="itemId" value={selectedItemId} />
                </div>
              )}
              {material?.id && <Hidden name="itemId" value={selectedItemId} />}

              {isLoadingItem && (
                <div className="text-sm text-muted-foreground">
                  Loading item details...
                </div>
              )}

              {showContent &&
                (trackingType === "Inventory" ||
                  trackingType === "Non-Inventory") && (
                  <>
                    {!material?.id && (
                      <div>
                        <label className="block text-sm font-medium mb-1">
                          Adjustment Type
                        </label>
                        <Select
                          name="adjustmentType"
                          defaultValue="Negative Adjmt."
                        >
                          <SelectTrigger aria-label={t`Adjustment Type`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="Positive Adjmt.">
                              Add to Inventory
                            </SelectItem>
                            <SelectItem value="Negative Adjmt.">
                              Pull from Inventory
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    {/*
                        Use the form-aware `<Number>` (FormNumberInput) so
                        `name="quantity"` lands on react-aria's NumberField
                        and a hidden form input is rendered with the numeric
                        value. The previous inline NumberField put `name` on
                        NumberInput (the display slot), which react-aria
                        ignores — the form submitted with no `quantity` key,
                        the server's zod schema rejected it, and the action
                        returned a 400 the modal silently swallowed.
                      */}
                    <FormNumberInput
                      name="quantity"
                      label="Quantity"
                      minValue={INPUT_STEP.quantity}
                      maxValue={
                        inventoryMode === "unissue" ? issuedQuantity : undefined
                      }
                    />
                    {trackingType === "Inventory" &&
                      inventoryMode === "issue" && (
                        <div className="text-sm text-muted-foreground">
                          <span className="font-medium">{t`Stock at:`} </span>
                          {inventoryBins.data?.data.length
                            ? inventoryBins.data.data
                                .map(
                                  (bin) =>
                                    `${bin.storageUnitName ?? t`Location not known`} (${bin.quantity})`
                                )
                                .join(", ")
                            : t`Location not known`}
                        </div>
                      )}
                  </>
                )}
              {issueBlocked && inventoryMode === "issue" && (
                <Alert variant="warning">
                  <AlertTitle>
                    {parentOnHold
                      ? t`This unit is on hold`
                      : t`This unit is complete here`}
                  </AlertTitle>
                  <AlertDescription>
                    {t`Pick an open unit to issue parts.`}
                  </AlertDescription>
                </Alert>
              )}
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" size="lg" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="lg"
              isLoading={inventoryFetcher.state !== "idle"}
              isDisabled={
                (issueBlocked && inventoryMode === "issue") ||
                inventoryFetcher.state !== "idle" ||
                !selectedItemId ||
                isLoadingItem
              }
            >
              {inventoryMode === "unissue" ? t`Unissue` : t`Issue`}
            </Button>
          </ModalFooter>
        </ValidatedForm>
      ) : (
        // Tracked items (Serial or Batch)
        <>
          <ModalBody>
            <div className="flex flex-col gap-4">
              {showItemSelector && (
                <div>
                  <label className="block text-sm font-medium mb-1">Item</label>
                  <ComboboxBase
                    aria-label={t`Item`}
                    placeholder="Select an item..."
                    value={selectedItemId}
                    onChange={handleItemChange}
                    options={itemOptions}
                  />
                </div>
              )}

              {isLoadingItem && (
                <div className="text-sm text-muted-foreground">
                  Loading item details...
                </div>
              )}

              {showContent && trackingType === "Serial" && (
                <Tabs value={activeTab} onValueChange={changeTab}>
                  <TabsList className={trackedTabsListClass}>
                    <TabsTrigger value="scan">
                      <LuQrCode className="mr-2" />
                      Scan
                    </TabsTrigger>
                    <TabsTrigger value="select">
                      <LuList className="mr-2" />
                      Select
                    </TabsTrigger>
                    {canScrap && (
                      <TabsTrigger value="scrap">
                        <LuTrash2 className="mr-2" />
                        Scrap
                      </TabsTrigger>
                    )}
                    {hasTrackedInputs && (
                      <TabsTrigger value="unconsume">
                        <LuUndo2 className="mr-2" />
                        Unconsume
                      </TabsTrigger>
                    )}
                  </TabsList>

                  {canScrap && (
                    <TabsContent value="scrap">
                      <ScrapTab
                        entities={scrappableEntities}
                        onScrap={(entity) => {
                          setScrapEntityTarget({
                            id: entity.id,
                            readableId: entity.readableId,
                            pairingId: trackedInputs.find(
                              (input) => input.id === entity.id
                            )?.pairingId
                          });
                          setIsScrapEntityOpen(true);
                          setScrapEntityKey((key) => key + 1);
                        }}
                      />
                    </TabsContent>
                  )}

                  <TabsContent value="scan">
                    <div className="flex flex-col gap-4">
                      {loadingSerialStock && (
                        <span role="status">{t`Loading...`}</span>
                      )}
                      {scanRows.map((sn, index) => (
                        <div
                          key={`${index}-serial-scan`}
                          className="flex flex-col gap-1"
                        >
                          <div className="flex items-center gap-2">
                            <div className="flex-1">
                              <InputGroup>
                                <Input
                                  autoFocus={index === 0}
                                  placeholder={`Serial Number ${index + 1}`}
                                  aria-label={t`Serial number ${index + 1}`}
                                  value={sn.id}
                                  onChange={(e) => {
                                    const newSerialNumbers = [
                                      ...selectedSerialNumbers
                                    ];
                                    newSerialNumbers[index] = observeSerial(
                                      index,
                                      e.target.value,
                                      !!serialNumbers?.pairingDestination
                                    );
                                    setSelectedSerialNumbers(newSerialNumbers);
                                  }}
                                  onKeyDown={(e) => {
                                    // An identity-only pairing scan still needs the
                                    // operator to confirm the printed serial below.
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      if (!overIssueRefusal)
                                        handleSubmitSerial("scan");
                                    }
                                  }}
                                  onBlur={() => {
                                    const newValue = sn.observedId ?? sn.id;
                                    const error = validateSerialNumber(
                                      newValue,
                                      index
                                    );
                                    setSerialErrors((prev) => {
                                      const newErrors = { ...prev };
                                      if (error) {
                                        newErrors[index] = error;
                                      } else {
                                        delete newErrors[index];
                                      }
                                      return newErrors;
                                    });
                                    if (!error) {
                                      updateSerialNumber({
                                        ...sn,
                                        index,
                                        id: newValue
                                      });
                                    } else {
                                      const newSerialNumbers = [
                                        ...selectedSerialNumbers
                                      ];
                                      newSerialNumbers[index] = {
                                        index,
                                        id: ""
                                      };
                                      setSelectedSerialNumbers(
                                        newSerialNumbers
                                      );
                                    }
                                  }}
                                  className={cn(
                                    serialErrors[index] && "border-destructive"
                                  )}
                                />
                                <InputRightElement className="pl-2">
                                  {!serialErrors[index] && sn.id ? (
                                    <LuCheck className="text-emerald-500" />
                                  ) : (
                                    <LuQrCode />
                                  )}
                                </InputRightElement>
                              </InputGroup>
                            </div>
                            {index > 0 && (
                              <IconButton
                                aria-label="Remove Serial Number"
                                icon={<LuX />}
                                variant="ghost"
                                onClick={() => removeSerialNumber(index)}
                                className="flex-shrink-0"
                              />
                            )}
                          </div>
                          {serialErrors[index] && (
                            <span
                              role="alert"
                              className="text-xs text-destructive"
                            >
                              {serialErrors[index]}
                            </span>
                          )}
                        </div>
                      ))}
                      <div>
                        <Button
                          type="button"
                          variant="secondary"
                          leftIcon={<LuCirclePlus />}
                          onClick={addSerialNumber}
                        >
                          Add
                        </Button>
                      </div>
                    </div>
                  </TabsContent>

                  <TabsContent value="select">
                    <div className="flex flex-col gap-4">
                      {selectedSerialNumbers.map((sn, index) => (
                        <div
                          key={`${index}-serial-select`}
                          className="flex flex-col gap-1"
                        >
                          <div className="flex items-center gap-2">
                            <div className="flex-1">
                              <ComboboxBase
                                placeholder={`Select Serial Number ${index + 1}`}
                                aria-label={t`Serial number ${index + 1}`}
                                value={sn.id}
                                onChange={(value) => {
                                  const newSerialNumbers = [
                                    ...selectedSerialNumbers
                                  ];
                                  newSerialNumbers[index] = observeSerial(
                                    index,
                                    value
                                  );
                                  setSelectedSerialNumbers(newSerialNumbers);
                                  const error = validateSerialNumber(
                                    value,
                                    index
                                  );
                                  setSerialErrors((prev) => {
                                    const newErrors = { ...prev };
                                    if (error) {
                                      newErrors[index] = error;
                                    } else {
                                      delete newErrors[index];
                                    }
                                    return newErrors;
                                  });
                                }}
                                options={serialOptions}
                              />
                            </div>
                            {index > 0 && (
                              <IconButton
                                aria-label="Remove Serial Number"
                                icon={<LuX />}
                                variant="ghost"
                                onClick={() => removeSerialNumber(index)}
                                className="flex-shrink-0"
                              />
                            )}
                          </div>
                          {serialErrors[index] && (
                            <span
                              role="alert"
                              className="text-xs text-destructive"
                            >
                              {serialErrors[index]}
                            </span>
                          )}
                        </div>
                      ))}
                      <div>
                        <Button
                          type="button"
                          variant="secondary"
                          leftIcon={<LuCirclePlus />}
                          onClick={addSerialNumber}
                        >
                          Add
                        </Button>
                      </div>
                    </div>
                  </TabsContent>

                  {hasTrackedInputs && (
                    <TabsContent value="unconsume">
                      <div className="flex flex-col gap-4">
                        {trackedInputs.map((input) => (
                          <div
                            key={input.id}
                            className="flex items-center gap-3 p-2 border rounded-md"
                          >
                            <Checkbox
                              id={`unconsume-${input.id}`}
                              checked={selectedTrackedInputs.includes(input.id)}
                              onCheckedChange={() =>
                                toggleTrackedInput(input.id)
                              }
                            />
                            <label
                              htmlFor={`unconsume-${input.id}`}
                              className="flex-1 cursor-pointer"
                            >
                              <div className="font-medium text-sm">
                                {input.id}
                              </div>
                              {input.readableId && (
                                <div className="text-xs text-muted-foreground">
                                  Serial: {input.readableId}
                                </div>
                              )}
                            </label>
                          </div>
                        ))}
                        {trackedInputs.length === 0 && (
                          <Alert variant="warning">
                            <AlertTitle>No consumed materials</AlertTitle>
                            <AlertDescription>
                              There are no consumed materials to unconsume.
                            </AlertDescription>
                          </Alert>
                        )}
                      </div>
                    </TabsContent>
                  )}
                </Tabs>
              )}

              {showContent && trackingType === "Batch" && (
                <Tabs value={activeTab} onValueChange={changeTab}>
                  <TabsList className={trackedTabsListClass}>
                    <TabsTrigger value="scan">
                      <LuQrCode className="mr-2" />
                      Scan
                    </TabsTrigger>
                    <TabsTrigger value="select">
                      <LuList className="mr-2" />
                      Select
                    </TabsTrigger>
                    {canScrap && (
                      <TabsTrigger value="scrap">
                        <LuTrash2 className="mr-2" />
                        Scrap
                      </TabsTrigger>
                    )}
                    {hasTrackedInputs && (
                      <TabsTrigger value="unconsume">
                        <LuUndo2 className="mr-2" />
                        Unconsume
                      </TabsTrigger>
                    )}
                  </TabsList>

                  {canScrap && (
                    <TabsContent value="scrap">
                      <ScrapTab
                        entities={scrappableEntities}
                        onScrap={(entity) => {
                          setScrapEntityTarget({
                            id: entity.id,
                            readableId: entity.readableId,
                            pairingId: trackedInputs.find(
                              (input) => input.id === entity.id
                            )?.pairingId
                          });
                          setIsScrapEntityOpen(true);
                          setScrapEntityKey((key) => key + 1);
                        }}
                      />
                    </TabsContent>
                  )}

                  <TabsContent value="scan">
                    <div className="flex flex-col gap-4">
                      {issueBatchNumbers.map((batch, index) => (
                        <div key={index} className="flex flex-col gap-2">
                          <div className="flex items-center gap-2">
                            <div className="flex-1">
                              <InputGroup>
                                <Input
                                  autoFocus={index === 0}
                                  value={batch.id}
                                  onChange={(e) => {
                                    // A shelf-label scan resolves to its
                                    // allocated lineside child (see
                                    // resolveScannedBatchId).
                                    const newValue = resolveScannedBatchId(
                                      parseTravelerCode(e.target.value) ??
                                        e.target.value
                                    );
                                    const held = batchOptions.find(
                                      (o) => o.value === newValue
                                    )?.availableQuantity;
                                    updateBatchNumber({
                                      ...batch,
                                      id: newValue,
                                      quantity:
                                        held === undefined
                                          ? batch.quantity
                                          : Math.min(batch.quantity, held)
                                    });
                                  }}
                                  onKeyDown={(e) => {
                                    // Barcode scanners emit the code then an
                                    // Enter keystroke — submit the issue on
                                    // Enter, same as clicking Issue.
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      if (!overIssueRefusal)
                                        handleSubmitBatch();
                                    }
                                  }}
                                  onBlur={(e) => {
                                    validateBatchInput(
                                      resolveScannedBatchId(e.target.value),
                                      index
                                    );
                                  }}
                                  placeholder="Scan batch number"
                                  aria-label={t`Batch number ${index + 1}`}
                                />
                                <InputRightElement className="pl-2">
                                  {!batchErrors[index] && batch.id ? (
                                    <LuCheck className="text-emerald-500" />
                                  ) : (
                                    <LuQrCode />
                                  )}
                                </InputRightElement>
                              </InputGroup>
                            </div>
                            <div className="w-24">
                              <NumberField
                                id={`quantity-${index}`}
                                aria-label={t`Quantity ${index + 1}`}
                                value={batch.quantity}
                                formatOptions={INPUT_FORMAT.quantity}
                                onChange={(value) =>
                                  updateBatchNumber({
                                    ...batch,
                                    quantity: value
                                  })
                                }
                                minValue={INPUT_STEP.quantity}
                                maxValue={
                                  batchOptions.find((o) => o.value === batch.id)
                                    ?.availableQuantity ?? 999999
                                }
                              >
                                <NumberInputGroup className="relative">
                                  <NumberInput />
                                  <NumberInputStepper>
                                    <NumberIncrementStepper>
                                      <LuChevronUp size="1em" strokeWidth="3" />
                                    </NumberIncrementStepper>
                                    <NumberDecrementStepper>
                                      <LuChevronDown
                                        size="1em"
                                        strokeWidth="3"
                                      />
                                    </NumberDecrementStepper>
                                  </NumberInputStepper>
                                </NumberInputGroup>
                              </NumberField>
                            </div>
                            {index > 0 && (
                              <IconButton
                                aria-label="Remove Batch Number"
                                icon={<LuX />}
                                variant="ghost"
                                onClick={() => removeBatchNumber(index)}
                              />
                            )}
                          </div>
                          {batchErrors[index] && (
                            <span
                              role="alert"
                              className="text-xs text-destructive"
                            >
                              {batchErrors[index]}
                            </span>
                          )}
                        </div>
                      ))}
                      <div>
                        <Button
                          type="button"
                          variant="secondary"
                          leftIcon={<LuCirclePlus />}
                          onClick={addBatchNumber}
                          isDisabled={
                            batchOptions.length <= issueBatchNumbers.length
                          }
                        >
                          Add
                        </Button>
                      </div>
                    </div>
                  </TabsContent>

                  <TabsContent value="select">
                    <div className="flex flex-col gap-4">
                      {issueBatchNumbers.map((batch, index) => (
                        <div key={index} className="flex flex-col gap-2">
                          <div className="flex items-center gap-2">
                            <div className="flex-1">
                              <ComboboxBase
                                value={batch.id}
                                onChange={(value) => {
                                  updateBatchNumber({
                                    ...batch,
                                    id: value
                                  });
                                  validateBatchInput(value, index);
                                }}
                                options={batchOptions}
                                placeholder="Select batch number"
                                aria-label={t`Batch number ${index + 1}`}
                              />
                            </div>
                            <div className="w-24">
                              <NumberField
                                aria-label={t`Quantity ${index + 1}`}
                                value={batch.quantity}
                                formatOptions={INPUT_FORMAT.quantity}
                                onChange={(value) =>
                                  updateBatchNumber({
                                    ...batch,
                                    quantity: value
                                  })
                                }
                                minValue={INPUT_STEP.quantity}
                                maxValue={
                                  batchOptions.find((o) => o.value === batch.id)
                                    ?.availableQuantity ?? 999999
                                }
                              >
                                <NumberInputGroup className="relative">
                                  <NumberInput />
                                  <NumberInputStepper>
                                    <NumberIncrementStepper>
                                      <LuChevronUp size="1em" strokeWidth="3" />
                                    </NumberIncrementStepper>
                                    <NumberDecrementStepper>
                                      <LuChevronDown
                                        size="1em"
                                        strokeWidth="3"
                                      />
                                    </NumberDecrementStepper>
                                  </NumberInputStepper>
                                </NumberInputGroup>
                              </NumberField>
                            </div>
                            {index > 0 && (
                              <IconButton
                                aria-label="Remove Batch Number"
                                icon={<LuX />}
                                variant="ghost"
                                onClick={() => removeBatchNumber(index)}
                              />
                            )}
                          </div>
                          {batchErrors[index] && (
                            <span
                              role="alert"
                              className="text-xs text-destructive"
                            >
                              {batchErrors[index]}
                            </span>
                          )}
                        </div>
                      ))}
                      <div>
                        <Button
                          type="button"
                          variant="secondary"
                          leftIcon={<LuCirclePlus />}
                          onClick={addBatchNumber}
                          isDisabled={
                            batchOptions.length <= issueBatchNumbers.length
                          }
                        >
                          Add Batch
                        </Button>
                      </div>
                    </div>
                  </TabsContent>

                  {hasTrackedInputs && (
                    <TabsContent value="unconsume">
                      <div className="flex flex-col gap-4">
                        {unconsumedBatches.map((batch, index) => (
                          <div key={index} className="flex gap-2">
                            <div className="flex-1">
                              <ComboboxBase
                                value={batch.id}
                                onChange={(value) =>
                                  updateUnconsumedBatch({
                                    index,
                                    id: value
                                  })
                                }
                                options={unconsumeOptions.filter(
                                  (option) =>
                                    !unconsumedBatches.some(
                                      (b, i) =>
                                        b.id === option.value && i !== index
                                    )
                                )}
                                placeholder="Select batch to unconsume"
                                aria-label={t`Batch to unconsume ${index + 1}`}
                              />
                            </div>
                            {batch.id && (
                              <div className="w-24">
                                <Input
                                  isReadOnly
                                  aria-label={t`Quantity ${index + 1}`}
                                  value={
                                    trackedInputs
                                      .find((input) => input.id === batch.id)
                                      ?.quantity.toString() ?? "0"
                                  }
                                />
                              </div>
                            )}
                            {index > 0 && (
                              <IconButton
                                aria-label="Remove Batch"
                                icon={<LuX />}
                                variant="ghost"
                                onClick={() => removeUnconsumedBatch(index)}
                                className="flex-shrink-0"
                              />
                            )}
                          </div>
                        ))}
                        <div>
                          <Button
                            type="button"
                            variant="secondary"
                            leftIcon={<LuCirclePlus />}
                            onClick={addUnconsumedBatch}
                            isDisabled={
                              unconsumedBatches.length >= trackedInputs.length
                            }
                          >
                            Add Batch
                          </Button>
                        </div>
                        <div className="h-8" />
                      </div>
                    </TabsContent>
                  )}
                </Tabs>
              )}
              {hasExpiredSelection && activeTab !== "unconsume" && (
                <Alert
                  variant={
                    expiredEntityPolicy === "Warn" ? "warning" : "destructive"
                  }
                >
                  <AlertTitle>
                    {expiredEntityPolicy === "Warn"
                      ? "Expired stock selected"
                      : "Override required"}
                  </AlertTitle>
                  <AlertDescription>
                    <div className="flex flex-col gap-2">
                      <p>
                        {expiredSerialIds.length + expiredBatchIds.length} of
                        the selected{" "}
                        {trackingType === "Serial" ? "serials" : "batches"} are
                        past their expiration date.
                        {expiredEntityPolicy === "Warn"
                          ? " The issue will go through with a warning."
                          : " Enter a reason below to record the override."}
                      </p>
                      {expiredEntityPolicy === "BlockWithOverride" && (
                        <textarea
                          className="border rounded-md p-2 text-sm bg-background"
                          placeholder="Reason for issuing expired stock"
                          aria-label={t`Reason for issuing expired stock`}
                          value={expiryOverrideReason}
                          onChange={(e) =>
                            setExpiryOverrideReason(e.target.value)
                          }
                          rows={2}
                        />
                      )}
                    </div>
                  </AlertDescription>
                </Alert>
              )}
              {issueBlocked && activeTab !== "unconsume" && (
                <Alert variant="warning">
                  <AlertTitle>
                    {parentOnHold
                      ? t`This unit is on hold`
                      : t`This unit is complete here`}
                  </AlertTitle>
                  <AlertDescription>
                    {t`Pick an open unit to issue parts. Parts already in this unit can still be unconsumed.`}
                  </AlertDescription>
                </Alert>
              )}
              {needsSerialConfirmation &&
                serialNumbers?.pairingDestination &&
                activeTab !== "unconsume" && (
                  <Alert>
                    <AlertTitle>{t`Serial number`}</AlertTitle>
                    <AlertDescription>
                      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                        <dt>{t`Scanned`}</dt>
                        <dd>
                          {pendingSerials.map((sn) => (
                            <div key={sn.index}>
                              {displaySerial(sn.confirmSerial)} · {sn.id}
                            </div>
                          ))}
                        </dd>
                        <dt>{t`Job`}</dt>
                        <dd>{serialNumbers.pairingDestination.job}</dd>
                        <dt>{t`Operation`}</dt>
                        <dd>{serialNumbers.pairingDestination.operation}</dd>
                        <dt>{t`Unit`}</dt>
                        <dd>{parentId}</dd>
                      </dl>
                    </AlertDescription>
                  </Alert>
                )}
              {overIssueRefusal && activeTab !== "unconsume" && (
                <Alert variant="warning">
                  <AlertTitle>{overIssueRefusal}</AlertTitle>
                  <AlertDescription>
                    Nothing was issued. Issue more only to replace a part.
                  </AlertDescription>
                </Alert>
              )}
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" size="lg" onClick={onClose}>
              Cancel
            </Button>
            {activeTab === "unconsume" ? (
              <Button
                variant="destructive"
                size="lg"
                onClick={
                  trackingType === "Serial"
                    ? handleUnconsumeSerial
                    : handleUnconsumeBatch
                }
                isLoading={unconsumeFetcher.state !== "idle"}
                isDisabled={
                  unconsumeFetcher.state !== "idle" ||
                  (trackingType === "Serial"
                    ? selectedTrackedInputs.length === 0
                    : !unconsumedBatches.some((batch) => batch.id))
                }
              >
                Unconsume
              </Button>
            ) : (
              <Button
                variant="primary"
                size="lg"
                onClick={
                  trackingType === "Serial"
                    ? () => handleSubmitSerial("confirm")
                    : handleSubmitBatch
                }
                isLoading={fetcher.state !== "idle"}
                isDisabled={
                  issueBlocked ||
                  (trackingType === "Serial" &&
                    (loadingSerialStock ||
                      (needsSerialConfirmation &&
                        !serialNumbers?.pairingDestination))) ||
                  fetcher.state !== "idle" ||
                  !selectedItemId ||
                  isLoadingItem
                }
              >
                {needsSerialConfirmation
                  ? t`Issue ${partName}`
                  : overIssueRefusal
                    ? "Issue anyway"
                    : "Issue"}
              </Button>
            )}
          </ModalFooter>
        </>
      )}
      {scrapEntityTarget && (
        <ScrapEntityModal
          key={scrapEntityKey}
          open={isScrapEntityOpen}
          materialId={material?.id ?? ""}
          trackedEntityId={scrapEntityTarget.id}
          readableId={scrapEntityTarget.readableId}
          parentId={parentId}
          operationId={operationId}
          isMakeToOrder={material?.methodType === "Make to Order"}
          pairingId={scrapEntityTarget.pairingId}
          onClose={() => setIsScrapEntityOpen(false)}
        />
      )}
    </>
  );
}

function useSerialNumbers(itemId: string | undefined, operationId: string) {
  const serialNumbersFetcher = useLoaderQuery<
    Awaited<ReturnType<typeof getIssueLotsForItem>>
  >(itemId ? path.to.api.serialNumbers(itemId, operationId) : null);

  return serialNumbersFetcher;
}

// Hook for fetching batch numbers
function useBatchNumbers(itemId: string | undefined, operationId: string) {
  const batchNumbersFetcher = useLoaderQuery<
    Awaited<ReturnType<typeof getIssueLotsForItem>>
  >(itemId ? path.to.api.batchNumbers(itemId, operationId) : null);

  return { data: batchNumbersFetcher.data };
}

// Hook for the on-the-fly picking-list-style allocation suggestion.
// Loads only when args are provided (tracked item, no picking allocation).
function useSuggestedAllocation(args?: {
  itemId: string;
  locationId: string;
  quantity: number;
  operationId?: string;
}) {
  const fetcher = useFetcher<{ data: SuggestedAllocationLot[]; error: null }>();
  const key =
    args && args.itemId && args.locationId && args.quantity > 0
      ? `${args.itemId}:${args.locationId}:${args.quantity}:${args.operationId ?? ""}`
      : undefined;

  useEffect(() => {
    if (args && key) {
      fetcher.load(
        path.to.api.suggestedAllocation(
          args.itemId,
          args.locationId,
          args.quantity,
          args.operationId
        )
      );
    }
    // oxlint-disable-next-line react/exhaustive-deps -- keyed on args identity
  }, [key]);

  return { data: fetcher.data?.data ?? [] };
}

// Hook for the lots a picking list already picked for this job material. Loads
// only when a picking allocation exists (jobMaterialId provided).
function usePickedAllocation(jobMaterialId?: string) {
  const fetcher = useFetcher<{ data: SuggestedAllocationLot[]; error: null }>();

  useEffect(() => {
    if (jobMaterialId) {
      fetcher.load(path.to.api.pickedAllocation(jobMaterialId));
    }
    // oxlint-disable-next-line react/exhaustive-deps -- keyed on jobMaterialId
  }, [jobMaterialId]);

  return {
    data: fetcher.data?.data ?? [],
    // Has the request come back? An empty result only means "nothing picked"
    // once this is true — before that it's still loading. Guards the seed from
    // falling back to the suggestion before the picked lots have arrived.
    resolved: fetcher.state === "idle" && fetcher.data !== undefined
  };
}
