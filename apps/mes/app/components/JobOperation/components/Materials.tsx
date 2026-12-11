// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Button,
  cn,
  HStack,
  IconButton,
  NonNettableBadge,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  useViewport,
  VStack
} from "@carbon/react";
import { getItemReadableId } from "@carbon/utils/items";
import { Trans, useLingui } from "@lingui/react/macro";
import { Fragment } from "react";
import {
  LuGitBranchPlus,
  LuMapPin,
  LuPackageCheck,
  LuPackageX,
  LuPersonStanding,
  LuQrCode,
  LuTriangleAlert
} from "react-icons/lu";
import { MethodIcon, TrackingTypeIcon } from "#/components/Icons";
import ItemThumbnail from "#/components/ItemThumbnail";
import type { JobMaterialPickedItem } from "#/services/inventory.service";
import type {
  BatchMaterialTotal,
  KitPartUsedHere
} from "#/services/operations.service";
import type { JobMaterial, LiveStorageUnit } from "#/services/types";
import { useItems } from "#/stores";

type MaterialRow = {
  material: JobMaterial;
  isKitChild: boolean;
  /** Kit children take their parent's. */
  isRelatedToOperation: boolean;
  /** Untracked stock issues directly, tracked stock by scan; Make to Order has neither. */
  issue: "direct" | "scan" | null;
  /** The tracked issue still owed by this operation. */
  isPrimaryIssue: boolean;
  /** Batched operations, parent rows only. */
  batchTotal?: BatchMaterialTotal;
};

type MaterialGroup = { parent: MaterialRow; kitChildren: MaterialRow[] };

// Numbers as numbers: "B-6" before "B-12".
const naturalOrder = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base"
});

/**
 * In the order a picker walks the shelves: by the bin that holds the part
 * (A-4, B-1, B-6, B-12), then by part. A part with no known bin, or made
 * here, comes last.
 */
export function compareMaterialsByLocation(a: JobMaterial, b: JobMaterial) {
  const aBin = pickLocation(a);
  const bBin = pickLocation(b);
  return (
    Number(aBin === null) - Number(bBin === null) ||
    naturalOrder.compare(aBin ?? "", bBin ?? "") ||
    naturalOrder.compare(a.itemReadableId ?? "", b.itemReadableId ?? "") ||
    (a.id ?? "").localeCompare(b.id ?? "")
  );
}

/** The bin a part is picked from: the first one its Source shows. */
function pickLocation(material: JobMaterial): string | null {
  if (material.methodType === "Make to Order") return null;
  const live = (
    material as JobMaterial & { liveStorageUnits?: LiveStorageUnit[] }
  ).liveStorageUnits;
  if (!live) return material.storageUnitName ?? null;
  return live.find((unit) => unit.quantity > 0)?.name ?? null;
}

/** The part's photo, from the items list the app already holds. */
function MaterialThumbnail({
  material
}: {
  material: Pick<JobMaterial, "itemId">;
}) {
  const [items] = useItems();
  const item = items.find((i) => i.id === material.itemId);
  return (
    <div className="shrink-0">
      <ItemThumbnail
        size="md"
        thumbnailPath={item?.thumbnailPath}
        type={(item?.type as "Part") ?? "Part"}
      />
    </div>
  );
}

/** How a material is issued, if at all. A hint: the server decides. */
export function issueOf(material: JobMaterial): MaterialRow["issue"] {
  if (material.requiresBatchTracking || material.requiresSerialTracking) {
    return "scan";
  }
  return material.methodType !== "Make to Order" &&
    material.requiresBatchTracking === false &&
    material.requiresSerialTracking === false
    ? "direct"
    : null;
}

