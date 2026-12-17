// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import {
  getDocumentType,
  isPreviewableDocumentType,
  storage
} from "@carbon/files";
import { Boolean, Number, Submit, ValidatedForm } from "@carbon/form";
import {
  actionOutcome,
  serviceErrorMessage,
  useAction,
  useRevalidator
} from "@carbon/query";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  cn,
  DatePicker,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Heading,
  HStack,
  IconButton,
  Input,
  MENU_ITEM_SHORTCUTS,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  NumberField,
  NumberInput,
  RadioGroup,
  RadioGroupItem,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  toast,
  toastError,
  useDisclosure,
  VStack
} from "@carbon/react";
import { getItemReadableId } from "@carbon/utils/items";
import type { TrackedEntityAttributes } from "@carbon/utils/types";
import { parseDate } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestResponse } from "@supabase/supabase-js";
import {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from "react";
import {
  LuCalendar,
  LuCircleAlert,
  LuClipboardCheck,
  LuEllipsisVertical,
  LuFileBadge,
  LuFileUp,
  LuGroup,
  LuSplit,
  LuTrash,
  LuX
} from "react-icons/lu";
import {
  Await,
  Link,
  Outlet,
  useFetchers,
  useParams,
  useSubmit
} from "react-router";
import { z } from "zod";
import {
  DocumentPreview,
  Empty,
  ItemThumbnail,
  PrintButton
} from "~/components";
import DocumentIcon from "~/components/DocumentIcon";
import { Enumerable } from "~/components/Enumerable";
import FileDropzone from "~/components/FileDropzone";
import StorageUnit from "~/components/Form/StorageUnit";
import { useUnitOfMeasure } from "~/components/Form/UnitOfMeasure";
import { ConfirmDelete } from "~/components/Modals";
import {
  useDateFormatter,
  usePermissions,
  useRouteData,
  useUser
} from "~/hooks";
import { splitValidator } from "~/modules/inventory/inventory.models";
import {
  createReceiptSaveTracker,
  dropBoxEditsFrom,
  indexReceiptTracking,
  nextBoxEdit,
  retireShownEdits,
  type SerialBox,
  type SerialBoxEdits,
  serialBoxesOf,
  sharedLineDate
} from "~/modules/inventory/inventory.utils";
import type {
  BatchProperty,
  ItemTracking,
  Receipt,
  ReceiptLine,
  RentalReceiptLine
} from "~/modules/inventory/types";
import { CertificatesDrawer } from "~/modules/quality/ui/Certificates";
import {
  getInspectionStatusVariant,
  useInspectionLotStatusLabel
} from "~/modules/quality/ui/Inspections/InspectionStatus";
import type { action as splitAction } from "~/routes/x+/receipt+/lines.split";
import { useItems } from "~/stores";
import type { StorageItem } from "~/types";
import { path } from "~/utils/path";
import { stripSpecialCharacters } from "~/utils/string";
import BatchPropertiesConfig from "../Batches/BatchPropertiesConfig";
import { BatchPropertiesFields } from "../Batches/BatchPropertiesFields";
import { RentalUnitRow } from "../Shipments/RentalUnitRow";
import { ReceiptSerialImportModal } from "./ReceiptSerialImportModal";
import { ReturnEntityForm } from "./ReturnEntityForm";
import {
  ReceiptSavesContext,
  useReceiptSaveCheck,
  useReceiptSaves
} from "./useReceiptSaves";

const ReceiptLines = () => {
  const { receiptId } = useParams();
  if (!receiptId) throw new Error("receiptId not found");

  const { upload, deleteFile, getPath } = useReceiptFiles(receiptId);
  const routeData = useRouteData<{
    receipt: Receipt;
    receiptLines: ReceiptLine[];
    fixedAssetLines: {
      id: string;
      purchaseOrderLineId: string;
      assetId: string;
      assetName: string | null;
      assetReadableId: string | null;
      description: string | null;
      received: boolean;
      serialNumber: string | null;
    }[];
    rentalLines: RentalReceiptLine[];
    receiptInspections: ReceiptLineInspection[];
    inspectedLineIds: string[];
    heldLineIds: string[];
    receiptFiles: PostgrestResponse<StorageItem>;
    receiptLineTracking: ItemTracking[];
    batchProperties: PostgrestResponse<BatchProperty>;
    itemShelfLife: PostgrestResponse<{
      itemId: string;
      mode: string;
      days: number | null;
    }>;
  }>(path.to.receipt(receiptId));

  const receiptsById = new Map<string, ReceiptLine>(
    routeData?.receiptLines.map((line) => [line.id, line])
  );
  const pendingReceiptLines = usePendingReceiptLines();

  for (let pendingReceiptLine of pendingReceiptLines) {
    let item = receiptsById.get(pendingReceiptLine.id);
    let merged = item ? { ...item, ...pendingReceiptLine } : pendingReceiptLine;
    receiptsById.set(pendingReceiptLine.id, merged as ReceiptLine);
  }

  const receiptLines = Array.from(receiptsById.values());

  // One tracker for the receipt's saves, so the import waits for them.
  const [saves] = useState(createReceiptSaveTracker);

  const trackingByLine = useMemo(
    () => indexReceiptTracking(routeData?.receiptLineTracking ?? []),
    [routeData?.receiptLineTracking]
  );

  // Only the person's own input lives here, each edit with the server value
  // it replaced: the boxes are the server's units with these on top.
  const [serialEdits, setSerialEdits] = useState<SerialBoxEdits>({});
  const [dateEdits, setDateEdits] = useState<SerialBoxEdits>({});
  const [newSerialDates, setNewSerialDates] = useState<Record<string, string>>(
    {}
  );

  const editBox =
    (setEdits: typeof setSerialEdits) =>
    (lineId: string, index: number, value: string, server: string) =>
      setEdits((prev) => ({
        ...prev,
        [lineId]: {
          ...prev[lineId],
          [index]: nextBoxEdit(prev[lineId]?.[index], value, server)
        }
      }));
  const onSerialEdit = editBox(setSerialEdits);
  const onDateEdit = editBox(setDateEdits);
  // An edit the server now shows is retired as this render finds it, so a
  // later change on the server is shown as it is.
  const retiredSerialEdits = retireShownEdits(
    serialEdits,
    (lineId, index) => trackingByLine.get(lineId)?.get(index)?.readableId ?? ""
  );
  if (retiredSerialEdits !== serialEdits) setSerialEdits(retiredSerialEdits);
  const retiredDateEdits = retireShownEdits(
    dateEdits,
    (lineId, index) =>
      trackingByLine.get(lineId)?.get(index)?.expirationDate ?? ""
  );
  if (retiredDateEdits !== dateEdits) setDateEdits(retiredDateEdits);
  const isPosted =
    routeData?.receipt.status === "Posted" ||
    routeData?.receipt.status === "Voided";
  const isRental = routeData?.receipt?.sourceDocument === "Rental Agreement";

  const permissions = usePermissions();
  const importDisclosure = useDisclosure();
  const hasSerialLine = receiptLines.some(
    (line) => line.requiresSerialTracking
  );
  const canImportSerials =
    routeData?.receipt.status === "Draft" &&
    routeData.receipt.sourceDocument === "Purchase Order" &&
    hasSerialLine &&
    permissions.has({ "inventory.receipts": "Create" });

  return (
    <ReceiptSavesContext.Provider value={saves}>
      {!isRental && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle>
              <Trans>Receipt Lines</Trans>
            </CardTitle>
            {canImportSerials && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="secondary"
                    className="text-foreground"
                    leftIcon={<LuFileUp />}
                    onClick={importDisclosure.onOpen}
                  >
                    <Trans>Import serial numbers</Trans>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <Trans>
                    Import serial numbers from a supplier CSV. Carbon calculates
                    the quantities to receive and lets you review them before
                    saving.
                  </Trans>
                </TooltipContent>
              </Tooltip>
            )}
          </CardHeader>

          <CardContent>
            {/* Phone: the card is frame enough, so the lines get its full width. */}
            <div className="border rounded-lg max-md:border-0">
              {receiptLines.length === 0 ? (
                <Empty className="py-6" />
              ) : (
                receiptLines.map((line, index) => {
                  const units = trackingByLine.get(line.id ?? "");
                  const serialBoxes = line.requiresSerialTracking
                    ? serialBoxesOf({
                        quantity: line.receivedQuantity ?? 0,
                        units,
                        serialEdits: serialEdits[line.id ?? ""],
                        dateEdits: dateEdits[line.id ?? ""]
                      })
                    : EMPTY_BOXES;
                  const trackingCandidates =
                    routeData?.receiptLineTracking?.filter((t) => {
                      const attributes =
                        t.attributes as TrackedEntityAttributes;
                      return attributes["Receipt Line"] === line.id;
                    }) ?? [];
                  const tracking =
                    trackingCandidates.find((t) => t.expirationDate) ??
                    trackingCandidates[0];
                  const inspection = routeData?.receiptInspections?.find(
                    (i) => i.sourceDocumentLineId === line.id
                  );
                  return (
                    <ReceiptLineItem
                      key={line.id}
                      line={line}
                      receipt={routeData?.receipt}
                      lineNumber={
                        canImportSerials && receiptLines.length > 1
                          ? index + 1
                          : undefined
                      }
                      inspection={inspection}
                      requiresInspection={
                        !!inspection ||
                        !!routeData?.inspectedLineIds?.includes(line.id ?? "")
                      }
                      needsHeldUnit={
                        !!routeData?.heldLineIds?.includes(line.id ?? "")
                      }
                      isReadOnly={isPosted}
                      files={routeData?.receiptFiles}
                      className={
                        index === receiptLines.length - 1 ? "border-none" : ""
                      }
                      serialBoxes={serialBoxes}
                      newSerialDate={
                        newSerialDates[line.id!] ?? sharedLineDate(units) ?? ""
                      }
                      onNewSerialDateChange={(date) =>
                        setNewSerialDates((prev) => ({
                          ...prev,
                          [line.id!]: date
                        }))
                      }
                      onSerialEdit={(index, value, server) =>
                        onSerialEdit(line.id!, index, value, server)
                      }
                      onDateEdit={(index, value, server) =>
                        onDateEdit(line.id!, index, value, server)
                      }
                      onQuantityChange={(count) => {
                        setSerialEdits((prev) =>
                          dropBoxEditsFrom(prev, line.id!, count)
                        );
                        setDateEdits((prev) =>
                          dropBoxEditsFrom(prev, line.id!, count)
                        );
                      }}
                      getPath={(file) => getPath(file, line.id!)}
                      batchProperties={routeData?.batchProperties}
                      itemShelfLife={routeData?.itemShelfLife}
                      tracking={tracking}
                      upload={(files) => upload(files, line.id!)}
                      deleteFile={(file) => deleteFile(file, line.id!)}
                    />
                  );
                })
              )}
            </div>
          </CardContent>
        </Card>
      )}
      {routeData?.fixedAssetLines && routeData.fixedAssetLines.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Fixed Assets</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="border rounded-lg">
              {routeData.fixedAssetLines.map((line, index) => (
                <ReceiptFixedAssetLineItem
                  key={line.id}
                  line={line}
                  isReadOnly={isPosted}
                  className={
                    index < routeData.fixedAssetLines.length - 1
                      ? "border-b"
                      : ""
                  }
                />
              ))}
            </div>
          </CardContent>
        </Card>
      )}
      {isRental && (
        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Rental Units</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="border rounded-lg">
              {(routeData?.rentalLines ?? []).length === 0 ? (
                <Empty className="py-6" />
              ) : (
                routeData!.rentalLines.map((line, index) => (
                  <ReceiptRentalLineItem
                    key={line.id}
                    line={line}
                    isReadOnly={isPosted}
                    className={
                      index < routeData!.rentalLines.length - 1
                        ? "border-b"
                        : ""
                    }
                  />
                ))
              )}
            </div>
          </CardContent>
        </Card>
      )}
      <ReceiptSerialImportModal
        receiptId={receiptId}
        canEditQuantities={permissions.has({ "inventory.receipts": "Edit" })}
        open={canImportSerials && importDisclosure.isOpen}
        onClose={importDisclosure.onClose}
      />
      <Outlet />
    </ReceiptSavesContext.Provider>
  );
};

