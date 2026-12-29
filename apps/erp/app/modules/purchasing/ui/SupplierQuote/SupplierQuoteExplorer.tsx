// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  PrefetchLink,
  useDisclosure,
  useMount,
  VStack
} from "@carbon/react";
import { distinctItemText, getItemReadableId } from "@carbon/utils/items";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import {
  LuCirclePlus,
  LuEllipsisVertical,
  LuSettings2,
  LuTrash
} from "react-icons/lu";
import { Link, useParams } from "react-router";
import { Empty, ItemThumbnail, MethodItemTypeIcon } from "~/components";
import type { DragHandleBindings } from "~/components/LineReorder";
import {
  ReorderableLineList,
  ReorderableRow,
  ReorderEditBar,
  useLineOrderEditMode
} from "~/components/LineReorder";
import { useOptimisticLocation, usePermissions, useRouteData } from "~/hooks";
import { getLinkToItemDetails } from "~/modules/items/ui/Item/ItemForm";
import { isSupplierQuoteLocked } from "~/modules/purchasing/purchasing.models";
import type {
  Supplier,
  SupplierQuote,
  SupplierQuoteLine
} from "~/modules/purchasing/types";
import { itemType } from "~/modules/shared/shared.models";
import type { ItemType } from "~/modules/shared/types";
import { EXPLORER_SHORTCUTS } from "~/shortcuts";
import { useItems } from "~/stores";
import { path } from "~/utils/path";
import DeleteSupplierQuoteLine from "./DeleteSupplierQuoteLine";
import SupplierQuoteLineForm from "./SupplierQuoteLineForm";

