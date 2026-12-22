// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Badge,
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  PrefetchLink,
  Spinner,
  useDisclosure,
  useMount,
  VStack
} from "@carbon/react";
import { distinctItemText } from "@carbon/utils/items";
import { useDroppable } from "@dnd-kit/core";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import {
  LuBraces,
  LuChevronDown,
  LuChevronsUpDown,
  LuCirclePlus,
  LuDownload,
  LuEllipsisVertical,
  LuSearch,
  LuSettings2,
  LuTable,
  LuTrash
} from "react-icons/lu";
import { Link, useFetchers, useParams } from "react-router";
import { Empty, ItemThumbnail, MethodItemTypeIcon } from "~/components";
import { QuoteLineStatusIcon } from "~/components/Icons";
import type { DragHandleBindings } from "~/components/LineReorder";
import {
  ReorderableLineList,
  ReorderableRow,
  ReorderEditBar,
  useLineOrderEditMode
} from "~/components/LineReorder";
import type { Tree } from "~/components/TreeView";
import { flattenTree } from "~/components/TreeView";
import { usePermissions, useRealtime, useRouteData, useUser } from "~/hooks";
import { getLinkToItemDetails } from "~/modules/items/ui/Item/ItemForm";
import { isQuoteLocked } from "~/modules/sales/sales.models";
import type {
  Customer,
  Quotation,
  QuotationLine,
  QuoteMethod
} from "~/modules/sales/types";
import type { MethodItemType } from "~/modules/shared/types";
import { EXPLORER_SHORTCUTS } from "~/shortcuts";
import { path } from "~/utils/path";
import DeleteQuoteLine from "./DeleteQuoteLine";
import QuoteBoMExplorer from "./QuoteBoMExplorer";
import QuoteLineForm from "./QuoteLineForm";

type QuoteExplorerProps = {
  methods: Tree<QuoteMethod>[];
};