const EMPTY_BOXES: SerialBox[] = [];

function ReceiptFixedAssetLineItem({
  line,
  isReadOnly,
  className
}: {
  line: {
    id: string;
    purchaseOrderLineId: string;
    assetId: string;
    assetName: string | null;
    assetReadableId: string | null;
    description: string | null;
    received: boolean;
    serialNumber: string | null;
  };
  isReadOnly: boolean;
  className?: string;
}) {
  const { t } = useLingui();
  const fetcher = useAction();
  const [serialNumber, setSerialNumber] = useState(line.serialNumber ?? "");
  const assetName =
    line.assetName ?? line.assetReadableId ?? line.description ?? "";

  const updateField = (field: string, value: string) => {
    const formData = new FormData();
    formData.append("id", line.id);
    formData.append("field", field);
    formData.append("value", value);
    fetcher.submit(formData, {
      method: "post",
      action: path.to.receiptFixedAssetLineUpdate
    });
  };

  return (
    <div
      className={cn(
        "flex items-center gap-4 p-6 max-md:flex-wrap max-md:p-4",
        className
      )}
    >
      <Checkbox
        aria-label={t`Received: ${assetName}`}
        isChecked={line.received}
        disabled={isReadOnly}
        onCheckedChange={(checked) =>
          updateField("received", String(checked === true))
        }
      />
      <VStack spacing={0} className="flex-1 min-w-0">
        <span className="text-sm font-medium">
          {line.assetName ?? line.description ?? "Fixed Asset"}
        </span>
        {line.assetReadableId && (
          <span className="text-xs text-muted-foreground">
            {line.assetReadableId}
          </span>
        )}
      </VStack>
      <Input
        placeholder="Serial Number"
        aria-label={t`Serial number for ${line.assetName ?? line.assetReadableId ?? line.description ?? ""}`}
        value={serialNumber}
        isDisabled={isReadOnly}
        className="w-48 max-md:w-full"
        onChange={(e) => setSerialNumber(e.target.value)}
        onBlur={() => {
          if (serialNumber !== (line.serialNumber ?? "")) {
            updateField("serialNumber", serialNumber);
          }
        }}
      />
    </div>
  );
}