function toMaterialGroups({
  materials,
  operationId,
  batchMaterialTotals
}: {
  materials: JobMaterial[];
  operationId: string;
  batchMaterialTotals?: Record<string, BatchMaterialTotal> | null;
}): MaterialGroup[] {
  const byLocation = compareMaterialsByLocation;
  const baseMaterials = materials
    .filter((m) => !m.isKitComponent)
    .sort(byLocation);
  const kitChildrenByParentId = new Map<string, JobMaterial[]>();
  for (const m of materials.filter((m) => m.isKitComponent).sort(byLocation)) {
    if (!m.isKitComponent || !m.kitParentId) continue;
    kitChildrenByParentId.set(m.kitParentId, [
      ...(kitChildrenByParentId.get(m.kitParentId) ?? []),
      m
    ]);
  }

  return baseMaterials.map((material) => {
    const isRelatedToOperation = material.jobOperationId === operationId;
    const someRelatedMaterialIsIssued = baseMaterials.some(
      (m) =>
        m.itemReadableIdWithoutRevision ===
          material.itemReadableIdWithoutRevision &&
        ((m.quantityIssued ?? 0) > 0 || (material.quantityIssued ?? 0) > 0)
    );
    const issue = issueOf(material);
    return {
      parent: {
        material,
        isKitChild: false,
        isRelatedToOperation,
        issue,
        isPrimaryIssue:
          issue === "scan" &&
          isRelatedToOperation &&
          !someRelatedMaterialIsIssued,
        batchTotal: material.itemId
          ? batchMaterialTotals?.[material.itemId]
          : undefined
      },
      kitChildren: (
        (material.id && kitChildrenByParentId.get(material.id)) ||
        []
      ).map((child) => ({
        material: child,
        isKitChild: true,
        isRelatedToOperation,
        issue: issueOf(child),
        isPrimaryIssue: false
      }))
    };
  });
}

function isTracked(material: JobMaterial) {
  return material.requiresBatchTracking || material.requiresSerialTracking;
}

/**
 * A hint only: the server lists what can actually be scrapped (the part
 * itself when untracked, or the parts inside a kit).
 */
export function canScrapParts(material: JobMaterial) {
  return material.methodType === "Pull from Inventory";
}

function ScrapPartsButton({
  material,
  onScrap,
  disabled,
  size
}: {
  material: JobMaterial;
  onScrap?: (material: JobMaterial) => void;
  disabled?: boolean;
  size?: "lg";
}) {
  const { t } = useLingui();
  const [items] = useItems();
  if (!onScrap || !canScrapParts(material)) return null;
  const label =
    getItemReadableId(items, material.itemId ?? "") ||
    material.description ||
    "";
  return (
    <IconButton
      aria-label={t`Scrap parts of ${label}`}
      variant="ghost"
      size={size}
      icon={<LuPackageX />}
      className={size ? undefined : "h-8 w-8"}
      isDisabled={disabled}
      onClick={() => onScrap(material)}
    />
  );
}

function estimatedQuantity(material: JobMaterial, parentIsSerial: boolean) {
  return parentIsSerial && isTracked(material)
    ? `${material.quantity ?? material.estimatedQuantity}/${
        material.estimatedQuantity ?? material.quantity
      }`
    : (material.estimatedQuantity ?? material.quantity);
}

function actualQuantity(material: JobMaterial, parentIsSerial: boolean) {
  if (
    material.methodType === "Make to Order" &&
    material.requiresBatchTracking === false &&
    material.requiresSerialTracking === false
  ) {
    return <MethodIcon type="Make to Order" isKit={material.kit ?? false} />;
  }
  return parentIsSerial && isTracked(material)
    ? `${material.quantityIssued}/${
        material.quantity ?? material.estimatedQuantity
      }`
    : material.quantityIssued;
}

/**
 * Additive overlay badge showing how much of a material has been picked (staged at
 * lineside). Picking is optional, so this renders nothing unless something has actually
 * been picked — orange while partial, green once the full requirement is staged.
 */