export default function QuoteExplorer({ methods }: QuoteExplorerProps) {
  const { t } = useLingui();
  const { defaults } = useUser();
  const { quoteId } = useParams();
  if (!quoteId) throw new Error("Could not find quoteId");
  const quoteData = useRouteData<{
    quote: Quotation;
    lines: QuotationLine[];
    customer: Customer;
    resolvedTax: { taxCodeId: string | null; taxPercent: number } | null;
  }>(path.to.quote(quoteId));

  const permissions = usePermissions();
  const { id: userId } = useUser();
  const quoteLineInitialValues = {
    quoteId,
    description: "",
    estimatorId: userId,
    itemId: "",
    locationId: quoteData?.quote?.locationId ?? defaults.locationId ?? "",
    methodType: "Make to Order" as const,
    status: "Not Started" as const,
    quantity: [1],
    unitOfMeasureCode: "",
    taxPercent:
      quoteData?.resolvedTax?.taxPercent ??
      quoteData?.customer?.taxPercent ??
      0,
    taxCodeId: quoteData?.resolvedTax?.taxCodeId ?? undefined
  };

  const modelPaths = (quoteData?.lines ?? [])
    .map((d) => d.modelPath)
    .filter(Boolean);
  useRealtime(
    "modelUpload",
    modelPaths.length ? `modelPath=in.(${modelPaths.join(",")})` : undefined
  );

  const newQuoteLineDisclosure = useDisclosure();
  const deleteLineDisclosure = useDisclosure();
  const [deleteLine, setDeleteLine] = useState<QuotationLine | null>(null);
  const isDisabled =
    !permissions.has(Permissions.Sales.Quotes.Full) ||
    isQuoteLocked(quoteData?.quote?.status);

  const onDeleteLine = (line: QuotationLine) => {
    setDeleteLine(line);
    deleteLineDisclosure.onOpen();
  };

  const onDeleteCancel = () => {
    deleteLineDisclosure.onClose();
  };

  const { setNodeRef: setExplorerRef, isOver: isOverExplorer } = useDroppable({
    id: "quote-explorer"
  });

  const optimisticDrags = useOptimisticDocumentDrag();

  const linesMap = new Map<string, QuotationLine | OptimisticQuoteLine>(
    quoteData?.lines?.map((line) => [line.id!, line]) ?? []
  );

  for (let pendingItem of optimisticDrags) {
    linesMap.set(pendingItem.itemId!, { ...pendingItem, quoteId });
  }

  // Server already returns lines ordered by sortOrder; the Map preserves
  // insertion order so we just take values as-is. Optimistic items (added
  // via .set() in the loop above) trail at the end, which is fine — they
  // don't have a sortOrder yet.
  const linesToRender = Array.from(linesMap.values());

  const realQuoteLines = (quoteData?.lines ?? []) as QuotationLine[];
  const canReorder =
    !isDisabled &&
    permissions.has(Permissions.Sales.Quotes.Edit) &&
    realQuoteLines.length > 1;

  const editMode = useLineOrderEditMode<QuotationLine>({
    actionPath: path.to.quoteLineOrder(quoteId),
    lines: realQuoteLines
  });

  return (
    <div
      ref={setExplorerRef}
      data-quote-explorer
      className={cn(
        "transition-colors duration-200",
        isOverExplorer && "bg-primary/10 border-2 border-dashed border-primary"
      )}
    >
      <VStack className="w-full h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] justify-between">
        <VStack
          className="flex-1 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
          spacing={0}
        >
          {linesToRender.length > 0 ? (
            editMode.isEditing ? (
              <ReorderableLineList<QuotationLine>
                lines={editMode.draft}
                activeLine={editMode.activeLine}
                onDragStart={editMode.handleDragStart}
                onDragEnd={editMode.handleDragEnd}
                renderRow={(line, dragHandle) => (
                  <QuoteLineBody line={line} dragHandle={dragHandle} />
                )}
                renderOverlay={(line) => (
                  <QuoteLineBody line={line} isOverlay />
                )}
              />
            ) : (
              linesToRender.map((line) =>
                !isQuoteLine(line) ? (
                  <OptimisticQuoteLineItem
                    key={line.itemId}
                    line={line as OptimisticQuoteLine}
                  />
                ) : (
                  <DroppableQuoteLineItem
                    key={line.id}
                    isDisabled={isDisabled}
                    line={line as QuotationLine}
                    onDelete={onDeleteLine}
                    methods={methods}
                  />
                )
              )
            )
          ) : (
            <Empty>
              {permissions.has(Permissions.Sales.Quotes.Edit) && (
                <Button
                  isDisabled={isDisabled}
                  leftIcon={<LuCirclePlus />}
                  variant="secondary"
                  onClick={newQuoteLineDisclosure.onOpen}
                >
                  <Trans>Add Line Item</Trans>
                </Button>
              )}
            </Empty>
          )}
        </VStack>
        <div className="w-full flex border-t border-border p-4 gap-2">
          {editMode.isEditing ? (
            <ReorderEditBar
              isSaving={editMode.isSaving}
              isDirty={editMode.isDirty}
              onSave={editMode.save}
              onCancel={editMode.cancelEditMode}
            />
          ) : (
            <>
              <Button
                className="flex-1"
                shortcut={EXPLORER_SHORTCUTS.addLine}
                isDisabled={
                  isDisabled || !permissions.has(Permissions.Sales.Quotes.Edit)
                }
                leftIcon={<LuCirclePlus />}
                variant="secondary"
                onClick={newQuoteLineDisclosure.onOpen}
              >
                <Trans>Add Line Item</Trans>
              </Button>
              {canReorder && realQuoteLines.length > 0 && (
                <IconButton
                  aria-label={t`Reorder lines`}
                  icon={<LuSettings2 />}
                  variant="ghost"
                  className="text-muted-foreground"
                  onClick={editMode.enterEditMode}
                />
              )}
            </>
          )}
        </div>
      </VStack>
      {newQuoteLineDisclosure.openCount > 0 && (
        <QuoteLineForm
          key={newQuoteLineDisclosure.openCount}
          open={newQuoteLineDisclosure.isOpen}
          initialValues={quoteLineInitialValues}
          type="modal"
          onClose={newQuoteLineDisclosure.onClose}
        />
      )}
      {deleteLine && (
        <DeleteQuoteLine
          isOpen={deleteLineDisclosure.isOpen}
          line={deleteLine}
          onCancel={onDeleteCancel}
        />
      )}
    </div>
  );
}