function ReceiptRentalLineItem({
  line,
  isReadOnly,
  className
}: {
  line: RentalReceiptLine;
  isReadOnly: boolean;
  className?: string;
}) {
  const { t } = useLingui();
  const fetcher = useAction();
  const [notes, setNotes] = useState(line.notes ?? "");
  const [takeOutOfService, setTakeOutOfService] = useState(
    line.takeOutOfService
  );
  const [outOfServiceReason, setOutOfServiceReason] = useState(
    line.outOfServiceReason ?? ""
  );
  // Unique per line: the switch's id is its field name.
  const outOfServiceField = `takeOutOfService-${line.id}`;

  const updateField = (field: string, value: string) => {
    const formData = new FormData();
    formData.append("id", line.id);
    formData.append("field", field);
    formData.append("value", value);
    fetcher.submit(formData, {
      method: "post",
      action: path.to.receiptFixedAssetLineUpdate
    });
  };

  return (
    <div className={cn("@container flex flex-col gap-6 p-6", className)}>
      <RentalUnitRow
        line={line}
        checked={line.received}
        checkedLabel={t`Received`}
        isReadOnly={isReadOnly}
        onCheckedChange={(checked) => updateField("received", String(checked))}
        onMeterChange={(meter) => updateField("meter", meter)}
      />
      <VStack spacing={4}>
        <VStack spacing={1}>
          <label className="text-xs text-muted-foreground">
            <Trans>Notes</Trans>
          </label>
          <Textarea
            aria-label={t`Notes`}
            value={notes}
            disabled={isReadOnly}
            onChange={(e) => setNotes(e.target.value)}
            onBlur={() => {
              if (notes !== (line.notes ?? "")) {
                updateField("notes", notes);
              }
            }}
          />
        </VStack>
        <VStack spacing={2}>
          {/* A form only for the field's context: the switch saves through
              updateField like every other field on the line. */}
          <ValidatedForm
            defaultValues={{ [outOfServiceField]: line.takeOutOfService }}
            validator={z.object({ [outOfServiceField]: z.any() })}
            className="w-full"
          >
            <Boolean
              name={outOfServiceField}
              label={t`Take out of service`}
              bordered
              value={takeOutOfService}
              isDisabled={isReadOnly}
              onChange={(isTicked) => {
                setTakeOutOfService(isTicked);
                if (!isTicked) {
                  setOutOfServiceReason("");
                  updateField("outOfService", "");
                }
              }}
            />
          </ValidatedForm>
          {takeOutOfService && (
            <>
              <Input
                aria-label={t`Reason`}
                placeholder={t`Reason`}
                value={outOfServiceReason}
                isDisabled={isReadOnly}
                onChange={(e) => setOutOfServiceReason(e.target.value)}
                onBlur={() => {
                  const reason = outOfServiceReason.trim();
                  if (reason && reason !== (line.outOfServiceReason ?? "")) {
                    updateField("outOfService", reason);
                  }
                }}
              />
              {!line.outOfServiceReason && (
                <span className="text-xs text-muted-foreground">
                  <Trans>Enter a reason to take the unit out of service</Trans>
                </span>
              )}
            </>
          )}
          {line.lessorClassification === "Sale" && (
            <VStack spacing={1} className="pt-2">
              <label className="text-xs text-muted-foreground">
                <Trans>Return To</Trans>
              </label>
              <RadioGroup
                value={line.residualDestination ?? ""}
                disabled={isReadOnly}
                onValueChange={(value) =>
                  updateField("residualDestination", value)
                }
              >
                <HStack spacing={2}>
                  <RadioGroupItem
                    value="Fleet"
                    id={`${line.id}:residualDestination:Fleet`}
                  />
                  <label
                    htmlFor={`${line.id}:residualDestination:Fleet`}
                    className="text-sm"
                  >
                    <Trans>Rental fleet, as a new fleet asset</Trans>
                  </label>
                </HStack>
                <HStack spacing={2}>
                  <RadioGroupItem
                    value="Inventory"
                    id={`${line.id}:residualDestination:Inventory`}
                  />
                  <label
                    htmlFor={`${line.id}:residualDestination:Inventory`}
                    className="text-sm"
                  >
                    <Trans>Inventory, as finished goods</Trans>
                  </label>
                </HStack>
              </RadioGroup>
            </VStack>
          )}
        </VStack>
      </VStack>
    </div>
  );
}

/** An inspection lot posting the receipt opened for one of its lines. */
type ReceiptLineInspection = {
  id: string;
  inspectionId: string;
  sourceDocumentLineId: string | null;
  status: string;
};

/**
 * The line's inspection state, in the badge row under the item. Before
 * posting it says the item is inspected at receipt (it has a Receipt-usage
 * inspection plan); after, it shows the lot's status and links to the lot.
 */
