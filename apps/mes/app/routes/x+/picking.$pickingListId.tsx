// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { PrintButton } from "@carbon/printing/ui";
import type {
  TrackedEntityOption,
  TrackedEntityPickOrder,
  TrackedEntitySelection
} from "@carbon/react";
import {
  Badge,
  BarProgress,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Heading,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  SidebarTrigger,
  Skeleton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  TrackedEntityPicker,
  toast,
  useDisclosure,
  useViewport,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  type ComponentProps,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  LuCheck,
  LuChevronDown,
  LuCirclePlus,
  LuPlay,
  LuQrCode,
  LuTriangleAlert,
  LuUndo2
} from "react-icons/lu";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { Await, useFetcher, useLoaderData } from "react-router";
import { Enumerable } from "#/components/Enumerable";
import ItemThumbnail from "#/components/ItemThumbnail";
import { MesAppBar } from "#/components/MesAppBar";
import { useMesBottomBar } from "#/components/MesBottomBar";
import { PickingListStatus } from "#/components/PickingListStatus";
import { PickScanSheet } from "#/components/PickScan/PickScanSheet";
import { usePickScan } from "#/components/PickScan/usePickScan";
import { ShortPickModal } from "#/components/ShortPickModal";
import type { PickingListRecommendation } from "#/services/inventory.service";
import { getPickingListRecommendations } from "#/services/inventory.service";
import { isPickingListLocked } from "#/services/models";
import type { UnresolvedPickingListLine } from "#/services/picking.service";
import { getPickingListForExecution } from "#/services/picking.service";
import type { LiveStorageUnit } from "#/services/types";
import { useItems } from "#/stores";
import type { Handle } from "#/utils/handle";
import { recordMeta } from "#/utils/meta";
import { path } from "#/utils/path";

export const handle: Handle = {
  realtime: [
    { table: "pickingList", column: "id", param: "pickingListId" },
    {
      table: "pickingListLine",
      column: "pickingListId",
      param: "pickingListId"
    },
    {
      table: "itemLedger",
      filter: ({ data }) => {
        const itemIds = [
          ...new Set(
            (data?.pickingList?.lines ?? [])
              .map((line: { itemId?: string | null }) => line.itemId)
              .filter((id: string | null | undefined): id is string => !!id)
          )
        ];
        return itemIds.length ? `itemId=in.(${itemIds.join(",")})` : false;
      }
    }
  ]
};

const itemIdOrder = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base"
});

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.pickingList?.pickingListId, "Picking List");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Mes.Picking.View
  );
  const pickingListId = params.pickingListId!;

  const result = await getPickingListForExecution(
    client,
    pickingListId,
    companyId
  );

  if (result.error || !result.data) {
    throw new Response("Picking list not found", { status: 404 });
  }

  return {
    pickingList: result.data,
    // Deferred (not awaited): recommended serial/batch lots per line, streamed in
    // after the list paints so the at-a-glance subtext never blocks first render.
    recommendations: getPickingListRecommendations(client, pickingListId)
  };
}

type Line = NonNullable<
  Awaited<ReturnType<typeof getPickingListForExecution>>["data"]
>["lines"][number];

// A "kit" is the box a kitter fills for one job operation. Parts must not be
// mixed across operations, so lines are grouped by job operation — the job +
// operation + work center identify the box.
interface Kit {
  key: string;
  jobReadableId: string | null;
  operationName: string | null;
  workCenterName: string | null;
  lines: Line[];
}

type RecommendationsPromise = Promise<
  Record<string, PickingListRecommendation[]>
>;