function PickedBadge({
  quantityPicked,
  quantityToPick
}: {
  quantityPicked?: number | null;
  quantityToPick?: number | null;
}) {
  const picked = Number(quantityPicked ?? 0);
  if (picked <= 0) return null;
  const toPick = Number(quantityToPick ?? 0);
  const isFullyPicked = toPick > 0 && picked >= toPick;
  return (
    <Badge
      variant={isFullyPicked ? "green" : "orange"}
      className="gap-1 shrink-0"
      title="Quantity picked to lineside"
    >
      <LuPackageCheck className="size-3" />
      {isFullyPicked ? <Trans>Picked</Trans> : `${picked}/${toPick}`}
    </Badge>
  );
}

function PickedBreakdown({
  materialItemId,
  pickedByItem
}: {
  materialItemId: string | null | undefined;
  pickedByItem?: JobMaterialPickedItem[] | null;
}) {
  const picks = pickedByItem ?? [];
  if (!picks.some((p) => p.itemId !== materialItemId)) return null;
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs text-blue-700 dark:text-blue-300">
      <span>
        <Trans>Picked as</Trans>
      </span>
      {picks.map((pick) => {
        const isFullyPicked =
          pick.quantityToPick > 0 && pick.quantityPicked >= pick.quantityToPick;
        return (
          <Badge
            key={pick.itemId}
            variant={
              isFullyPicked
                ? "green"
                : pick.quantityPicked > 0
                  ? "orange"
                  : "secondary"
            }
            className="gap-1 shrink-0"
          >
            {isFullyPicked
              ? pick.quantityPicked
              : `${pick.quantityPicked}/${pick.quantityToPick}`}
            {" × "}
            {pick.itemReadableId}
          </Badge>
        );
      })}
    </div>
  );
}

/**
 * The stock the job can draw does not cover what it still needs of the part.
 * `available of needed`, so the operator sees how much to expect.
 */
export function ShortStockBadge({
  material,
  className
}: {
  material: JobMaterial;
  className?: string;
}) {
  const { t } = useLingui();
  const shortage = material.stockShortage;
  if (!shortage) return null;
  const { available, needed } = shortage;
  return (
    <Badge
      variant="red"
      className={cn("w-fit gap-1 shrink-0 tabular-nums", className)}
      title={t`In stock: ${available}. Still needed: ${needed}.`}
    >
      <LuTriangleAlert className="size-3" />
      {available > 0 ? (
        <Trans>
          Short: {available} of {needed}
        </Trans>
      ) : (
        <Trans>Out of stock</Trans>
      )}
    </Badge>
  );
}

/**
 * Parts scrapped here that the water spider is still bringing a replacement
 * for. It clears when the request is resolved.
 */
function ReplacementRequestedBadge({ material }: { material: JobMaterial }) {
  const { t } = useLingui();
  const requested = material.replacementRequested ?? 0;
  if (requested <= 0) return null;
  return (
    <Badge
      variant="blue"
      className="w-fit shrink-0 gap-1 tabular-nums"
      title={t`The water spider is bringing ${requested} to replace scrap.`}
    >
      <LuPersonStanding className="size-3" aria-hidden />
      <Trans>Replacement requested: {requested}</Trans>
    </Badge>
  );
}

function TrackingBadge({ material }: { material: JobMaterial }) {
  const type = material.requiresBatchTracking
    ? "Batch"
    : material.requiresSerialTracking
      ? "Serial"
      : null;
  if (!type) return null;
  return (
    <Badge variant="secondary">
      <TrackingTypeIcon type={type} className="shrink-0" />
    </Badge>
  );
}

function ExpiredConsumedBadge({ material }: { material: JobMaterial }) {
  if (!material.hasExpiredConsumed) return null;
  return (
    <Badge
      variant="red"
      className="gap-1 shrink-0"
      title="A consumed batch or serial is now past its expiry date."
    >
      <LuTriangleAlert className="size-3" />
      <Trans>Consumed expired</Trans>
    </Badge>
  );
}