function QuoteLineBody({
  line,
  dragHandle,
  isOverlay
}: {
  line: QuotationLine;
  dragHandle?: DragHandleBindings;
  isOverlay?: boolean;
}) {
  const title = line.itemReadableId || line.description || "Item";
  const description = distinctItemText(title, line.description);
  return (
    <ReorderableRow dragHandle={dragHandle} isOverlay={isOverlay}>
      <HStack spacing={2} className="flex-grow min-w-0 p-2 pr-10">
        <ItemThumbnail thumbnailPath={line.thumbnailPath} type="Part" />
        <VStack spacing={0} className="min-w-0 [&>*]:max-w-full">
          <span className="font-semibold line-clamp-1">{title}</span>
          {description && (
            <span className="text-muted-foreground text-xs truncate line-clamp-1">
              {description}
            </span>
          )}
        </VStack>
      </HStack>
    </ReorderableRow>
  );
}

function isQuoteLine(
  line: QuotationLine | OptimisticQuoteLine
): line is QuotationLine {
  return "id" in line && "status" in line && "methodType" in line;
}

type OptimisticQuoteLine = {
  itemId?: string;
  itemReadableId?: string;
  customerPartId?: string;
  customerPartRevision?: string;
};

function OptimisticQuoteLineItem({ line }: { line: OptimisticQuoteLine }) {
  return (
    <VStack spacing={0} className="border-b">
      <HStack className="w-full p-2 items-center justify-between hover:bg-accent/30 cursor-pointer">
        <HStack spacing={2} className="flex-grow min-w-0 pr-10">
          <div className="w-10 h-10 bg-gradient-to-bl from-muted to-muted/40 rounded-lg p-2 flex items-center justify-center">
            <Spinner className="w-6 h-6 text-muted-foreground" />
          </div>
          <VStack spacing={0} className="min-w-0">
            <span className="font-semibold line-clamp-1">
              {line.itemReadableId || line.customerPartId}
            </span>
            <span className="font-medium text-muted-foreground text-xs line-clamp-1">
              <Trans>Creating part...</Trans>
            </span>
          </VStack>
        </HStack>
        <div className="absolute right-2 opacity-50">
          <HStack spacing={1}>
            <div className="w-8 h-8 bg-muted/50 rounded animate-pulse" />
          </HStack>
        </div>
      </HStack>
    </VStack>
  );
}

export function useOptimisticDocumentDrag() {
  type PendingItem = ReturnType<typeof useFetchers>[number] & {
    formData: FormData;
  };
  const { quoteId } = useParams();
  return useFetchers()
    .filter((fetcher): fetcher is PendingItem => {
      return fetcher.formAction === path.to.quoteDrag(quoteId!);
    })
    .reduce<OptimisticQuoteLine[]>((acc, fetcher) => {
      const payload = fetcher?.formData?.get("payload");
      if (payload) {
        try {
          const parsedPayload = JSON.parse(payload as string);
          const fileName = parsedPayload.name?.replace(/\.[^/.]+$/, "") || "";
          return [
            ...acc,
            {
              itemReadableId: fileName,
              customerPartId: fileName,
              customerPartRevision: "",
              itemId: `pending-${parsedPayload.id}`
            }
          ];
        } catch {
          // nothing
        }
      }
      return acc;
    }, []);
}

type DroppableQuoteLineItemProps = {
  line: QuotationLine;
  isDisabled: boolean;
  onDelete: (line: QuotationLine) => void;
  methods: Tree<QuoteMethod>[];
};