export default function PickingExecutionRoute() {
  const bottomBarRef = useMesBottomBar();
  const { isPhone } = useViewport();
  const { pickingList, recommendations } = useLoaderData<typeof loader>();

  const lines = pickingList.lines ?? [];
  const isLocked = isPickingListLocked(pickingList.status);

  const kits = useMemo(() => {
    const groups = new Map<string, Kit>();
    for (const line of lines) {
      const key = line.jobOperationId ?? "ungrouped";
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          jobReadableId: (line.job as { jobId?: string } | null)?.jobId ?? null,
          operationName:
            (line.jobOperation as { process?: { name?: string } } | null)
              ?.process?.name ?? null,
          workCenterName:
            (line.jobOperation as { workCenter?: { name?: string } } | null)
              ?.workCenter?.name ?? null,
          lines: []
        });
      }
      groups.get(key)!.lines.push(line);
    }
    for (const kit of groups.values()) {
      kit.lines.sort((a, b) => {
        const aId =
          (a.item as { readableId?: string } | null)?.readableId ?? "";
        const bId =
          (b.item as { readableId?: string } | null)?.readableId ?? "";
        return itemIdOrder.compare(aId, bId) || a.id.localeCompare(b.id);
      });
    }
    return Array.from(groups.values()).sort((a, b) => {
      const job = (a.jobReadableId ?? "").localeCompare(b.jobReadableId ?? "");
      if (job !== 0) return job;
      return (a.operationName ?? "").localeCompare(b.operationName ?? "");
    });
  }, [lines]);

  // Numbered down the list in display order, across kits, so a line number
  // names one line of the whole list. The ERP numbers it the same way.
  const lineNumbers = useMemo(
    () =>
      new Map(
        kits.flatMap((kit) => kit.lines).map((line, i) => [line.id, i + 1])
      ),
    [kits]
  );

  const completedCount = lines.filter((l) => isLineResolved(l)).length;

  // A scanned serial or batch item opens its line's lot picker.
  const trackedPickers = useRef(new Map<string, () => void>());
  const registerPicker = (lineId: string, open: (() => void) | null) => {
    if (open) trackedPickers.current.set(lineId, open);
    else trackedPickers.current.delete(lineId);
  };
  const scan = usePickScan({
    pickingListId: pickingList.id,
    active: !isLocked,
    onTracked: (lineId) => trackedPickers.current.get(lineId)?.()
  });
  const scannedBins = (() => {
    if (scan.sheet?.kind !== "pick") return [];
    const itemId = scan.sheet.result.item.id;
    const byBin = new Map<string, LiveStorageUnit>();
    for (const line of lines) {
      if (line.itemId !== itemId) continue;
      for (const bin of line.liveStorageUnits) byBin.set(bin.id ?? "", bin);
    }
    return [...byBin.values()];
  })();

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <MesAppBar
        title={pickingList.pickingListId}
        subtitle={<Trans>Picking</Trans>}
        back={{ to: path.to.picking }}
      />
      {!isPhone && (
        <header className="sticky top-0 z-10 flex h-[var(--header-height)] shrink-0 items-center justify-between gap-2 border-b bg-card max-md:hidden">
          <div className="flex items-center gap-2 px-2">
            <SidebarTrigger />
            <Heading as="h1" size="h4">
              {pickingList.pickingListId}
            </Heading>
            <PickingListStatus status={pickingList.status} />
          </div>
          <div className="flex items-center gap-3 px-3">
            <span className="text-sm text-muted-foreground tabular-nums whitespace-nowrap">
              {completedCount}/{lines.length} <Trans>lines</Trans>
            </span>
            <PickingListControls
              pickingListId={pickingList.id}
              status={pickingList.status}
              locationId={pickingList.locationId ?? undefined}
            />
          </div>
        </header>
      )}

      <div className="flex-1 min-h-0 w-full overflow-y-auto scrollbar-thin scrollbar-thumb-accent scrollbar-track-transparent p-4 max-md:pb-28">
        <div className="w-full max-w-5xl mx-auto pb-16">
          <VStack spacing={4} className="w-full">
            {!isLocked && (
              <p className="w-full text-center text-sm text-muted-foreground">
                <Trans>Scan any item on the list to pick it.</Trans>
              </p>
            )}
            {kits.map((kit, index) => (
              <PickingKitCard
                key={kit.key}
                kit={kit}
                lineNumbers={lineNumbers}
                status={index === 0 ? pickingList.status : undefined}
                pickingListId={pickingList.id}
                locationId={pickingList.locationId ?? undefined}
                isLocked={isLocked}
                isListCancelled={pickingList.status === "Cancelled"}
                recommendations={recommendations}
                registerPicker={registerPicker}
              />
            ))}
          </VStack>
        </div>
      </div>
      {isPhone && (
        <div
          ref={bottomBarRef}
          data-mes-bottom-bar
          className="fixed inset-x-0 bottom-0 z-20 flex items-center gap-3 border-t border-border bg-card px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden"
        >
          <span className="shrink-0 whitespace-nowrap text-sm text-muted-foreground tabular-nums">
            {completedCount}/{lines.length} <Trans>lines</Trans>
          </span>
          <PickingListControls
            pickingListId={pickingList.id}
            status={pickingList.status}
            locationId={pickingList.locationId ?? undefined}
            size="lg"
            finishVariant="primary"
            className="min-w-0 flex-1 [&_button]:w-full [&_button]:h-12"
          />
        </div>
      )}
      <PickScanSheet
        sheet={scan.sheet}
        bins={scannedBins}
        isConfirming={scan.isConfirming}
        onConfirm={scan.confirm}
        onDismiss={scan.dismiss}
      />
    </div>
  );
}