export default function SupplierQuoteExplorer() {
  const { t } = useLingui();
  const { id } = useParams();
  if (!id) throw new Error("Could not find id");
  const routeData = useRouteData<{
    quote: SupplierQuote;
    lines: SupplierQuoteLine[];
    supplier: Supplier;
  }>(path.to.supplierQuote(id));
  const permissions = usePermissions();

  const supplierQuoteLineInitialValues = {
    supplierQuoteId: id,
    supplierQuoteLineType: "Part" as const,
    status: "Draft" as const,
    itemType: "Part" as const,
    description: "",
    itemId: "",
    quantity: [1],
    inventoryUnitOfMeasureCode: "",
    purchaseUnitOfMeasureCode: ""
  };

  const newSupplierQuoteLineDisclosure = useDisclosure();
  const deleteLineDisclosure = useDisclosure();
  const [deleteLine, setDeleteLine] = useState<SupplierQuoteLine | null>(null);
  const isLocked = isSupplierQuoteLocked(routeData?.quote?.status);
  const isDisabled =
    !permissions.has(Permissions.Purchasing.SupplierQuotes.Full) || isLocked;

  const onDeleteLine = (line: SupplierQuoteLine) => {
    setDeleteLine(line);
    deleteLineDisclosure.onOpen();
  };

  const onDeleteCancel = () => {
    deleteLineDisclosure.onClose();
  };

  const lines = routeData?.lines ?? [];
  const canReorder =
    !isDisabled &&
    permissions.has(Permissions.Purchasing.SupplierQuotes.Edit) &&
    lines.length > 1;

  const editMode = useLineOrderEditMode<SupplierQuoteLine>({
    actionPath: path.to.supplierQuoteLineOrder(id),
    lines
  });

  return (
    <>
      <VStack className="w-full h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] justify-between">
        <VStack
          className="flex-1 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
          spacing={0}
        >
          {lines.length > 0 ? (
            editMode.isEditing ? (
              <ReorderableLineList<SupplierQuoteLine>
                lines={editMode.draft}
                activeLine={editMode.activeLine}
                onDragStart={editMode.handleDragStart}
                onDragEnd={editMode.handleDragEnd}
                renderRow={(line, dragHandle) => (
                  <SupplierQuoteLineBody line={line} dragHandle={dragHandle} />
                )}
                renderOverlay={(line) => (
                  <SupplierQuoteLineBody line={line} isOverlay />
                )}
              />
            ) : (
              lines.map((line) => (
                <SupplierQuoteLineItem
                  key={line.id}
                  isDisabled={isDisabled}
                  line={line}
                  onDelete={onDeleteLine}
                />
              ))
            )
          ) : (
            <Empty>
              {permissions.has(Permissions.Purchasing.SupplierQuotes.Edit) && (
                <Button
                  isDisabled={isDisabled}
                  leftIcon={<LuCirclePlus />}
                  variant="secondary"
                  onClick={newSupplierQuoteLineDisclosure.onOpen}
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
                  isDisabled ||
                  !permissions.has(Permissions.Purchasing.SupplierQuotes.Edit)
                }
                leftIcon={<LuCirclePlus />}
                variant="secondary"
                onClick={newSupplierQuoteLineDisclosure.onOpen}
              >
                <Trans>Add Line Item</Trans>
              </Button>
              {canReorder && lines.length > 0 && (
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
      {newSupplierQuoteLineDisclosure.openCount > 0 && (
        <SupplierQuoteLineForm
          key={newSupplierQuoteLineDisclosure.openCount}
          open={newSupplierQuoteLineDisclosure.isOpen}
          initialValues={supplierQuoteLineInitialValues}
          type="modal"
          onClose={newSupplierQuoteLineDisclosure.onClose}
        />
      )}
      {deleteLine?.id && (
        <DeleteSupplierQuoteLine
          isOpen={deleteLineDisclosure.isOpen}
          line={{
            itemId: deleteLine?.itemId ?? "",
            id: deleteLine.id
          }}
          onCancel={onDeleteCancel}
        />
      )}
    </>
  );
}

function SupplierQuoteLineBody({
  line,
  dragHandle,
  isOverlay
}: {
  line: SupplierQuoteLine;
  dragHandle?: DragHandleBindings;
  isOverlay?: boolean;
}) {
  const [items] = useItems();
  const subtitle =
    line.supplierQuoteLineType === "G/L Account"
      ? "G/L Account"
      : distinctItemText(
          getItemReadableId(items, line.itemId),
          line.description
        );
  return (
    <ReorderableRow dragHandle={dragHandle} isOverlay={isOverlay}>
      <HStack spacing={2} className="flex-grow min-w-0 p-2 pr-10">
        <ItemThumbnail thumbnailPath={line.thumbnailPath} type="Part" />
        <VStack spacing={0} className="min-w-0 [&>*]:max-w-full">
          <span className="font-semibold line-clamp-1">
            {line.supplierQuoteLineType === "G/L Account"
              ? line.description || "Indirect Expense"
              : getItemReadableId(items, line.itemId)}
          </span>
          {subtitle && (
            <span className="text-muted-foreground text-xs truncate line-clamp-1">
              {subtitle}
            </span>
          )}
        </VStack>
      </HStack>
    </ReorderableRow>
  );
}

type SupplierQuoteLineItemProps = {
  line: SupplierQuoteLine;
  isDisabled: boolean;
  onDelete: (line: SupplierQuoteLine) => void;
};

function SupplierQuoteLineItem({
  line,
  isDisabled,
  onDelete
}: SupplierQuoteLineItemProps) {
  const { t } = useLingui();
  const { id, lineId } = useParams();
  if (!id) throw new Error("Could not find id");
  const [items] = useItems();
  const lineItemType = items.find((i) => i.id === line.itemId)?.type;
  const permissions = usePermissions();
  const disclosure = useDisclosure();
  const location = useOptimisticLocation();

  useMount(() => {
    if (lineId === line.id) {
      disclosure.onOpen();
    }
  });

  const isSelected =
    location.pathname === path.to.supplierQuoteLine(id, line.id!);

  const subtitle =
    line.supplierQuoteLineType === "G/L Account"
      ? "G/L Account"
      : distinctItemText(
          getItemReadableId(items, line.itemId),
          line.description
        );

  const lineName =
    line.supplierQuoteLineType === "G/L Account"
      ? line.description || "Indirect Expense"
      : getItemReadableId(items, line.itemId);

  return (
    <VStack spacing={0} className="border-b">
      <HStack
        className={cn(
          "group w-full p-2 items-center hover:bg-accent/30 cursor-pointer relative",
          isSelected && "bg-accent/60 hover:bg-accent/50"
        )}
      >
        <PrefetchLink
          to={path.to.supplierQuoteLine(id, line.id!)}
          className="flex min-w-0 flex-grow outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
        >
          <HStack spacing={2} className="flex-grow min-w-0 pr-10">
            <ItemThumbnail
              thumbnailPath={line.thumbnailPath}
              type="Part" // TODO
            />

            <VStack spacing={0} className="min-w-0 [&>*]:max-w-full">
              <span className="font-semibold line-clamp-1">{lineName}</span>
              {subtitle && (
                <span className="text-muted-foreground text-xs truncate line-clamp-1">
                  {subtitle}
                </span>
              )}
            </VStack>
          </HStack>
        </PrefetchLink>
        <div className="absolute right-2 z-10">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                aria-label={t`More actions for ${lineName}`}
                className="md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 group-active:opacity-100 data-[state=open]:opacity-100"
                icon={<LuEllipsisVertical />}
                variant="solid"
                onClick={(e) => e.stopPropagation()}
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem
                shortcut={MENU_ITEM_SHORTCUTS.delete}
                destructive
                disabled={
                  isDisabled ||
                  !permissions.has(Permissions.Purchasing.SupplierQuotes.Full)
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(line);
                }}
              >
                <DropdownMenuIcon icon={<LuTrash />} />
                <Trans>Delete Line</Trans>
              </DropdownMenuItem>

              {lineItemType && itemType.includes(lineItemType as ItemType) && (
                <DropdownMenuItem
                  shortcut={MENU_ITEM_SHORTCUTS.view}
                  asChild
                  onClick={(e) => e.stopPropagation()}
                >
                  <Link
                    to={getLinkToItemDetails(
                      lineItemType as ItemType,
                      line.itemId!
                    )}
                  >
                    <DropdownMenuIcon
                      icon={
                        <MethodItemTypeIcon type={lineItemType as ItemType} />
                      }
                    />
                    <Trans>View Item Master</Trans>
                  </Link>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </HStack>
    </VStack>
  );
}