/** Where a part comes from: the bins that hold it now, or that it is made here. */
export function MaterialSource({
  material,
  size
}: {
  material: JobMaterial;
  /**
   * Compact: smaller badges, for a dense card where they sit under the part's
   * name. Large: for a phone, where the bin is what the picker reads first.
   */
  size?: "compact" | "large";
}) {
  const { t } = useLingui();
  const compact = size === "compact";
  const badgeClass = compact
    ? "min-h-5 px-2 text-xs"
    : size === "large"
      ? "min-h-8 px-3 text-base font-semibold text-foreground whitespace-normal"
      : undefined;
  const madeHere = material.methodType === "Make to Order";
  const liveStorageUnits = (
    material as JobMaterial & { liveStorageUnits?: LiveStorageUnit[] }
  ).liveStorageUnits?.filter((unit) => unit.quantity > 0);
  const locations = madeHere
    ? [t`WIP`]
    : liveStorageUnits
      ? liveStorageUnits.length
        ? liveStorageUnits.map((unit) => unit.name ?? t`Location not known`)
        : [t`Location not known`]
      : [material.storageUnitName ?? t`Location not known`];

  return (
    // Compact: the badges join the caller's own wrapping row.
    <div className={compact ? "contents" : "flex flex-wrap items-center gap-1"}>
      {material.methodType !== "Pull from Inventory" && (
        <Badge variant="secondary" className={badgeClass}>
          <MethodIcon
            type={material.methodType ?? ""}
            isKit={material.kit ?? false}
            className="mr-1"
          />
          {madeHere
            ? material.kit
              ? t`Kit`
              : t`Subassembly`
            : (material.methodType ?? t`Inventory`)}
        </Badge>
      )}
      {locations.map((location, index) => (
        <Badge
          key={`${location}-${index}`}
          variant="secondary"
          className={badgeClass}
        >
          {location}
        </Badge>
      ))}
      {material.storageUnit?.effectiveNettable === false && (
        <NonNettableBadge />
      )}
    </div>
  );
}

/** Where a kit part used here was issued: with its kit, at another operation. */
function KitPartVia({ via }: { via: KitPartUsedHere["via"] }) {
  const kit = via.kitReadableId;
  const op = via.kitOperationOrder;
  return (
    <span className="text-muted-foreground text-xs truncate max-w-full">
      {op === undefined ? (
        <Trans>via Kit {kit}</Trans>
      ) : (
        <Trans>
          via Kit {kit} (issued at op {op})
        </Trans>
      )}
    </span>
  );
}

type OperationMaterialsProps = {
  materials: JobMaterial[];
  /** Kit parts used at this operation's steps; issued with their kit. */
  kitPartsUsedHere?: KitPartUsedHere[];
  operationId: string;
  parentIsSerial: boolean;
  /** Only for batched operations. */
  batchMaterialTotals?: Record<string, BatchMaterialTotal> | null;
  onIssue: (material: JobMaterial) => void;
  /** Scrap parts of a pulled material, or parts inside a kit. */
  onScrap?: (material: JobMaterial) => void;
  // The operator may not issue on this operation (ability policy 'block')
  disabled?: boolean;
};

/** The operation's materials: a table from md, a list on phones. */
export function OperationMaterials(props: OperationMaterialsProps) {
  const { isPhone } = useViewport();
  const groups = toMaterialGroups(props);
  return isPhone ? (
    <MaterialsList {...props} groups={groups} />
  ) : (
    <MaterialsTable {...props} groups={groups} />
  );
}

type LayoutProps = OperationMaterialsProps & { groups: MaterialGroup[] };