function ReceiptLineInspectionBadge({
  inspection
}: {
  inspection?: ReceiptLineInspection;
}) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const statusLabel = useInspectionLotStatusLabel(inspection?.status);

  const badge = (
    <Badge
      variant={
        inspection ? getInspectionStatusVariant(inspection.status) : "red"
      }
      className="gap-1"
    >
      <LuClipboardCheck className="size-3.5 shrink-0" />
      {inspection ? statusLabel : <Trans>Inspection required</Trans>}
    </Badge>
  );

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {inspection && permissions.has({ "quality.inspections": "View" }) ? (
          <Link
            to={path.to.inspection(inspection.id)}
            // The label replaces the badge text, so it names the status too.
            aria-label={t`Inspection ${inspection.inspectionId}: ${statusLabel}`}
            className="rounded-full"
          >
            {badge}
          </Link>
        ) : (
          <span>{badge}</span>
        )}
      </TooltipTrigger>
      <TooltipContent>
        {inspection ? (
          <Trans>Inspection {inspection.inspectionId}</Trans>
        ) : (
          <Trans>
            Requires inspection. A lot opens when the receipt posts.
          </Trans>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function ReceiptLineItem({
  line,
  receipt,
  lineNumber,
  inspection,
  requiresInspection,
  needsHeldUnit,
  className,
  isReadOnly,
  files,
  batchProperties,
  itemShelfLife,
  tracking,
  serialBoxes,
  newSerialDate,
  onNewSerialDateChange,
  onSerialEdit,
  onDateEdit,
  onQuantityChange,
  getPath,
  upload,
  deleteFile
}: {
  line: ReceiptLine;
  receipt?: Receipt;
  lineNumber?: number;
  inspection?: ReceiptLineInspection;
  requiresInspection: boolean;
  needsHeldUnit: boolean;
  className?: string;
  isReadOnly: boolean;
  files?: PostgrestResponse<StorageItem>;
  batchProperties?: PostgrestResponse<BatchProperty>;
  itemShelfLife?: PostgrestResponse<{
    itemId: string;
    mode: string;
    days: number | null;
  }>;
  tracking: ItemTracking | undefined;
} & SerialEditorProps & {
    /** The person set the received quantity to `count`. */
    onQuantityChange: (count: number) => void;
    getPath: (file: StorageItem) => string;
    upload: (files: File[]) => Promise<void>;
    deleteFile: (file: StorageItem) => Promise<void>;
  }) {
  const { t } = useLingui();
  const [items] = useItems();
  const item = items.find((p) => p.id === line.itemId);
  const itemName = item?.readableIdWithRevision ?? line.itemId ?? "";
  const unitsOfMeasure = useUnitOfMeasure();
  const splitDisclosure = useDisclosure();
  const deleteDisclosure = useDisclosure();
  const certificatesDisclosure = useDisclosure();
  const permissions = usePermissions();

  // A fetcher per field, so a save on one line or field never cancels another.
  const saveQuantity = useLineFieldSave(line.id!, "receivedQuantity", itemName);
  const saveStorageUnit = useLineFieldSave(line.id!, "storageUnitId", itemName);

  const remainingQuantity =
    (line.outstandingQuantity ?? 0) - (line.receivedQuantity ?? 0);
  const isSurplus = remainingQuantity < 0;
  const showHeldUnitWarning =
    needsHeldUnit &&
    !isReadOnly &&
    receipt?.sourceDocument === "Purchase Order" &&
    (line.receivedQuantity ?? 0) > 0 &&
    !line.storageUnitId;
  const heldUnitWarningId = useId();

  return (
    <div
      className={cn(
        "@container flex flex-col border-b p-6 gap-6 relative max-md:px-0 max-md:py-4 max-md:gap-4",
        className
      )}
    >
      <div className="absolute top-3 right-6 max-md:right-0">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              aria-label={t`Line options for ${itemName}`}
              variant="secondary"
              icon={<LuEllipsisVertical />}
              size="sm"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem
              disabled={isReadOnly}
              onClick={splitDisclosure.onOpen}
            >
              <DropdownMenuIcon icon={<LuSplit />} />
              {t`Split receipt line`}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={certificatesDisclosure.onOpen}>
              <DropdownMenuIcon icon={<LuFileBadge />} />
              {t`Certificates`}
            </DropdownMenuItem>
            <DropdownMenuItem
              shortcut={MENU_ITEM_SHORTCUTS.delete}
              destructive
              disabled={isReadOnly}
              onClick={deleteDisclosure.onOpen}
            >
              <DropdownMenuIcon icon={<LuTrash />} />
              {t`Delete receipt line`}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {/* Sized by the line's own width, not the viewport: the content pane
          it sits in is resizable. The item takes what the quantities leave,
          and they stay on one line once the row is wide enough. pr-10 clears
          the line menu: only the item's row needs it while they are stacked. */}
      <div className="flex flex-1 flex-col @3xl:flex-row @3xl:items-center gap-4 w-full @3xl:pr-10">
        <HStack
          spacing={4}
          className="w-full @3xl:w-auto @3xl:flex-1 min-w-0 pr-10 @3xl:pr-0"
        >
          <HStack spacing={4} className="flex-1 min-w-0">
            <ItemThumbnail
              size="md"
              thumbnailPath={line.thumbnailPath}
              type={(item?.type as "Part") ?? "Part"}
            />
            <VStack spacing={0} className="flex-1 min-w-0">
              {lineNumber && (
                <span className="text-xs text-muted-foreground">
                  <Trans>Receipt line {lineNumber}</Trans>
                </span>
              )}
              <span
                className="text-sm font-medium line-clamp-2 break-words w-full min-w-0"
                title={item?.name}
              >
                {item?.name}
              </span>
              <span
                className="text-xs text-muted-foreground line-clamp-2 [overflow-wrap:anywhere] w-full min-w-0"
                title={item?.readableIdWithRevision ?? undefined}
              >
                {item?.readableIdWithRevision}
              </span>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <Enumerable
                  value={
                    unitsOfMeasure?.find((u) => u.value === line.unitOfMeasure)
                      ?.label ?? null
                  }
                />
                {requiresInspection && (
                  <ReceiptLineInspectionBadge inspection={inspection} />
                )}
              </div>
            </VStack>
          </HStack>
        </HStack>
        <div className="flex flex-wrap @3xl:flex-nowrap items-start gap-x-6 gap-y-4 w-full @3xl:w-auto @3xl:shrink-0">
          {/* Phone: what was ordered sits above a full-width Received field. */}
          <div className="flex items-start gap-4 max-md:grid max-md:w-full max-md:grid-cols-2">
            <VStack
              spacing={1}
              className="w-28 shrink-0 max-md:order-last max-md:col-span-2 max-md:w-full"
            >
              <label className="text-xs text-muted-foreground">
                <Trans>Received</Trans>
              </label>

              <NumberField
                aria-label={t`Received quantity for ${itemName}`}
                value={line.receivedQuantity ?? 0}
                onChange={(value) => {
                  // Default to 0 if value is NaN, null, or undefined
                  const safeValue = isNaN(value) || value == null ? 0 : value;
                  // Boxes past the new quantity go, and their edits with them.
                  onQuantityChange(safeValue);
                  saveQuantity(String(safeValue));
                }}
              >
                <NumberInput
                  className="disabled:bg-transparent disabled:opacity-100 w-full min-w-[100px]"
                  isDisabled={isReadOnly}
                  min={0}
                />
              </NumberField>
            </VStack>
            <VStack
              spacing={1}
              className="text-center items-center w-16 shrink-0 max-md:w-auto max-md:items-start"
            >
              <label className="text-xs text-muted-foreground">
                <Trans>Ordered</Trans>
              </label>
              <span className="text-sm leading-10 tabular-nums max-md:text-xl max-md:font-semibold max-md:leading-8">
                {line.orderQuantity ?? 0}
              </span>
            </VStack>

            <VStack
              spacing={1}
              className="text-center items-center w-24 shrink-0 max-md:w-auto max-md:items-start"
            >
              <label className="text-xs text-muted-foreground">
                {isSurplus ? (
                  <Trans>Surplus</Trans>
                ) : (
                  <Trans>Outstanding</Trans>
                )}
              </label>
              <HStack className="justify-center">
                <span
                  className={cn(
                    "text-sm leading-10 tabular-nums max-md:text-xl max-md:font-semibold max-md:leading-8",
                    isSurplus && "text-red-500"
                  )}
                >
                  {Math.abs(remainingQuantity)}
                </span>

                {isSurplus && (
                  <Tooltip>
                    <TooltipTrigger>
                      <LuCircleAlert className="text-red-500" />
                    </TooltipTrigger>
                    <TooltipContent>
                      <Trans>There are more received than ordered</Trans>
                    </TooltipContent>
                  </Tooltip>
                )}
              </HStack>
            </VStack>
          </div>

          <div className="flex flex-col items-start gap-1 w-48 @5xl:w-60 max-w-full min-w-0 text-sm max-md:w-full">
            <label className="text-xs text-muted-foreground">
              <Trans>Storage Unit</Trans>
            </label>
            <div className="flex w-full min-w-0">
              <StorageUnit
                locationId={line.locationId}
                value={line.storageUnitId}
                isReadOnly={isReadOnly}
                label={t`Storage unit for ${itemName}`}
                className="w-full"
                aria-describedby={
                  showHeldUnitWarning ? heldUnitWarningId : undefined
                }
                onChange={(storageUnit) => {
                  saveStorageUnit(storageUnit?.id ?? "");
                }}
              />
            </div>
            {showHeldUnitWarning && (
              <span
                id={heldUnitWarningId}
                className="text-xs text-destructive w-full"
              >
                <Trans>
                  Choose a storage unit at this location for inspected parts.
                </Trans>
              </span>
            )}
          </div>
        </div>
      </div>
      {line.requiresBatchTracking &&
        (receipt?.sourceDocument === "Sales Return Order" ? (
          <ReturnEntityForm
            receipt={receipt}
            line={line}
            trackingType="batch"
            isReadOnly={isReadOnly}
          >
            <BatchForm
              receipt={receipt}
              line={line}
              isReadOnly={isReadOnly}
              tracking={tracking}
              batchProperties={batchProperties}
              itemShelfLife={itemShelfLife}
            />
          </ReturnEntityForm>
        ) : (
          <BatchForm
            receipt={receipt}
            line={line}
            isReadOnly={isReadOnly}
            tracking={tracking}
            batchProperties={batchProperties}
            itemShelfLife={itemShelfLife}
          />
        ))}
      {line.requiresSerialTracking &&
        (receipt?.sourceDocument === "Sales Return Order" ? (
          <ReturnEntityForm
            receipt={receipt}
            line={line}
            trackingType="serial"
            isReadOnly={isReadOnly}
          >
            <SerialForm
              receipt={receipt}
              line={line}
              serialBoxes={serialBoxes}
              newSerialDate={newSerialDate}
              onNewSerialDateChange={onNewSerialDateChange}
              onSerialEdit={onSerialEdit}
              onDateEdit={onDateEdit}
              isReadOnly={isReadOnly}
              itemShelfLife={itemShelfLife}
              tracking={tracking}
            />
          </ReturnEntityForm>
        ) : (
          <SerialForm
            receipt={receipt}
            line={line}
            serialBoxes={serialBoxes}
            newSerialDate={newSerialDate}
            onNewSerialDateChange={onNewSerialDateChange}
            onSerialEdit={onSerialEdit}
            onDateEdit={onDateEdit}
            isReadOnly={isReadOnly}
            batchProperties={batchProperties}
            itemShelfLife={itemShelfLife}
            tracking={tracking}
          />
        ))}
      {(line.requiresBatchTracking || line.requiresSerialTracking) && (
        <>
          <Suspense fallback={null}>
            <Await resolve={files}>
              {(resolvedFiles) => {
                const lineFiles = resolvedFiles?.data?.filter(
                  (file) => file.bucket === line.id
                );
                return Array.isArray(lineFiles) && lineFiles.length > 0 ? (
                  <div className="flex flex-col gap-2">
                    {lineFiles.map((file) => {
                      const documentType = getDocumentType(file.name);

                      return (
                        <HStack key={file.id}>
                          <DocumentIcon type={documentType} />
                          <span className="font-medium text-sm">
                            {isPreviewableDocumentType(documentType) ? (
                              <DocumentPreview
                                bucket="private"
                                pathToFile={getPath(file)}
                                type={documentType}
                              >
                                {file.name}
                              </DocumentPreview>
                            ) : (
                              file.name
                            )}
                          </span>
                          <IconButton
                            icon={<LuX />}
                            aria-label={t`Delete file`}
                            variant="ghost"
                            onClick={() => deleteFile(file)}
                          />
                        </HStack>
                      );
                    })}
                  </div>
                ) : null;
              }}
            </Await>
          </Suspense>
          <FileDropzone
            label={t`Attach supporting documents`}
            onDrop={upload}
          />
          <SplitReceiptLineModal
            open={splitDisclosure.isOpen}
            line={line}
            onClose={splitDisclosure.onClose}
          />
          <ConfirmDelete
            isOpen={deleteDisclosure.isOpen}
            name="Receipt Line"
            text="Are you sure you want to delete this receipt line?"
            action={path.to.receiptLineDelete(line.id!)}
            onCancel={deleteDisclosure.onClose}
            onSubmit={deleteDisclosure.onClose}
          />
        </>
      )}
      <CertificatesDrawer
        open={certificatesDisclosure.isOpen}
        receiptLineId={line.id!}
        isReadOnly={!permissions.has({ "inventory.receipts": "Edit" })}
        onClose={certificatesDisclosure.onClose}
      />
    </div>
  );
}

function BatchForm({
  line,
  receipt,
  batchProperties,
  itemShelfLife,
  tracking,
  isReadOnly
}: {
  line: ReceiptLine;
  receipt?: Receipt;
  isReadOnly: boolean;
  batchProperties?: PostgrestResponse<BatchProperty>;
  itemShelfLife?: PostgrestResponse<{
    itemId: string;
    mode: string;
    days: number | null;
  }>;
  tracking: ItemTracking | undefined;
}) {
  const { t } = useLingui();
  const [items] = useItems();
  const itemReadableId = getItemReadableId(items, line.itemId) ?? "";
  const submit = useSubmit();
  const shelfLife = itemShelfLife?.data?.find(
    (sl) => sl.itemId === line.itemId
  );
  const showExpiryField = shelfLife?.mode === "Set on Receipt";
  const [values, setValues] = useState<{
    number: string;
    properties: any;
    expirationDate: string;
  }>(() => {
    if (tracking) {
      const attributes = tracking.attributes as TrackedEntityAttributes;
      return {
        number: tracking.readableId || "",
        expirationDate: tracking.expirationDate ?? "",
        properties: Object.entries(attributes)
          .filter(
            ([key]) =>
              ![
                "Shipment Line",
                "Shipment",
                "Shipment Line Index",
                "Receipt Line",
                "Receipt",
                "expirationDate"
              ].includes(key)
          )
          .reduce((acc, [key, value]) => ({ ...acc, [key]: value || "" }), {})
      };
    }
    return {
      number: "",
      properties: {},
      expirationDate: ""
    };
  });

  useEffect(() => {
    if (!tracking) return;
    setValues((prev) => {
      const attributes = tracking.attributes as TrackedEntityAttributes;
      const newExpiration = tracking.expirationDate ?? "";
      const newNumber = tracking.readableId || "";
      if (prev.expirationDate === newExpiration && prev.number === newNumber)
        return prev;
      return {
        number: newNumber || prev.number,
        expirationDate: newExpiration || prev.expirationDate,
        properties: Object.entries(attributes)
          .filter(
            ([key]) =>
              ![
                "Shipment Line",
                "Shipment",
                "Shipment Line Index",
                "Receipt Line",
                "Receipt",
                "expirationDate"
              ].includes(key)
          )
          .reduce((acc, [key, value]) => ({ ...acc, [key]: value || "" }), {})
      };
    });
  }, [tracking]);

  const updateBatchNumber = async (newValues: typeof values, isNew = false) => {
    if (!receipt?.id || !newValues.number.trim()) return;

    let batchMatch = null;
    if (isNew && tracking) {
      batchMatch = tracking.readableId;
    }

    let valuesToSubmit = newValues;

    if (batchMatch) {
      const attributes = tracking?.attributes as TrackedEntityAttributes;
      valuesToSubmit = {
        ...newValues,
        properties: Object.entries(attributes)
          .filter(([key]) => !["Receipt Line"].includes(key))
          .reduce((acc, [key, value]) => ({ ...acc, [key]: value || "" }), {})
      };

      // Just update the local state without triggering another database write
      setValues(valuesToSubmit);
    }

    const formData = new FormData();
    formData.append("itemId", line.itemId!);
    formData.append("receiptId", receipt.id);
    formData.append("receiptLineId", line.id!);
    formData.append("trackingType", "batch");
    if (tracking?.id) {
      formData.append("trackedEntityId", tracking.id);
    }
    formData.append("batchNumber", valuesToSubmit.number.trim());
    const propertiesWithExpiry = valuesToSubmit.expirationDate
      ? {
          ...valuesToSubmit.properties,
          expirationDate: valuesToSubmit.expirationDate
        }
      : valuesToSubmit.properties;
    formData.append("properties", JSON.stringify(propertiesWithExpiry));
    formData.append("quantity", (line.receivedQuantity ?? 0).toString());

    submit(formData, {
      method: "post",
      action: path.to.receiptLinesTracking(receipt.id),
      navigate: false
    });
  };

  const handlePropertiesChange = (newProperties: any) => {
    const newValues = {
      ...values,
      properties: newProperties
    };
    setValues(newValues);
    updateBatchNumber(newValues);
  };

  const propertiesDisclosure = useDisclosure();

  return (
    <div className="flex flex-col gap-6 w-full p-6 border rounded-lg max-md:gap-4 max-md:p-4">
      <div className="flex justify-between items-center gap-4">
        <Heading size="h4">Batch Properties</Heading>
        <div className="flex items-center gap-2">
          {values.number.trim() !== "" && (
            <PrintButton
              sourceDocument="Receipt"
              sourceDocumentId={receipt?.id ?? ""}
              locationId={receipt?.locationId ?? undefined}
              context="receiving"
              fileRoutes={{
                pdf: (id, opts) =>
                  path.to.file.receiptLabelsPdf(id, {
                    ...opts,
                    lineId: line.id!
                  }),
                zpl: (id, opts) =>
                  path.to.file.receiptLabelsZpl(id, {
                    ...opts,
                    lineId: line.id!
                  })
              }}
            />
          )}
          <Button
            variant="secondary"
            leftIcon={<LuGroup />}
            size="md"
            onClick={propertiesDisclosure.onOpen}
          >
            Edit Properties
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-1 @min-[42rem]:grid-cols-3 gap-4">
        <div className="flex flex-col gap-2 w-full">
          <label className="text-xs text-muted-foreground flex items-center gap-2">
            <LuGroup /> <Trans>Batch Number</Trans>
            {showExpiryField && (
              <span className="text-destructive-foreground">*</span>
            )}
          </label>

          <Input
            placeholder={`Batch number`}
            aria-label={t`Batch number for ${itemReadableId}`}
            isDisabled={isReadOnly}
            value={values.number}
            onChange={(e) => {
              setValues((prev) => ({
                ...prev,
                number: e.target.value
              }));
            }}
            onBlur={() => {
              updateBatchNumber(values, true);
            }}
          />
        </div>

        {showExpiryField && (
          <div className="flex flex-col gap-2 w-full">
            <label className="text-xs text-muted-foreground flex items-center gap-2">
              <LuCalendar /> <Trans>Expiration Date</Trans>
            </label>
            <DatePicker
              aria-label={t`Expiration date`}
              isDisabled={isReadOnly}
              value={
                values.expirationDate ? parseDate(values.expirationDate) : null
              }
              onChange={(date) => {
                const next = date?.toString() ?? "";
                const newValues = { ...values, expirationDate: next };
                setValues(newValues);
                if (newValues.number.trim()) {
                  updateBatchNumber(newValues, true);
                } else if (next) {
                  toast.error(
                    t`Enter a batch number before setting the expiration date`
                  );
                }
              }}
            />
          </div>
        )}

        <Suspense fallback={null}>
          <Await resolve={batchProperties}>
            {(resolvedBatchProperties) => {
              return (
                <BatchPropertiesFields
                  itemId={line.itemId!}
                  properties={
                    resolvedBatchProperties?.data?.filter(
                      (p) => p.itemId === line.itemId
                    ) ?? []
                  }
                  isReadOnly={isReadOnly}
                  values={values.properties}
                  onChange={(newProperties) => {
                    handlePropertiesChange(newProperties);
                  }}
                />
              );
            }}
          </Await>
        </Suspense>
      </div>
      {propertiesDisclosure.openCount > 0 && (
        <Suspense fallback={null}>
          <Await resolve={batchProperties}>
            {(resolvedBatchProperties) => {
              return (
                <BatchPropertiesConfig
                  key={`propertiesDisclosure-${propertiesDisclosure.openCount}`}
                  open={propertiesDisclosure.isOpen}
                  itemId={line.itemId!}
                  properties={resolvedBatchProperties?.data ?? []}
                  type="modal"
                  onClose={propertiesDisclosure.onClose}
                />
              );
            }}
          </Await>
        </Suspense>
      )}
    </div>
  );
}

/** What the serial editor of a line takes from the receipt's editor. */
type SerialEditorProps = {
  serialBoxes: SerialBox[];
  /** The date a new serial on the line gets (Set on Receipt). */
  newSerialDate: string;
  onNewSerialDateChange: (date: string) => void;
  /** `server` is the box's value in the last read. */
  onSerialEdit: (index: number, value: string, server: string) => void;
  onDateEdit: (index: number, value: string, server: string) => void;
};

/** How long a date stays unsaved while it is being typed. */
const DATE_SAVE_DELAY_MS = 600;

function SerialForm({
  line,
  receipt,
  batchProperties,
  itemShelfLife,
  serialBoxes,
  newSerialDate,
  onNewSerialDateChange,
  onSerialEdit,
  onDateEdit,
  isReadOnly,
  tracking
}: {
  line: ReceiptLine;
  receipt?: Receipt;
  batchProperties?: PostgrestResponse<BatchProperty>;
  itemShelfLife?: PostgrestResponse<{
    itemId: string;
    mode: string;
    days: number | null;
  }>;
  isReadOnly: boolean;
  tracking: ItemTracking | undefined;
} & SerialEditorProps) {
  const { t } = useLingui();
  const saves = useReceiptSaves();
  const [items] = useItems();
  const itemReadableId = getItemReadableId(items, line.itemId) ?? "";
  const shelfLife = itemShelfLife?.data?.find(
    (sl) => sl.itemId === line.itemId
  );
  const showExpiryField = shelfLife?.mode === "Set on Receipt";

  // A serial saved since the last read: its unit now holds the line's
  // properties even though the read has not caught up.
  const [savedSerial, setSavedSerial] = useState(false);
  const hasUnit =
    !!tracking || savedSerial || serialBoxes.some((box) => !!box.unit);

  // The line's batch properties: every serial on the line carries the same.
  // Shown as the server's copy with the person's own unsaved edits on top, so
  // a revalidation never overwrites a field they are changing. An edit leaves
  // `edits` once the server holds its value.
  const serverProperties = useMemo(
    () => serialProperties(tracking),
    [tracking]
  );
  const [edits, setEdits] = useState<Record<string, unknown>>({});
  const properties = useMemo(
    () => ({ ...serverProperties, ...edits }),
    [serverProperties, edits]
  );

  useEffect(() => {
    setEdits((prev) => {
      const pending = Object.entries(prev).filter(
        ([key, value]) => serverProperties[key] !== value
      );
      return pending.length === Object.keys(prev).length
        ? prev
        : Object.fromEntries(pending);
    });
  }, [serverProperties]);

  // Properties entered before the line has a serial live only here: the
  // import must not start until the person saves or clears them.
  // An edit the server's copy does not hold: never sent (no unit yet), or
  // sent and not read back. Compared with this render's server copy, so a
  // read that just caught up does not count as unsaved.
  const hasUnsavedProperties = Object.entries(edits).some(
    ([key, value]) => serverProperties[key] !== value
  );
  useReceiptSaveCheck(`properties-unsaved:${line.id}`, () => {
    if (!hasUnsavedProperties) return null;
    return hasUnit
      ? t`${itemReadableId}: the line's properties are not saved yet. Try again in a moment.`
      : t`${itemReadableId}: enter a serial number to save the line's properties, or clear them.`;
  });
  const latestProperties = useRef(properties);
  latestProperties.current = properties;
  const latestUnsaved = useRef(hasUnsavedProperties);
  latestUnsaved.current = hasUnsavedProperties;

  // One save at a time, the latest kept for when it ends: two saves in flight
  // can land in either order, and the older one would win.
  const propertiesKey = `properties:${line.id}`;
  const savingProperties = useRef(false);
  const queuedProperties = useRef<FormData | null>(null);
  const propertiesFetcher = useAction({
    onSettled: (data) => {
      const next = queuedProperties.current;
      queuedProperties.current = null;
      savingProperties.current = next !== null;
      if (next && receipt?.id) {
        propertiesFetcher.submit(next, {
          method: "post",
          action: path.to.receiptLinesTracking(receipt.id)
        });
        return;
      }
      const reason = serviceErrorMessage(data) ?? "";
      saves?.end(
        propertiesKey,
        actionOutcome(data) === "error"
          ? t`${itemReadableId}: the properties did not save. ${reason}`
          : null
      );
    }
  });

  const handlePropertiesChange = (newProperties: Record<string, unknown>) => {
    setEdits((prev) => ({
      ...prev,
      ...Object.fromEntries(
        Object.entries(newProperties).filter(
          ([key, value]) => properties[key] !== value
        )
      )
    }));
    // With no serial on the line yet there is no unit to store them on (the
    // server refuses); the first serial save sends them instead.
    if (!hasUnit) return;
    sendProperties(newProperties);
  };

  /** Saves the line's properties, one save at a time, the latest kept. */
  const sendProperties = (newProperties: Record<string, unknown>) => {
    if (!receipt?.id) return;
    const formData = new FormData();
    formData.append("receiptId", receipt.id);
    formData.append("receiptLineId", line.id!);
    formData.append("trackingType", "serialProperties");
    formData.append("properties", JSON.stringify(newProperties));
    saves?.mark(propertiesKey);
    if (savingProperties.current) {
      queuedProperties.current = formData;
      return;
    }
    savingProperties.current = true;
    propertiesFetcher.submit(formData, {
      method: "post",
      action: path.to.receiptLinesTracking(receipt.id)
    });
  };

  const [errors, setErrors] = useState<Record<number, string>>({});

  // Check for duplicates within the current form
  const validateSerialNumber = useCallback(
    (serialNumber: string, currentIndex: number) => {
      const trimmedNumber = serialNumber.trim();
      if (!trimmedNumber) return null;

      const isDuplicate = serialBoxes.some(
        (box, idx) =>
          idx !== currentIndex && box.number.trim() === trimmedNumber
      );

      return isDuplicate ? t`Duplicate serial number` : null;
    },
    [serialBoxes, t]
  );

  /**
   * The date a box's save sends, as the unit's own: the one the person set on
   * the box, else the line's date for new serials when the box has no unit.
   * An existing unit's date is otherwise left to the server, which keeps it.
   */
  const dateToSend = (box: SerialBox | undefined) => {
    if (!showExpiryField || !box) return null;
    if (box.dateEdited && box.expirationDate) return box.expirationDate;
    // Only a new unit takes the line's date: a saved one, dated or not, keeps
    // its own until the person sets it on the box.
    if (!box.unit && newSerialDate) return newSerialDate;
    return null;
  };

  const saveSerialNumber = async (
    index: number,
    value: string,
    expiryDate: string | null
  ): Promise<{ ok: boolean; error: string | null }> => {
    if (!receipt?.id) return { ok: true, error: null };

    const formData = new FormData();
    formData.append("itemId", line.itemId!);
    formData.append("receiptId", receipt.id);
    formData.append("receiptLineId", line.id!);
    formData.append("trackingType", "serial");
    formData.append("index", index.toString());
    formData.append("serialNumber", value);
    if (expiryDate) {
      formData.append("expiryDate", expiryDate);
      formData.append("expiryDateScope", "unit");
    }
    if (Object.keys(properties).length > 0) {
      formData.append("properties", JSON.stringify(properties));
    }

    try {
      const response = await fetch(path.to.receiptLinesTracking(receipt.id), {
        method: "POST",
        body: formData
      });
      // The operation's result, `{ data, error }`; a refused form is a 422.
      const result: { error: { message: string } | null } | null = response.ok
        ? await response.json()
        : null;
      if (result && !result.error) return { ok: true, error: null };
      return {
        ok: false,
        error: result?.error?.message ?? t`Failed to save the serial number`
      };
    } catch {
      return { ok: false, error: t`Failed to save the serial number` };
    }
  };

  // The boxes whose value is on its way to the server.
  const [saving, setSaving] = useState<number[]>([]);
  // Saves of one box run in order: a date saved right after a blur must not
  // land before it.
  const boxQueue = useRef(new Map<number, Promise<unknown>>());

  const updateSerialNumber = (
    index: number,
    number: string,
    expiryDate: string | null
  ) => {
    const key = `serial:${line.id}:${index}`;
    // Registered before anything awaits: a blur that starts this save just
    // before the import opens is waited for.
    saves?.begin(key);
    setSaving((prev) => [...prev, index]);
    const save = (boxQueue.current.get(index) ?? Promise.resolve()).then(() =>
      saveSerialNumber(index, number.trim(), expiryDate)
    );
    boxQueue.current.set(index, save);
    void save.then((saved) => {
      if (boxQueue.current.get(index) === save) {
        boxQueue.current.delete(index);
      }
      setSaving((prev) => prev.filter((_, at) => at !== prev.indexOf(index)));
      setErrors((prev) => {
        const next = { ...prev };
        if (saved.error) next[index] = saved.error;
        else delete next[index];
        return next;
      });
      if (saved.ok && number.trim()) {
        setSavedSerial(true);
        // Properties changed while this save was on its way had no unit to
        // go to: the line has one now. Sent before this save counts as ended,
        // so the import keeps waiting.
        if (latestUnsaved.current) sendProperties(latestProperties.current);
      }
      const position = index + 1;
      const reason = saved.error;
      saves?.end(
        key,
        reason ? t`Serial ${position} of ${itemReadableId}: ${reason}` : null
      );
    });
  };

  // A typed date waits a moment before it saves, so each keystroke of a year
  // is not saved as a date of its own.
  const latestBoxes = useRef(serialBoxes);
  latestBoxes.current = serialBoxes;
  const dateTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = dateTimers.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      saves?.drop(`date:${line.id}:`);
    };
  }, [saves, line.id]);

  const changeBoxDate = (box: SerialBox, date: string) => {
    onDateEdit(box.index, date, box.unit?.expirationDate ?? "");
    const key = `date:${line.id}:${box.index}`;
    saves?.mark(key);
    clearTimeout(dateTimers.current.get(box.index));
    dateTimers.current.set(
      box.index,
      setTimeout(() => {
        dateTimers.current.delete(box.index);
        const current = latestBoxes.current[box.index];
        if (current?.number.trim()) {
          updateSerialNumber(box.index, current.number, date);
        }
        saves?.end(key, null);
      }, DATE_SAVE_DELAY_MS)
    );
  };

  const propertiesDisclosure = useDisclosure();

  return (
    <div className="flex flex-col gap-6 p-6 border rounded-lg max-md:gap-4 max-md:p-4">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <Heading size="h4">
          <Trans>Serial Numbers</Trans>
        </Heading>
        <div className="flex items-center gap-2">
          <PrintButton
            sourceDocument="Receipt"
            sourceDocumentId={receipt?.id ?? ""}
            locationId={receipt?.locationId ?? undefined}
            context="receiving"
            fileRoutes={{
              pdf: (id, opts) =>
                path.to.file.receiptLabelsPdf(id, {
                  ...opts,
                  lineId: line.id!
                }),
              zpl: (id, opts) =>
                path.to.file.receiptLabelsZpl(id, {
                  ...opts,
                  lineId: line.id!
                })
            }}
          />
          {batchProperties && (
            <Button
              variant="secondary"
              leftIcon={<LuGroup />}
              size="md"
              onClick={propertiesDisclosure.onOpen}
            >
              <Trans>Edit Properties</Trans>
            </Button>
          )}
        </div>
      </div>

      {showExpiryField && (
        <div className="flex flex-col gap-2 max-w-xs max-md:max-w-none">
          <label className="text-xs text-muted-foreground flex items-center gap-2">
            <LuCalendar /> <Trans>Expiration date for new serials</Trans>
          </label>
          <DatePicker
            aria-label={t`Expiration date for new serials of ${itemReadableId}`}
            isDisabled={isReadOnly}
            value={newSerialDate ? parseDate(newSerialDate) : null}
            onChange={(date) => onNewSerialDateChange(date?.toString() ?? "")}
          />
        </div>
      )}

      <Suspense fallback={null}>
        <Await resolve={batchProperties}>
          {(resolvedBatchProperties) => {
            const lineProperties =
              resolvedBatchProperties?.data?.filter(
                (p) => p.itemId === line.itemId
              ) ?? [];
            if (lineProperties.length === 0) return null;
            return (
              <div className="flex flex-col gap-2">
                <span className="text-xs text-muted-foreground">
                  <Trans>Properties (apply to all serials on this line)</Trans>
                </span>
                <div className="grid grid-cols-1 @min-[42rem]:grid-cols-3 gap-4">
                  <BatchPropertiesFields
                    itemId={line.itemId!}
                    properties={lineProperties}
                    isReadOnly={isReadOnly}
                    values={
                      properties as Record<string, string | number | boolean>
                    }
                    onChange={handlePropertiesChange}
                  />
                </div>
              </div>
            );
          }}
        </Await>
      </Suspense>

      <div
        data-serial-boxes
        className="grid grid-cols-1 @min-[42rem]:grid-cols-3 gap-x-4 gap-y-3"
      >
        {serialBoxes.map((box) => {
          const { index } = box;
          const position = index + 1;
          return (
            <div
              key={`${line.id}-${index}-serial`}
              className="flex flex-col gap-1"
            >
              <Input
                placeholder={`Serial ${index + 1}`}
                aria-label={t`Serial number ${index + 1} for ${itemReadableId}`}
                aria-busy={saving.includes(index) || undefined}
                isDisabled={isReadOnly}
                value={box.number}
                onChange={(e) => {
                  const newValue = e.target.value;
                  const error = validateSerialNumber(newValue, index);

                  setErrors((prev) => {
                    const newErrors = { ...prev };
                    if (error) {
                      newErrors[index] = error;
                    } else {
                      delete newErrors[index];
                    }
                    return newErrors;
                  });

                  onSerialEdit(index, newValue, box.unit?.readableId ?? "");
                }}
                onBlur={() => {
                  updateSerialNumber(index, box.number, dateToSend(box));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const nextInput = e.currentTarget
                      .closest("[data-serial-boxes]")
                      ?.querySelector<HTMLInputElement>(
                        `input[placeholder="Serial ${index + 2}"]`
                      );
                    if (nextInput) nextInput.focus();
                    else e.currentTarget.blur();
                  }
                }}
                className={cn(errors[index] && "border-destructive")}
              />
              {showExpiryField && (
                <SerialBoxDate
                  value={box.expirationDate}
                  label={t`Expiration date of serial ${position} for ${itemReadableId}`}
                  isDisabled={isReadOnly || !box.number.trim()}
                  onChange={(date) => changeBoxDate(box, date)}
                />
              )}
              {errors[index] && (
                <span className="text-xs text-destructive">
                  {errors[index]}
                </span>
              )}
            </div>
          );
        })}
        {propertiesDisclosure.isOpen && (
          <Suspense fallback={null}>
            <Await resolve={batchProperties}>
              {(resolvedBatchProperties) => {
                return (
                  <BatchPropertiesConfig
                    itemId={line.itemId!}
                    properties={resolvedBatchProperties?.data ?? []}
                    type="modal"
                    onClose={propertiesDisclosure.onClose}
                  />
                );
              }}
            </Await>
          </Suspense>
        )}
      </div>
    </div>
  );
}