type FinishStatusResponse = {
  success: boolean;
  message?: string;
  blocked?: boolean;
  needsAcknowledgement?: boolean;
  unresolvedLines?: UnresolvedPickingListLine[];
};

function PickingListControls({
  pickingListId,
  status,
  locationId,
  size = "md",
  finishVariant = "secondary",
  className
}: {
  pickingListId: string;
  status: string;
  locationId: string | undefined;
  size?: "md" | "lg";
  finishVariant?: "primary" | "secondary";
  className?: string;
}) {
  const fetcher = useFetcher<FinishStatusResponse>();
  const isSubmitting = fetcher.state !== "idle";
  const [acknowledgeLines, setAcknowledgeLines] = useState<
    UnresolvedPickingListLine[] | null
  >(null);
  const [isAcknowledgeOpen, setIsAcknowledgeOpen] = useState(false);

  useEffect(() => {
    if (!fetcher.data) return;
    // 'warn' policy → server asks the operator to confirm the shortfall.
    if (fetcher.data.needsAcknowledgement && fetcher.data.unresolvedLines) {
      setAcknowledgeLines(fetcher.data.unresolvedLines);
      setIsAcknowledgeOpen(true);
      return;
    }
    if (fetcher.data.success === true) {
      setIsAcknowledgeOpen(false);
      return;
    }
    if (fetcher.data.success === false) {
      // 'error' policy → hard block; name the material that's still unpicked.
      if (fetcher.data.blocked && fetcher.data.unresolvedLines?.length) {
        toast.error(
          `Can't finish — still unpicked: ${fetcher.data.unresolvedLines
            .map((l) => l.itemName)
            .join(", ")}`
        );
      } else {
        toast.error(fetcher.data.message ?? "Failed to update status");
      }
    }
  }, [fetcher.data]);

  const setStatus = (next: string, acknowledged?: boolean) => {
    const formData = new FormData();
    formData.append("status", next);
    if (acknowledged) formData.append("acknowledged", "true");
    fetcher.submit(formData, {
      method: "post",
      action: path.to.pickingStatus(pickingListId)
    });
  };

  // Travelers can be reprinted after the list finishes; a cancelled list has
  // no units to travel with.
  const printTravelers =
    status === "Cancelled" ? null : (
      <PrintButton
        sourceDocument="PickingList"
        sourceDocumentId={pickingListId}
        locationId={locationId}
        context="inventory"
        size={size}
        label={<Trans>Print travelers</Trans>}
        fileRoutes={{
          pdf: path.to.file.pickingListTravelersPdf,
          zpl: path.to.file.pickingListTravelersZpl
        }}
      />
    );

  if (isPickingListLocked(status)) {
    return printTravelers ? (
      <HStack spacing={2} className={className}>
        {printTravelers}
      </HStack>
    ) : null;
  }

  return (
    <>
      <HStack spacing={2} className={className}>
        {printTravelers}
        {status === "Draft" && (
          <Button
            size={size}
            leftIcon={<LuPlay />}
            isLoading={isSubmitting}
            isDisabled={isSubmitting}
            onClick={() => setStatus("In Progress")}
          >
            <Trans>Start</Trans>
          </Button>
        )}
        {status === "In Progress" && (
          <Button
            size={size}
            variant={finishVariant}
            leftIcon={<LuCheck />}
            isLoading={isSubmitting}
            isDisabled={isSubmitting}
            onClick={() => setStatus("Completed")}
          >
            <Trans>Finish</Trans>
          </Button>
        )}
      </HStack>
      {acknowledgeLines && (
        <IncompletePickAcknowledgeModal
          open={isAcknowledgeOpen}
          lines={acknowledgeLines}
          isSubmitting={isSubmitting}
          onCancel={() => setIsAcknowledgeOpen(false)}
          onAcknowledge={() => setStatus("Completed", true)}
        />
      )}
    </>
  );
}