function MaterialsTable({
  groups,
  kitPartsUsedHere = [],
  parentIsSerial,
  onIssue,
  onScrap,
  disabled
}: LayoutProps) {
  const { t } = useLingui();
  const [items] = useItems();
  // Every row has an Issue button: name each by its material.
  const issueLabel = (material: JobMaterial) => {
    const item =
      getItemReadableId(items, material.itemId ?? "") ||
      material.description ||
      "";
    return t`Issue ${item}`;
  };

  const issueButton = (row: MaterialRow) =>
    row.issue === "direct" ? (
      <IconButton
        aria-label={issueLabel(row.material)}
        variant="ghost"
        icon={<LuGitBranchPlus />}
        className="h-8 w-8"
        isDisabled={disabled}
        onClick={() => onIssue(row.material)}
      />
    ) : row.issue === "scan" && row.isKitChild ? (
      <IconButton
        aria-label={issueLabel(row.material)}
        variant="secondary"
        icon={<LuQrCode />}
        className="h-8 w-8"
        isDisabled={disabled}
        onClick={() => onIssue(row.material)}
      />
    ) : row.issue === "scan" ? (
      <Button
        className="flex-shrink-0"
        size="lg"
        variant={row.isPrimaryIssue ? "primary" : "secondary"}
        leftIcon={<LuQrCode />}
        isDisabled={disabled}
        onClick={() => onIssue(row.material)}
        aria-label={issueLabel(row.material)}
      >
        <Trans>Issue</Trans>
      </Button>
    ) : null;

  const fadedIfUnrelated = (row: MaterialRow) =>
    !row.isRelatedToOperation && "opacity-50 hover:opacity-100";

  return (
    <div className="w-full overflow-hidden rounded-lg border bg-card">
      <Table className="w-full text-base">
        <Thead className="bg-muted/40">
          <Tr>
            <Th className="text-sm">
              <Trans>Part</Trans>
            </Th>
            <Th className="text-sm lg:table-cell hidden">
              <Trans>Source</Trans>
            </Th>
            <Th className="text-sm">
              <Trans>Required</Trans>
            </Th>
            <Th className="text-sm">
              <Trans>Issued</Trans>
            </Th>
            <Th className="text-right" />
          </Tr>
        </Thead>
        <Tbody className="[&>tr]:border-b [&>tr:last-child]:border-0">
          {groups.length === 0 && kitPartsUsedHere.length === 0 ? (
            <Tr>
              <Td
                colSpan={24}
                className="py-8 text-muted-foreground text-center"
              >
                <Trans>No materials</Trans>
              </Td>
            </Tr>
          ) : (
            groups.map(({ parent, kitChildren }) => {
              const { material, batchTotal } = parent;
              return (
                <Fragment key={`material-${material.id}`}>
                  <Tr className={cn("[&>td]:py-3", fadedIfUnrelated(parent))}>
                    <Td className="max-w-[20vw]">
                      <HStack spacing={2} className="justify-between min-w-0">
                        <MaterialThumbnail material={material} />
                        <VStack spacing={0} className="min-w-0 flex-1">
                          <span className="font-semibold text-base truncate max-w-full">
                            {getItemReadableId(items, material.itemId ?? "")}
                          </span>
                          <span className="text-muted-foreground text-sm truncate max-w-full">
                            {material.description}
                          </span>
                          <ShortStockBadge material={material} />
                          <ReplacementRequestedBadge material={material} />
                          <PickedBreakdown
                            materialItemId={material.itemId}
                            pickedByItem={material.pickedByItem}
                          />
                        </VStack>
                        <TrackingBadge material={material} />
                        <ExpiredConsumedBadge material={material} />
                        <PickedBadge
                          quantityPicked={material.quantityPicked}
                          quantityToPick={material.quantityToPick}
                        />
                      </HStack>
                    </Td>
                    <Td className="hidden lg:table-cell">
                      <MaterialSource material={material} />
                    </Td>
                    <Td>
                      {estimatedQuantity(material, parentIsSerial)}
                      {batchTotal && (
                        <div className="text-xs text-muted-foreground whitespace-nowrap">
                          <Trans>Batch</Trans>: {batchTotal.required}
                        </div>
                      )}
                    </Td>
                    <Td>
                      {actualQuantity(material, parentIsSerial)}
                      {batchTotal && (
                        <div className="text-xs text-muted-foreground whitespace-nowrap">
                          <Trans>Batch</Trans>: {batchTotal.issued}
                        </div>
                      )}
                    </Td>
                    <Td className="text-right">
                      <HStack spacing={1} className="justify-end">
                        <ScrapPartsButton
                          material={material}
                          onScrap={onScrap}
                          disabled={disabled}
                        />
                        {issueButton(parent)}
                      </HStack>
                    </Td>
                  </Tr>

                  {kitChildren.map((child, index) => (
                    <Tr
                      key={`kittedChild-${child.material.id}`}
                      className={cn(
                        index === kitChildren.length - 1
                          ? "border-b"
                          : index === 0
                            ? "border-t"
                            : "",
                        fadedIfUnrelated(child)
                      )}
                    >
                      <Td className="pl-10 max-w-[20vw]">
                        <HStack spacing={2} className="justify-between min-w-0">
                          <MaterialThumbnail material={child.material} />
                          <VStack spacing={0} className="min-w-0 flex-1">
                            <span className="font-semibold truncate max-w-full">
                              {getItemReadableId(
                                items,
                                child.material.itemId ?? ""
                              )}
                            </span>
                            <span className="text-muted-foreground text-xs truncate max-w-full">
                              {child.material.description}
                            </span>
                            <ShortStockBadge material={child.material} />
                            <ReplacementRequestedBadge
                              material={child.material}
                            />
                            <PickedBreakdown
                              materialItemId={child.material.itemId}
                              pickedByItem={child.material.pickedByItem}
                            />
                          </VStack>
                          <TrackingBadge material={child.material} />
                          <PickedBadge
                            quantityPicked={child.material.quantityPicked}
                            quantityToPick={child.material.quantityToPick}
                          />
                        </HStack>
                      </Td>
                      <Td className="lg:table-cell hidden">
                        <MaterialSource material={child.material} />
                      </Td>
                      <Td>
                        {estimatedQuantity(child.material, parentIsSerial)}
                      </Td>
                      <Td>{actualQuantity(child.material, parentIsSerial)}</Td>
                      <Td className="text-right">
                        <HStack spacing={1} className="justify-end">
                          <ScrapPartsButton
                            material={child.material}
                            onScrap={onScrap}
                            disabled={disabled}
                          />
                          {issueButton(child)}
                        </HStack>
                      </Td>
                    </Tr>
                  ))}
                </Fragment>
              );
            })
          )}
          {kitPartsUsedHere.map((part) => (
            <Tr
              key={`kitPartUsedHere-${part.via.kitMaterialId}-${part.itemId}`}
              className="[&>td]:py-3"
            >
              <Td className="max-w-[20vw]">
                <HStack spacing={2} className="justify-between min-w-0">
                  <MaterialThumbnail material={{ itemId: part.itemId }} />
                  <VStack spacing={0} className="min-w-0 flex-1">
                    <span className="font-semibold text-base truncate max-w-full">
                      {getItemReadableId(items, part.itemId)}
                    </span>
                    <span className="text-muted-foreground text-sm truncate max-w-full">
                      {items.find((i) => i.id === part.itemId)?.name}
                    </span>
                    <KitPartVia via={part.via} />
                  </VStack>
                </HStack>
              </Td>
              <Td className="hidden lg:table-cell" />
              <Td>{part.quantity}</Td>
              <Td />
              <Td />
            </Tr>
          ))}
        </Tbody>
      </Table>
    </div>
  );
}