/**
 * One serial's expiration date: its text until the person opens the picker,
 * so a line of a thousand serials does not mount a thousand pickers.
 */
function SerialBoxDate({
  value,
  label,
  isDisabled,
  onChange
}: {
  value: string | null;
  label: string;
  isDisabled: boolean;
  onChange: (date: string) => void;
}) {
  const { formatDate } = useDateFormatter();
  const [isEditing, setIsEditing] = useState(false);
  const shownDate = value ? formatDate(value) : null;
  if (isEditing && !isDisabled) {
    return (
      <DatePicker
        aria-label={label}
        size="sm"
        value={value ? parseDate(value) : null}
        onChange={(date) => {
          if (date) onChange(date.toString());
        }}
      />
    );
  }
  return (
    <button
      type="button"
      aria-label={label}
      disabled={isDisabled}
      className="flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-60"
      onClick={() => setIsEditing(true)}
    >
      <LuCalendar />
      {shownDate ? (
        <Trans>Expires {shownDate}</Trans>
      ) : (
        <Trans>Add expiration date</Trans>
      )}
    </button>
  );
}

/**
 * Saves one field of a receipt line through its own fetcher, and tells the
 * receipt's save tracker when it is in flight and whether it failed.
 */
function useLineFieldSave(
  lineId: string,
  field: "receivedQuantity" | "storageUnitId",
  itemName: string
) {
  const { t } = useLingui();
  const saves = useReceiptSaves();
  const key = `${field}:${lineId}`;
  const fetcher = useAction({
    onSettled: (data) => {
      const failed = actionOutcome(data) === "error";
      const reason = serviceErrorMessage(data) ?? "";
      saves?.end(
        key,
        !failed
          ? null
          : field === "receivedQuantity"
            ? t`The received quantity of ${itemName} did not save. ${reason}`
            : t`The storage unit of ${itemName} did not save. ${reason}`
      );
    }
  });
  return (value: string) => {
    saves?.mark(key);
    const formData = new FormData();
    formData.append("ids", lineId);
    formData.append("field", field);
    formData.append("value", value);
    fetcher.submit(formData, {
      method: "post",
      action: path.to.bulkUpdateReceiptLine
    });
  };
}

