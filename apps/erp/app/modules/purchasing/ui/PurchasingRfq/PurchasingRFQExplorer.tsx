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
  VStack
} from "@carbon/react";
import { distinctItemText } from "@carbon/utils/items";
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
import { usePermissions, useRouteData } from "~/hooks";
import { getLinkToItemDetails } from "~/modules/items/ui/Item/ItemForm";
import { isRfqLocked } from "~/modules/purchasing/purchasing.models";
import type {
  PurchasingRFQ,
  PurchasingRFQLine
} from "~/modules/purchasing/types";
import { itemType } from "~/modules/shared/shared.models";
import type { ItemType, MethodItemType } from "~/modules/shared/types";
import { EXPLORER_SHORTCUTS } from "~/shortcuts";
import { path } from "~/utils/path";
import DeletePurchasingRFQLine from "./DeletePurchasingRFQLine";
import PurchasingRFQLineForm from "./PurchasingRFQLineForm";

export default function PurchasingRFQExplorer() {
  const { t } = useLingui();
  const { rfqId } = useParams();
  if (!rfqId) throw new Error("Could not find rfqId");
  const purchasingRfqData = useRouteData<{
    rfqSummary: PurchasingRFQ;
    lines: PurchasingRFQLine[];
  }>(path.to.purchasingRfq(rfqId));
  const permissions = usePermissions();

  const newPurchasingRFQLineDisclosure = useDisclosure();
  const deleteLineDisclosure = useDisclosure();
  const [deleteLine, setDeleteLine] = useState<PurchasingRFQLine | null>(null);

  const onDeleteLine = (line: PurchasingRFQLine) => {
    setDeleteLine(line);
    deleteLineDisclosure.onOpen();
  };

  const onDeleteCancel = () => {
    deleteLineDisclosure.onClose();
  };

  const purchasingRfqLineInitialValues = {
    purchasingRfqId: rfqId,
    description: "",
    itemId: "",
    quantity: [1],
    order: 1,
    purchaseUnitOfMeasureCode: "EA",
    inventoryUnitOfMeasureCode: "EA",
    conversionFactor: 1,
    itemType: "Item" as MethodItemType
  };

  const isDisabled = isRfqLocked(purchasingRfqData?.rfqSummary.status);

  const lines = purchasingRfqData?.lines ?? [];

  const canReorder =
    !isDisabled &&
    permissions.has(Permissions.Purchasing.Rfqs.Edit) &&
    lines.length > 1;

  const editMode = useLineOrderEditMode<PurchasingRFQLine>({
    actionPath: path.to.purchasingRfqLineOrder(rfqId),
    lines,
    getSortOrder: (line) => line.order ?? 0
  });

  return (
    <div data-purchasing-rfq-explorer>
      <VStack className="w-full h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] justify-between">
        <VStack
          className="flex-1 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
          spacing={0}
        >
          {lines.length > 0 ? (
            editMode.isEditing ? (
              <ReorderableLineList<PurchasingRFQLine>
                lines={editMode.draft}
                activeLine={editMode.activeLine}
                onDragStart={editMode.handleDragStart}
                onDragEnd={editMode.handleDragEnd}
                renderRow={(line, dragHandle) => (
                  <PurchasingRFQLineBody line={line} dragHandle={dragHandle} />
                )}
                renderOverlay={(line) => (
                  <PurchasingRFQLineBody line={line} isOverlay />
                )}
              />
            ) : (
              lines.map((line) => (
                <PurchasingRFQLineItem
                  key={line.id}
                  line={line}
                  isDisabled={isDisabled}
                  onDelete={onDeleteLine}
                />
              ))
            )
          ) : (
            <Empty>
              {permissions.has(Permissions.Purchasing.Rfqs.Edit) && (
                <Button
                  leftIcon={<LuCirclePlus />}
                  isDisabled={isDisabled}
                  variant="secondary"
                  onClick={newPurchasingRFQLineDisclosure.onOpen}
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
                  !permissions.has(Permissions.Purchasing.Rfqs.Edit)
                }
                leftIcon={<LuCirclePlus />}
                variant="secondary"
                onClick={newPurchasingRFQLineDisclosure.onOpen}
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
      {newPurchasingRFQLineDisclosure.openCount > 0 && (
        <PurchasingRFQLineForm
          key={newPurchasingRFQLineDisclosure.openCount}
          open={newPurchasingRFQLineDisclosure.isOpen}
          initialValues={purchasingRfqLineInitialValues}
          type="modal"
          onClose={newPurchasingRFQLineDisclosure.onClose}
        />
      )}
      {deleteLine && (
        <DeletePurchasingRFQLine
          isOpen={deleteLineDisclosure.isOpen}
          line={deleteLine}
          onCancel={onDeleteCancel}
        />
      )}
    </div>
  );
}

function PurchasingRFQLineBody({
  line,
  dragHandle,
  isOverlay
}: {
  line: PurchasingRFQLine;
  dragHandle?: DragHandleBindings;
  isOverlay?: boolean;
}) {
  return (
    <ReorderableRow dragHandle={dragHandle} isOverlay={isOverlay}>
      <HStack spacing={2} className="flex-grow min-w-0 p-2 pr-10">
        <ItemThumbnail
          thumbnailPath={line.thumbnailPath}
          type={line.itemType as MethodItemType}
        />
        <VStack spacing={0} className="min-w-0">
          <span className="font-semibold line-clamp-1">
            {line.itemReadableId || line.description || "Item"}
          </span>
          {distinctItemText(
            line.itemReadableId || line.description || "Item",
            line.description
          ) && (
            <span className="font-medium text-muted-foreground text-xs line-clamp-1">
              {line.description}
            </span>
          )}
        </VStack>
      </HStack>
    </ReorderableRow>
  );
}

type PurchasingRFQLineItemProps = {
  line: PurchasingRFQLine;
  isDisabled: boolean;
  onDelete: (line: PurchasingRFQLine) => void;
};

function PurchasingRFQLineItem({
  line,
  isDisabled,
  onDelete
}: PurchasingRFQLineItemProps) {
  const { t } = useLingui();
  const { rfqId, lineId } = useParams();
  if (!rfqId) throw new Error("Could not find rfqId");
  const permissions = usePermissions();

  const isSelected = lineId === line.id;

  const lineName = line.itemReadableId || line.description || "Item";

  return (
    <VStack spacing={0} className="border-b">
      <HStack
        className={cn(
          "group w-full p-2 items-center hover:bg-accent/30 cursor-pointer relative",
          isSelected && "bg-accent/60 hover:bg-accent/50 shadow-inner"
        )}
      >
        <PrefetchLink
          to={path.to.purchasingRfqLine(rfqId, line.id!)}
          className="flex min-w-0 flex-grow outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
        >
          <HStack spacing={2} className="flex-grow min-w-0 pr-10">
            <ItemThumbnail
              thumbnailPath={line.thumbnailPath}
              type={line.itemType as MethodItemType}
            />

            <VStack spacing={0} className="min-w-0">
              <span className="font-semibold line-clamp-1">{lineName}</span>
              {distinctItemText(
                line.itemReadableId || line.description || "Item",
                line.description
              ) && (
                <span className="font-medium text-muted-foreground text-xs line-clamp-1">
                  {line.description}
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
                  !permissions.has(Permissions.Purchasing.Rfqs.Full)
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(line);
                }}
              >
                <DropdownMenuIcon icon={<LuTrash />} />
                <Trans>Delete Line</Trans>
              </DropdownMenuItem>
              {line.itemId && itemType.includes(line.itemType as ItemType) && (
                <DropdownMenuItem
                  shortcut={MENU_ITEM_SHORTCUTS.view}
                  asChild
                  onClick={(e) => e.stopPropagation()}
                >
                  <Link
                    to={getLinkToItemDetails(
                      line.itemType as ItemType,
                      line.itemId
                    )}
                  >
                    <DropdownMenuIcon
                      icon={
                        <MethodItemTypeIcon type={line.itemType as ItemType} />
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