function MaterialsList({
  groups,
  kitPartsUsedHere = [],
  parentIsSerial,
  onIssue,
  onScrap,
  disabled
}: LayoutProps) {
  const { t } = useLingui();
  const [items] = useItems();
  // Every row has an Issue button: name each by its material.
  const issueLabel = (material: JobMaterial) => {
    const item =
      getItemReadableId(items, material.itemId ?? "") ||
      material.description ||
      "";
    return t`Issue ${item}`;
  };

  // Stacked, so the part, its bins and the Issue button each get the full width.
  const renderRow = (row: MaterialRow) => {
    const { material, batchTotal } = row;
    return (
      <li
        key={`material-row-${material.id}`}
        className={cn(
          "flex flex-col gap-3 px-4 py-4",
          row.isKitChild && "ml-4 border-l-2 border-l-border pl-4",
          !row.isRelatedToOperation && "opacity-50"
        )}
      >
        <div className="flex items-start gap-3">
          <MaterialThumbnail material={material} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="break-words text-base font-semibold leading-tight">
              {getItemReadableId(items, material.itemId ?? "")}
            </span>
            {material.description ? (
              <span className="line-clamp-2 text-sm text-muted-foreground">
                {material.description}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-col items-end">
            <span className="flex items-center gap-1 text-xl font-semibold leading-tight tabular-nums">
              {actualQuantity(material, parentIsSerial)}
              <span aria-hidden className="text-muted-foreground">
                /
              </span>
              {estimatedQuantity(material, parentIsSerial)}
            </span>
            <span className="text-xs text-muted-foreground">
              <Trans>Issued</Trans>
            </span>
            {batchTotal ? (
              <span className="text-xs text-muted-foreground tabular-nums">
                <Trans>Batch</Trans>: {batchTotal.issued} /{" "}
                {batchTotal.required}
              </span>
            ) : null}
          </div>
        </div>
        <div className="flex items-start gap-2">
          <LuMapPin
            aria-hidden
            className="mt-2 size-4 shrink-0 text-muted-foreground"
          />
          <MaterialSource material={material} size="large" />
        </div>
        <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
          <ShortStockBadge material={material} />
          <ReplacementRequestedBadge material={material} />
          <TrackingBadge material={material} />
          <ExpiredConsumedBadge material={material} />
          <PickedBadge
            quantityPicked={material.quantityPicked}
            quantityToPick={material.quantityToPick}
          />
        </div>
        <PickedBreakdown
          materialItemId={material.itemId}
          pickedByItem={material.pickedByItem}
        />
        {row.issue || (onScrap && canScrapParts(material)) ? (
          <div className="flex items-center gap-2">
            {row.issue ? (
              <Button
                size="lg"
                className="flex-1"
                variant={row.isPrimaryIssue ? "primary" : "secondary"}
                leftIcon={
                  row.issue === "scan" ? <LuQrCode /> : <LuGitBranchPlus />
                }
                isDisabled={disabled}
                onClick={() => onIssue(material)}
                aria-label={issueLabel(material)}
              >
                <Trans>Issue</Trans>
              </Button>
            ) : null}
            <ScrapPartsButton
              material={material}
              onScrap={onScrap}
              disabled={disabled}
              size="lg"
            />
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <ul className="-mx-4 w-[calc(100%+2rem)] divide-y divide-border border-y bg-card">
      {groups.length === 0 && kitPartsUsedHere.length === 0 ? (
        <li className="py-8 text-center text-muted-foreground">
          <Trans>No materials</Trans>
        </li>
      ) : (
        groups.flatMap(({ parent, kitChildren }) => [
          renderRow(parent),
          ...kitChildren.map(renderRow)
        ])
      )}
      {kitPartsUsedHere.map((part) => (
        <li
          key={`kitPartUsedHere-${part.via.kitMaterialId}-${part.itemId}`}
          className="flex items-start gap-3 px-4 py-4"
        >
          <MaterialThumbnail material={{ itemId: part.itemId }} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="break-words text-base font-semibold leading-tight">
              {getItemReadableId(items, part.itemId)}
            </span>
            <span className="line-clamp-2 text-sm text-muted-foreground">
              {items.find((i) => i.id === part.itemId)?.name}
            </span>
            <KitPartVia via={part.via} />
          </div>
          <span className="shrink-0 text-xl font-semibold leading-tight tabular-nums">
            {part.quantity}
          </span>
        </li>
      ))}
    </ul>
  );
}