const RECEIPT_ATTRIBUTE_KEYS = [
  "Receipt Line",
  "Receipt",
  "Receipt Line Index",
  "Supplier"
];

/** A serial's batch properties: its attributes less the receipt's own. */
function serialProperties(tracking: ItemTracking | undefined) {
  const attributes = (tracking?.attributes ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(attributes).filter(
      ([key]) => !RECEIPT_ATTRIBUTE_KEYS.includes(key)
    )
  );
}

type SplitReceiptLineModalProps = {
  line: ReceiptLine;
  open: boolean;
  onClose: () => void;
};

function SplitReceiptLineModal({
  open,
  onClose,
  ...props
}: SplitReceiptLineModalProps) {
  return (
    <Modal open={open} onOpenChange={onClose}>
      <ModalContent>
        <SplitReceiptLineBody onClose={onClose} {...props} />
      </ModalContent>
    </Modal>
  );
}

function SplitReceiptLineBody({
  line,
  onClose
}: Omit<SplitReceiptLineModalProps, "open">) {
  const { t } = useLingui();
  const fetcher = useAction<typeof splitAction>({ onSuccess: onClose });
  return (
    <ValidatedForm
      method="post"
      action={path.to.receiptLineSplit}
      validator={splitValidator}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>Split Receipt Line</ModalTitle>
        <ModalDescription>
          Select the quantity that you'd like to split into a new line.
        </ModalDescription>
      </ModalHeader>

      <ModalBody>
        <input type="hidden" name="documentId" value={line.receiptId ?? ""} />
        <input type="hidden" name="documentLineId" value={line.id!} />
        <input type="hidden" name="locationId" value={line.locationId ?? ""} />
        <Number
          name="quantity"
          label={t`Quantity`}
          maxValue={line.orderQuantity ?? 0 - 0.0001}
          minValue={0.0001}
        />
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Submit>Split Line</Submit>
      </ModalFooter>
    </ValidatedForm>
  );
}