// Shown when a Finish is attempted on a short-picked list under the 'warn'
// policy: lists the still-unpicked material and lets the operator acknowledge &
// finish (which flags the list Partial) or back out and keep picking.
function IncompletePickAcknowledgeModal({
  open,
  lines,
  isSubmitting,
  onCancel,
  onAcknowledge
}: {
  open: boolean;
  lines: UnresolvedPickingListLine[];
  isSubmitting: boolean;
  onCancel: () => void;
  onAcknowledge: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <span className="flex items-center gap-2">
              <LuTriangleAlert className="text-amber-500 h-5 w-5" />
              <Trans>Finish with material unpicked?</Trans>
            </span>
          </ModalTitle>
        </ModalHeader>
        <ModalBody>
          <div className="flex flex-col gap-3 text-sm">
            <p className="text-muted-foreground">
              <Trans>
                These items still have material to pick. Finishing now marks the
                list Partial.
              </Trans>
            </p>
            <ul className="flex flex-col gap-1">
              {lines.map((line, index) => (
                <li
                  key={`${line.itemName}-${index}`}
                  className="flex items-center justify-between gap-4 rounded-md border px-3 py-2"
                >
                  <span className="font-medium">{line.itemName}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {line.outstanding} <Trans>short</Trans>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </ModalBody>
        <ModalFooter>
          <Button
            variant="secondary"
            onClick={onCancel}
            isDisabled={isSubmitting}
          >
            <Trans>Keep picking</Trans>
          </Button>
          <Button
            variant="solid"
            onClick={onAcknowledge}
            isLoading={isSubmitting}
            isDisabled={isSubmitting}
          >
            <Trans>Acknowledge & finish</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function isLineResolved(line: Line) {
  if (line.status === "Short" || line.status === "Cancelled") return true;
  return (
    Number(line.quantityToPick ?? 0) > 0 &&
    Number(line.quantityPicked ?? 0) >= Number(line.quantityToPick ?? 0)
  );
}

function PickingKitCard({
  kit,
  lineNumbers,
  status,
  pickingListId,
  locationId,
  isLocked,
  isListCancelled,
  recommendations,
  registerPicker
}: {
  kit: Kit;
  lineNumbers: Map<string, number>;
  /** Phones: the list status, shown in the first kit's header row. */
  status?: ComponentProps<typeof PickingListStatus>["status"];
  pickingListId: string;
  locationId: string | undefined;
  isLocked: boolean;
  isListCancelled: boolean;
  recommendations: RecommendationsPromise;
  registerPicker: (lineId: string, open: (() => void) | null) => void;
}) {
  const totalToPick = kit.lines.reduce(
    (sum, l) => sum + Number(l.quantityToPick ?? 0),
    0
  );
  const totalPicked = kit.lines.reduce(
    (sum, l) =>
      sum +
      Math.min(Number(l.quantityPicked ?? 0), Number(l.quantityToPick ?? 0)),
    0
  );
  const progress = totalToPick > 0 ? (totalPicked / totalToPick) * 100 : 0;

  return (
    <Card>
      <CardHeader>
        <div className="max-md:flex max-md:items-start max-md:justify-between max-md:gap-2">
          <CardTitle>
            {kit.jobReadableId ?? "Unknown Job"}
            {kit.operationName ? ` · ${kit.operationName}` : ""}
          </CardTitle>
          {status ? (
            <span className="shrink-0 md:hidden">
              <PickingListStatus status={status} />
            </span>
          ) : null}
        </div>
        {kit.workCenterName && (
          <CardDescription>
            <Enumerable value={kit.workCenterName} />
          </CardDescription>
        )}
      </CardHeader>
      <CardContent>
        <BarProgress progress={progress} className="mb-4" />
        <div
          role="list"
          className="border rounded-lg max-md:-mx-4 max-md:rounded-none max-md:border-x-0 max-md:border-b-0"
        >
          {kit.lines.map((line, index) => (
            <PickLineItem
              key={line.id}
              line={line}
              lineNumber={lineNumbers.get(line.id)}
              pickingListId={pickingListId}
              locationId={locationId}
              isLast={index === kit.lines.length - 1}
              isLocked={isLocked}
              isListCancelled={isListCancelled}
              recommendations={recommendations}
              registerPicker={registerPicker}
            />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function PickLineItem({
  line,
  lineNumber,
  pickingListId,
  locationId,
  isLast,
  isLocked,
  isListCancelled,
  recommendations,
  registerPicker
}: {
  line: Line;
  lineNumber?: number;
  pickingListId: string;
  locationId: string | undefined;
  isLast: boolean;
  isLocked: boolean;
  /** A list cancelled at its header keeps its lines' statuses. */
  isListCancelled: boolean;
  recommendations: RecommendationsPromise;
  registerPicker: (lineId: string, open: (() => void) | null) => void;
}) {
  const { t } = useLingui();
  const [items] = useItems();
  const fetcher = useFetcher<{ success: boolean; message?: string }>();
  const isSubmitting = fetcher.state !== "idle";
  const shortModal = useDisclosure();
  const picker = useDisclosure();
  const trackedFetcher = useFetcher<{
    entities: TrackedEntityOption[];
    trackingType: "Serial" | "Batch";
    quantityRequired: number;
    nearExpiryWarningDays: number;
    expiredEntityPolicy: "Warn" | "Block" | "BlockWithOverride";
    defaultOrder: TrackedEntityPickOrder;
  }>();

  useEffect(() => {
    if (fetcher.data && fetcher.data.success === false) {
      toast.error(fetcher.data.message ?? "Failed to update pick line");
    }
  }, [fetcher.data]);

  // Pick and Unpick swap the line's buttons (and disable them mid-submit), so
  // keyboard focus would fall to <body>. Once the submission settles, put focus
  // back on the line's primary control and announce the result.
  const controlsRef = useRef<HTMLDivElement>(null);
  const pendingResultRef = useRef<{
    message: string;
    refocus: boolean;
  } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const expectResult = (message: string, refocus?: boolean) => {
    pendingResultRef.current = {
      message,
      refocus:
        refocus ??
        !!controlsRef.current?.contains(document.activeElement ?? null)
    };
  };
  useEffect(() => {
    if (fetcher.state !== "idle" || !pendingResultRef.current) return;
    const { message, refocus } = pendingResultRef.current;
    pendingResultRef.current = null;
    if (fetcher.data?.success === false) return;
    setAnnouncement(message);
    if (refocus) {
      // The primary action (Pick / Scan / Unpick) is the line's last button.
      const buttons = controlsRef.current?.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled)"
      );
      buttons?.[buttons.length - 1]?.focus();
    }
  }, [fetcher.state, fetcher.data]);

  const lineItem = line.item as {
    name: string;
    readableId: string;
    unitOfMeasureCode: string | null;
  } | null;
  const item = items.find((i) => i.id === line.itemId);
  const itemName = item?.name ?? lineItem?.name ?? "";
  // Pick quantities are in the picked item's own stock unit (a substituted
  // line is already converted into the successor's units at generation).
  const unitOfMeasureCode = lineItem?.unitOfMeasureCode ?? null;
  const unitSuffix = unitOfMeasureCode ? ` ${unitOfMeasureCode}` : "";
  const sourceMaterial = (
    line as {
      jobMaterial?: {
        itemId?: string | null;
        quantity?: number | string | null;
        substitutionFactor?: number | string | null;
        item?: {
          readableId?: string | null;
          itemSupersession?: {
            conversionFactor?: number | string | null;
          } | null;
        } | null;
      } | null;
    }
  ).jobMaterial;
  const substitutedFrom =
    sourceMaterial?.itemId && sourceMaterial.itemId !== line.itemId
      ? (items.find((i) => i.id === sourceMaterial.itemId)
          ?.readableIdWithRevision ??
        sourceMaterial.item?.readableId ??
        sourceMaterial.itemId)
      : null;
  const substitutedAssemblies = (() => {
    if (!substitutedFrom || !sourceMaterial) return null;
    const perAssembly = Number(sourceMaterial.quantity ?? 0);
    if (!(perAssembly > 0)) return null;
    const substitutionFactor = Number(sourceMaterial.substitutionFactor ?? 0);
    const conversionFactor = Number(
      sourceMaterial.item?.itemSupersession?.conversionFactor ?? 0
    );
    const factor =
      substitutionFactor > 0
        ? 1 / substitutionFactor
        : conversionFactor > 0
          ? conversionFactor
          : null;
    if (factor === null) return null;
    const n = Number(line.quantityToPick ?? 0) / (perAssembly * factor);
    return Number.isInteger(n) ? n : null;
  })();
  const liveStorageUnits = line.liveStorageUnits.filter(
    (unit) => unit.quantity > 0
  );
  const isShortStock = liveStorageUnits.length === 0;
  const quantityToPick = Number(line.quantityToPick ?? 0);
  const quantityPicked = Number(line.quantityPicked ?? 0);
  const isTracked =
    item?.itemTrackingType === "Serial" || item?.itemTrackingType === "Batch";
  const isBatch = item?.itemTrackingType === "Batch";
  // Only lots actually PICKED (quantityPicked > 0) count as picked, not mere
  // allocations.
  const pickedLots = (
    (line.trackedEntities ?? []) as Array<{
      trackedEntityId: string;
      quantityPicked?: number | null;
      trackedEntity?: { readableId?: string | null } | null;
    }>
  ).filter((t) => Number(t.quantityPicked ?? 0) > 0);

  const isFullyPicked = quantityToPick > 0 && quantityPicked >= quantityToPick;
  // Once picked, the stock is at lineside and its warehouse bin may be empty:
  // the line then names the bin it was picked from.
  const pickedFrom =
    quantityPicked > 0
      ? (line.storageUnit as { name?: string } | null)?.name
      : undefined;
  const isShort = line.status === "Short";
  const isCancelled = line.status === "Cancelled";
  const isResolved = isFullyPicked || isShort || isCancelled;

  const pick = (quantity: number) => {
    expectResult(
      quantity > 0
        ? t`Picked ${quantity}${unitSuffix} ${itemName}`
        : t`Unpicked ${itemName}`
    );
    const formData = new FormData();
    formData.append("pickingListLineId", line.id);
    formData.append("quantity", String(quantity));
    fetcher.submit(formData, {
      method: "post",
      action: path.to.pickingLineQuantity(pickingListId)
    });
  };

  const openPicker = () => {
    picker.onOpen();
    void trackedFetcher.load(path.to.pickingTracked(pickingListId, line.id));
  };

  const pickTracked = (selection: TrackedEntitySelection) => {
    // The picker dialog had focus; its Scan trigger may be gone once the line
    // is fully picked, so always land back on the line's controls.
    expectResult(
      t`Picked ${selection.quantity}${unitSuffix} ${itemName}`,
      true
    );
    const formData = new FormData();
    formData.append("trackedEntityId", selection.trackedEntityId);
    formData.append("quantity", String(selection.quantity));
    if (selection.storageUnitId) {
      formData.append("fromStorageUnitId", selection.storageUnitId);
    }
    fetcher.submit(formData, {
      method: "post",
      action: path.to.pickingTracked(pickingListId, line.id)
    });
    picker.onClose();
  };

  const unpickTracked = (trackedEntityId: string) => {
    expectResult(t`Unpicked ${itemName}`, true);
    const formData = new FormData();
    formData.append("trackedEntityId", trackedEntityId);
    formData.append("unpick", "true");
    fetcher.submit(formData, {
      method: "post",
      action: path.to.pickingTracked(pickingListId, line.id)
    });
  };

  const quantityBadge = isTracked ? (
    <Badge
      className={cn(
        "text-white text-base tabular-nums",
        isFullyPicked
          ? "bg-emerald-600"
          : quantityPicked > 0
            ? "bg-orange-500"
            : "bg-red-600 max-md:bg-muted max-md:text-foreground"
      )}
    >
      <span className="sr-only">
        {t`Picked ${quantityPicked} of ${quantityToPick}${unitSuffix}`}
      </span>
      <span aria-hidden="true">
        {quantityPicked}/{quantityToPick}
        {unitSuffix}
      </span>
    </Badge>
  ) : (
    <Badge
      className={cn(
        "text-white text-base tabular-nums",
        isFullyPicked
          ? "bg-emerald-600"
          : isShort
            ? "bg-orange-500"
            : "bg-red-600 max-md:bg-muted max-md:text-foreground"
      )}
    >
      <span className="sr-only">
        {isShort
          ? t`Picked (short): ${quantityPicked}${unitSuffix} of ${quantityToPick}${unitSuffix}`
          : isFullyPicked
            ? t`Required: ${quantityToPick}${unitSuffix}, picked: ${quantityPicked}${unitSuffix}`
            : t`Required: ${quantityToPick}${unitSuffix}`}
      </span>
      <span aria-hidden="true">
        {isShort ? quantityPicked : quantityToPick}
        {unitSuffix}
      </span>
    </Badge>
  );

  return (
    <div
      role="listitem"
      ref={
        isTracked && !isLocked
          ? (element) => registerPicker(line.id, element ? openPicker : null)
          : undefined
      }
      className={cn(
        "flex flex-col gap-4 p-4 border-b transition-opacity duration-150",
        "sm:flex-row sm:items-center sm:justify-between sm:gap-6",
        isLast && "border-none",
        isResolved && "opacity-60 hover:opacity-100"
      )}
    >
      {/* Identity — item, part number, suggested lots, and (mobile) the count */}
      <div className="flex items-start justify-between gap-4 min-w-0 sm:flex-1">
        <HStack spacing={4} className="min-w-0 flex-1 max-md:space-x-3">
          <span className="w-6 shrink-0 text-right text-sm tabular-nums text-muted-foreground">
            {lineNumber != null ? (
              <span className="sr-only">{t`Line`} </span>
            ) : null}
            {lineNumber}
          </span>
          <div className="shrink-0 max-md:[&>*]:size-11 max-md:[&_svg]:size-7">
            <ItemThumbnail
              size="xl"
              thumbnailPath={item?.thumbnailPath}
              type={(item?.type as "Part") ?? "Part"}
            />
          </div>
          <VStack spacing={1} className="min-w-0 [&>*]:max-w-full">
            <p className="w-full text-base font-medium md:truncate max-md:line-clamp-2">
              {itemName}
            </p>
            <p className="w-full truncate font-mono text-sm text-muted-foreground">
              {item?.readableIdWithRevision ?? lineItem?.readableId}
            </p>
            {substitutedFrom && (
              <p className="truncate text-sm text-blue-700 dark:text-blue-300">
                ↩{" "}
                {substitutedAssemblies !== null ? (
                  <Trans>
                    picking in place of {substitutedFrom}, the item on the job,
                    for {substitutedAssemblies} assemblies
                  </Trans>
                ) : (
                  <Trans>
                    picking in place of {substitutedFrom}, the item on the job
                  </Trans>
                )}
              </p>
            )}
            {isTracked && !isFullyPicked && (
              <RecommendedLots resolve={recommendations} lineId={line.id} />
            )}
          </VStack>
        </HStack>
        <div className="shrink-0 sm:hidden">{quantityBadge}</div>
      </div>

      <span role="status" className="sr-only">
        {announcement}
      </span>

      {/* Controls — source, count (desktop), and pick actions */}
      <div
        ref={controlsRef}
        className="flex items-center justify-end gap-3 sm:gap-6 sm:shrink-0"
      >
        <div className="flex flex-wrap justify-end gap-x-2 text-base font-medium">
          {isFullyPicked && pickedFrom
            ? pickedFrom
            : liveStorageUnits.length > 0
              ? liveStorageUnits.map((unit, index) => (
                  <span key={unit.id ?? `unassigned-${index}`}>
                    {unit.name ?? t`Location not known`}
                    {liveStorageUnits.length > 1 ? ` (${unit.quantity})` : ""}
                  </span>
                ))
              : (pickedFrom ?? <Trans>Location not known</Trans>)}
        </div>
        {isShortStock && !isFullyPicked ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge
                variant="yellow"
                className="gap-1 py-2 px-3 text-sm cursor-default"
              >
                <LuTriangleAlert />
                <Trans>No stock</Trans>
              </Badge>
            </TooltipTrigger>
            <TooltipContent className="max-w-[260px]">
              <Trans>
                No warehouse stock is on record for this item. You can still
                pick it — on-hand will go negative until the count is
                reconciled.
              </Trans>
            </TooltipContent>
          </Tooltip>
        ) : null}
        {pickedLots.length > 0 && (
          <HStack spacing={1} className="max-w-[280px] flex-wrap justify-end">
            {pickedLots.map((lot) => (
              <Badge
                key={lot.trackedEntityId}
                variant="secondary"
                className="font-mono tabular-nums normal-case"
              >
                {lot.trackedEntity?.readableId ?? lot.trackedEntityId}
                {isBatch &&
                  ` × ${Number(lot.quantityPicked ?? 0)}${unitSuffix}`}
              </Badge>
            ))}
          </HStack>
        )}
        <div className="hidden sm:block">{quantityBadge}</div>
        {quantityPicked > 0 && !isCancelled && !isListCancelled && (
          // Before the line's actions: the primary action stays the last
          // button, which the refocus after a pick relies on.
          <PrintButton
            sourceDocument="PickingListLine"
            sourceDocumentId={line.id}
            locationId={locationId}
            context="inventory"
            size="lg"
            isIcon
            fileRoutes={{
              pdf: path.to.file.pickingListLineLabelPdf,
              zpl: path.to.file.pickingListLineLabelZpl
            }}
          />
        )}
        {isLocked ? (
          isCancelled ? (
            <Badge variant="red">
              <Trans>Cancelled</Trans>
            </Badge>
          ) : null
        ) : isCancelled ? (
          <Badge variant="red">
            <Trans>Cancelled</Trans>
          </Badge>
        ) : isTracked ? (
          <HStack spacing={1} className="flex-1 justify-end sm:flex-none">
            {pickedLots.length === 1 ? (
              <Button
                size="lg"
                variant="secondary"
                leftIcon={<LuUndo2 />}
                onClick={() => unpickTracked(pickedLots[0].trackedEntityId)}
                isDisabled={isSubmitting}
                className="flex-1 sm:flex-none"
              >
                {pickedLots[0].trackedEntity?.readableId ? (
                  <Trans>Unpick {pickedLots[0].trackedEntity.readableId}</Trans>
                ) : (
                  <Trans>Unpick</Trans>
                )}
              </Button>
            ) : pickedLots.length > 1 ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="lg"
                    variant="secondary"
                    leftIcon={<LuUndo2 />}
                    rightIcon={<LuChevronDown />}
                    isDisabled={isSubmitting}
                    className="flex-1 sm:flex-none"
                  >
                    <Trans>Unpick</Trans>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {pickedLots.map((lot) => (
                    <DropdownMenuItem
                      key={lot.trackedEntityId}
                      onClick={() => unpickTracked(lot.trackedEntityId)}
                    >
                      <DropdownMenuIcon icon={<LuUndo2 />} />
                      {lot.trackedEntity?.readableId ?? lot.trackedEntityId}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {!isFullyPicked && (
              <Button
                size="lg"
                variant="secondary"
                leftIcon={<LuQrCode />}
                onClick={openPicker}
                isDisabled={isSubmitting}
                className="flex-1 sm:flex-none"
                aria-label={t`Scan ${itemName}`}
              >
                <Trans>Scan</Trans>
              </Button>
            )}
          </HStack>
        ) : isFullyPicked ? (
          <Button
            size="lg"
            variant="secondary"
            leftIcon={<LuUndo2 />}
            onClick={() => pick(0)}
            isLoading={isSubmitting}
            isDisabled={isSubmitting}
            className="flex-1 sm:flex-none"
            aria-label={t`Unpick ${itemName}`}
          >
            <Trans>Unpick</Trans>
          </Button>
        ) : (
          <HStack spacing={1} className="flex-1 justify-end sm:flex-none">
            {quantityPicked > 0 && (
              <Button
                size="lg"
                variant="secondary"
                leftIcon={<LuUndo2 />}
                onClick={() => pick(0)}
                isDisabled={isSubmitting}
                className="flex-1 sm:flex-none max-md:h-12"
                aria-label={t`Unpick ${itemName}`}
              >
                <Trans>Unpick</Trans>
              </Button>
            )}
            <Button
              size="lg"
              variant="secondary"
              onClick={shortModal.onOpen}
              isDisabled={isSubmitting}
              className="flex-1 sm:flex-none max-md:h-12"
              aria-label={t`Mark ${itemName} short`}
            >
              <Trans>Short</Trans>
            </Button>
            <Button
              size="lg"
              leftIcon={<LuCirclePlus />}
              onClick={() => pick(quantityToPick)}
              isLoading={isSubmitting}
              isDisabled={isSubmitting}
              className="flex-1 sm:flex-none max-md:h-12"
              aria-label={t`Pick ${itemName}`}
            >
              <Trans>Pick</Trans>
            </Button>
          </HStack>
        )}
      </div>

      <ShortPickModal
        open={shortModal.isOpen}
        pickingListId={pickingListId}
        lineId={line.id}
        itemName={itemName}
        quantityToPick={quantityToPick}
        quantityPicked={quantityPicked}
        unitOfMeasureCode={unitOfMeasureCode}
        onClose={shortModal.onClose}
      />

      <TrackedEntityPicker
        open={picker.isOpen}
        size="lg"
        trackingType={item?.itemTrackingType === "Serial" ? "Serial" : "Batch"}
        entities={trackedFetcher.data?.entities ?? []}
        quantityRequired={Math.max(0, quantityToPick - quantityPicked)}
        title={`Pick ${itemName}`}
        description="Choose a lot to pick — expiring/oldest first."
        nearExpiryWarningDays={trackedFetcher.data?.nearExpiryWarningDays ?? 0}
        expiredEntityPolicy={trackedFetcher.data?.expiredEntityPolicy ?? "Warn"}
        defaultOrder={trackedFetcher.data?.defaultOrder}
        onSelect={pickTracked}
        onClose={picker.onClose}
      />
    </div>
  );
}

/**
 * At-a-glance recommended serial/batch numbers for a tracked line, streamed in
 * from the deferred list-wide recommendations so the row paints immediately.
 * Rendered as large, touch-readable monospace chips, no label — the chips
 * speak for themselves.
 */
function RecommendedLots({
  resolve,
  lineId
}: {
  resolve: RecommendationsPromise;
  lineId: string;
}) {
  return (
    <Suspense fallback={<Skeleton className="mt-2 h-8 w-44 rounded-md" />}>
      <Await resolve={resolve} errorElement={null}>
        {(byLine) => {
          const lots = byLine?.[lineId] ?? [];
          if (lots.length === 0) return null;
          return (
            <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2 text-base">
              {lots.map((lot) => (
                <span
                  key={lot.trackedEntityId}
                  className="max-w-full truncate rounded-md border border-border bg-background px-3 py-1 font-mono tabular-nums text-foreground shadow-sm"
                >
                  {lot.readableId ?? lot.trackedEntityId}
                </span>
              ))}
            </div>
          );
        }}
      </Await>
    </Suspense>
  );
}