function DroppableQuoteLineItem({
  line,
  isDisabled,
  onDelete,
  methods
}: DroppableQuoteLineItemProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `quote-line-${line.id}`,
    data: { lineId: line.id }
  });

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "transition-colors duration-200 w-full",
        isOver && "bg-primary/20 border-2 border-dashed border-primary"
      )}
    >
      <QuoteLineItem
        line={line}
        isDisabled={isDisabled}
        onDelete={onDelete}
        methods={methods}
      />
    </div>
  );
}

type QuoteLineItemProps = {
  line: QuotationLine;
  isDisabled: boolean;
  onDelete: (line: QuotationLine) => void;
  methods: Tree<QuoteMethod>[];
};

function QuoteLineItem({
  line,
  isDisabled,
  onDelete,
  methods
}: QuoteLineItemProps) {
  const { t } = useLingui();
  const { quoteId, lineId } = useParams();
  if (!quoteId) throw new Error("Could not find quoteId");
  const permissions = usePermissions();

  const disclosure = useDisclosure();
  const searchDisclosure = useDisclosure();
  const expansionDisclosure = useDisclosure();

  useMount(() => {
    if (lineId === line.id) {
      disclosure.onOpen();
    }
  });

  const methodTree = methods.find((m) => m.data.quoteLineId === line.id);
  const flattenedMethods = useMemo(
    () => (methodTree ? flattenTree(methodTree) : []),
    [methodTree]
  );

  const lineName = line.itemReadableId;
  const isSelected = lineId === line.id;

  return (
    <VStack spacing={0} className="border-b">
      <HStack
        className={cn(
          "group w-full p-2 items-center hover:bg-accent/30 cursor-pointer relative",
          isSelected && "bg-accent/60 hover:bg-accent/50"
        )}
      >
        <PrefetchLink
          to={path.to.quoteLine(quoteId, line.id!)}
          onClick={() => {
            if (line.methodType === "Make to Order") disclosure.onOpen();
          }}
          className="flex min-w-0 flex-grow outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
        >
          <HStack spacing={2} className="flex-grow min-w-0 pr-10">
            <ItemThumbnail
              thumbnailPath={line.thumbnailPath}
              type={line.itemType as MethodItemType}
            />

            <VStack spacing={0} className="min-w-0">
              <HStack>
                <span className="font-semibold line-clamp-1">
                  {line.itemReadableId}
                </span>
                <div className="ml-auto">
                  <QuoteLineStatusIcon status={line.status ?? "Not Started"} />
                </div>
              </HStack>
              <span className="font-medium text-muted-foreground text-xs line-clamp-1">
                {line.customerPartId}
                {line.customerPartRevision && `-${line.customerPartRevision}`}
              </span>
            </VStack>
          </HStack>
        </PrefetchLink>
        <div className="absolute right-2 z-10">
          <HStack spacing={1}>
            {line.methodType === "Make to Order" &&
              permissions.has(Permissions.Sales.Quotes.Edit) &&
              line.status !== "No Quote" && (
                <IconButton
                  aria-label={
                    disclosure.isOpen
                      ? t`Hide details for ${lineName}`
                      : t`Show details for ${lineName}`
                  }
                  aria-expanded={disclosure.isOpen}
                  className={cn(
                    "animate md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 group-active:opacity-100 data-[state=open]:opacity-100",
                    disclosure.isOpen && "-rotate-180"
                  )}
                  icon={<LuChevronDown />}
                  size="md"
                  variant="solid"
                  onClick={(e) => {
                    e.stopPropagation();
                    disclosure.onToggle();
                  }}
                />
              )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  aria-label={t`More actions for ${lineName}`}
                  className="md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 group-active:opacity-100 data-[state=open]:opacity-100"
                  icon={<LuEllipsisVertical />}
                  size="md"
                  variant="solid"
                  onClick={(e) => e.stopPropagation()}
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem
                  shortcut={MENU_ITEM_SHORTCUTS.view}
                  asChild
                  onClick={(e) => e.stopPropagation()}
                >
                  <Link
                    to={getLinkToItemDetails(
                      line.itemType as MethodItemType,
                      line.itemId!
                    )}
                  >
                    <DropdownMenuIcon
                      icon={
                        <MethodItemTypeIcon
                          type={line.itemType as MethodItemType}
                        />
                      }
                    />
                    <Trans>View Item Master</Trans>
                  </Link>
                </DropdownMenuItem>
                {line.methodType === "Make to Order" && (
                  <>
                    <DropdownMenuItem onClick={searchDisclosure.onOpen}>
                      <DropdownMenuIcon icon={<LuSearch />} />
                      <Trans>Search</Trans>
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={expansionDisclosure.onToggle}>
                      <DropdownMenuIcon icon={<LuChevronsUpDown />} />
                      {expansionDisclosure.isOpen ? (
                        <Trans>Collapse all</Trans>
                      ) : (
                        <Trans>Expand all</Trans>
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger>
                        <DropdownMenuIcon icon={<LuDownload />} />
                        <Trans>Export</Trans>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent>
                        <DropdownMenuItem asChild>
                          <a
                            href={path.to.api.quoteBillOfMaterialsCsv(
                              line.id!,
                              false
                            )}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <DropdownMenuIcon icon={<LuTable />} />
                            <div className="flex flex-grow items-center gap-4 justify-between">
                              <span>
                                <Trans>BoM</Trans>
                              </span>
                              <Badge variant="green" className="text-xs">
                                CSV
                              </Badge>
                            </div>
                          </a>
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                          <a
                            href={path.to.api.quoteBillOfMaterialsCsv(
                              line.id!,
                              true
                            )}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <DropdownMenuIcon icon={<LuTable />} />
                            <div className="flex flex-grow items-center gap-4 justify-between">
                              <span>
                                <Trans>BoM + BoP</Trans>
                              </span>
                              <Badge variant="green" className="text-xs">
                                CSV
                              </Badge>
                            </div>
                          </a>
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                          <a
                            href={path.to.api.quoteBillOfMaterials(
                              line.id!,
                              false
                            )}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <DropdownMenuIcon icon={<LuBraces />} />
                            <div className="flex flex-grow items-center gap-4 justify-between">
                              <span>
                                <Trans>BoM</Trans>
                              </span>
                              <Badge variant="outline" className="text-xs">
                                JSON
                              </Badge>
                            </div>
                          </a>
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                          <a
                            href={path.to.api.quoteBillOfMaterials(
                              line.id!,
                              true
                            )}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <DropdownMenuIcon icon={<LuBraces />} />
                            <div className="flex flex-grow items-center gap-4 justify-between">
                              <span>
                                <Trans>BoM + BoP</Trans>
                              </span>
                              <Badge variant="outline" className="text-xs">
                                JSON
                              </Badge>
                            </div>
                          </a>
                        </DropdownMenuItem>
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  </>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  shortcut={MENU_ITEM_SHORTCUTS.delete}
                  destructive
                  disabled={
                    isDisabled ||
                    !permissions.has(Permissions.Sales.Quotes.Full)
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(line);
                  }}
                >
                  <DropdownMenuIcon icon={<LuTrash />} />
                  <Trans>Delete Line</Trans>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </HStack>
        </div>
      </HStack>
      {disclosure.isOpen &&
        line.methodType === "Make to Order" &&
        permissions.has(Permissions.Sales.Quotes.Edit) &&
        line.status !== "No Quote" && (
          <VStack className="border-b border-border p-1">
            <QuoteBoMExplorer
              methods={flattenedMethods}
              isSearchExpanded={searchDisclosure.isOpen}
              isAllExpanded={expansionDisclosure.isOpen}
            />
          </VStack>
        )}
    </VStack>
  );
}