const usePendingReceiptLines = () => {
  type PendingItem = ReturnType<typeof useFetchers>[number] & {
    formData: FormData;
  };

  return useFetchers()
    .filter((fetcher): fetcher is PendingItem => {
      return fetcher.formAction === path.to.bulkUpdateReceiptLine;
    })
    .reduce<{ id: string; [key: string]: string | null }[]>((acc, fetcher) => {
      const lineId = fetcher.formData.get("ids") as string;
      const field = fetcher.formData.get("field") as string;
      const value = fetcher.formData.get("value") as string;

      if (lineId && field && value) {
        const newItem: { id: string; [key: string]: string | null } = {
          id: lineId,
          [field]: value
        };
        return [...acc, newItem];
      }
      return acc;
    }, []);
};

export default ReceiptLines;

function useReceiptFiles(receiptId: string) {
  const { t } = useLingui();
  const { company } = useUser();
  const { carbon } = useCarbon();

  const getPath = useCallback(
    ({ name }: { name: string }, lineId: string) => {
      return `${company.id}/inventory/${lineId}/${stripSpecialCharacters(
        name
      )}`;
    },
    [company.id]
  );

  const submit = useSubmit();
  const revalidator = useRevalidator();
  const upload = useCallback(
    async (files: File[], lineId: string) => {
      if (!carbon) {
        toast.error(t`Carbon client not available`);
        return;
      }
      for (const file of files) {
        const fileName = getPath({ name: file.name }, lineId);
        toast.info(`Uploading ${file.name}`);
        const fileUpload = await storage(carbon)
          .company(company.id)
          .upload(fileName, file, {
            cacheControl: `${12 * 60 * 60}`,
            upsert: true
          });

        if (fileUpload.error) {
          toastError(`Failed to upload file: ${file.name}`, fileUpload.error);
        } else if (fileUpload.data?.path) {
          toast.success(`Uploaded: ${file.name}`);
          const formData = new FormData();
          formData.append("path", fileUpload.data.path);
          formData.append("name", file.name);
          formData.append("size", Math.round(file.size / 1024).toString());
          formData.append("sourceDocument", "Receipt");
          formData.append("sourceDocumentId", receiptId);

          submit(formData, {
            method: "post",
            action: path.to.newDocument,
            navigate: false,
            fetcherKey: `${lineId}:${file.name}`
          });
        }
      }
      revalidator.revalidate();
    },
    [carbon, company.id, revalidator, getPath, receiptId, submit, t]
  );

  const deleteFile = useCallback(
    async (file: StorageItem, lineId: string) => {
      if (!carbon) {
        toast.error("Error deleting file");
        return;
      }
      const { error } = await storage(carbon)
        .company(company.id)
        .remove([getPath(file, lineId)]);

      if (error) {
        toastError("Error deleting file", error);
        return;
      }

      toast.success(`${file.name} deleted successfully`);
      revalidator.revalidate();
    },
    [getPath, carbon, company.id, revalidator]
  );

  return { upload, deleteFile, getPath };
}
