// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { DateTimePicker, Hidden, Submit, ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Button,
  Count,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  Input,
  InputGroup,
  InputLeftElement,
  MENU_ITEM_SHORTCUTS,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ScrollArea,
  Skeleton,
  toast,
  useDisclosure,
  VStack,
  EditIcon
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { useState } from "react";
import { flushSync } from "react-dom";
import {
  LuBox,
  LuChevronRight,
  LuCircleCheck,
  LuCirclePlus,
  LuClock,
  LuEllipsisVertical,
  LuSearch,
  LuTrash
} from "react-icons/lu";
import { Link, useParams } from "react-router";
import { Employee, TextArea, WorkCenter } from "~/components/Form";
import { ConfirmDelete } from "~/components/Modals";
import { LevelLine } from "~/components/TreeView";
import { usePermissions, useRouteData } from "~/hooks";
import { getLinkToItemDetails } from "~/modules/items/ui/Item/ItemForm";
import {
  isMaintenanceDispatchLocked,
  maintenanceDispatchEventValidator
} from "~/modules/resources/resources.models";
import type {
  MaintenanceDispatchDetail,
  MaintenanceDispatchEvent,
  MaintenanceDispatchItem
} from "~/modules/resources/types";
import type { MethodItemType } from "~/modules/shared/types";
import type { action as editEventAction } from "~/routes/x+/maintenance+/$dispatchId.event.$eventId";
import type { action as newEventAction } from "~/routes/x+/maintenance+/$dispatchId.event.new";
import { useItems } from "~/stores/items";
import { path } from "~/utils/path";
import { MaintenanceAddPartModal } from "./MaintenanceAddPartModal";

export type MaintenanceExplorerNode = {
  key: "items" | "events";
  name: string;
  pluralName: string;
  children: MaintenanceExplorerChild[];
};

export type MaintenanceExplorerChild =
  | (MaintenanceDispatchItem & { type: "item" })
  | (MaintenanceDispatchEvent & { type: "event" });

export function MaintenanceDispatchExplorerSkeleton() {
  return (
    <div className="flex flex-col gap-1 w-full">
      <Skeleton className="h-7 w-full" />
      <Skeleton className="h-7 w-full" />
      <Skeleton className="h-7 w-3/4" />
    </div>
  );
}

export function MaintenanceDispatchExplorer({
  items,
  events
}: {
  items: MaintenanceDispatchItem[];
  events: MaintenanceDispatchEvent[];
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const { dispatchId } = useParams();
  if (!dispatchId) throw new Error("dispatchId not found");

  const routeData = useRouteData<{
    dispatch: MaintenanceDispatchDetail;
  }>(path.to.maintenanceDispatch(dispatchId));
  const isLocked = isMaintenanceDispatchLocked(routeData?.dispatch?.status);

  const [filterText, setFilterText] = useState("");
  const deleteDisclosure = useDisclosure();
  const editDisclosure = useDisclosure();
  const [selectedChild, setSelectedChild] =
    useState<MaintenanceExplorerChild | null>(null);

  const onDelete = (child: MaintenanceExplorerChild) => {
    flushSync(() => {
      setSelectedChild(child);
    });
    deleteDisclosure.onOpen();
  };

  const onDeleteCancel = () => {
    deleteDisclosure.onClose();
  };

  const onEdit = (child: MaintenanceExplorerChild) => {
    flushSync(() => {
      setSelectedChild(child);
    });
    editDisclosure.onOpen();
  };

  const onEditClose = () => {
    editDisclosure.onClose();
  };

  const getDeleteAction = () => {
    if (!selectedChild) return "";
    if (selectedChild.type === "item") {
      return path.to.deleteMaintenanceDispatchItem(
        dispatchId,
        selectedChild.id
      );
    }
    return path.to.deleteMaintenanceDispatchEvent(dispatchId, selectedChild.id);
  };

  const getDeleteName = () => {
    if (!selectedChild) return "";
    if (selectedChild.type === "item") {
      return selectedChild.item?.name ?? "Item";
    }
    return selectedChild.startTime
      ? new Date(selectedChild.startTime).toLocaleString(locale)
      : "Timecard";
  };

  const tree: MaintenanceExplorerNode[] = [
    {
      key: "items",
      name: "Item",
      pluralName: "Items",
      children: items.map((item) => ({ ...item, type: "item" as const }))
    },
    {
      key: "events",
      name: "Timecard",
      pluralName: "Timecards",
      children: events.map((event) => ({ ...event, type: "event" as const }))
    }
  ];

  return (
    <ScrollArea className="h-full">
      <VStack className="px-2">
        <HStack className="w-full py-2">
          <InputGroup size="sm" className="flex flex-grow">
            <InputLeftElement>
              <LuSearch className="h-4 w-4" />
            </InputLeftElement>
            <Input
              aria-label={t`Search maintenance dispatches`}
              placeholder={t`Search...`}
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
          </InputGroup>
        </HStack>
        <VStack spacing={0}>
          {tree.map((node) => (
            <MaintenanceExplorerItem
              key={node.key}
              node={node}
              filterText={filterText}
              dispatchId={dispatchId}
              isLocked={isLocked}
              onDelete={onDelete}
              onEdit={onEdit}
            />
          ))}
        </VStack>
      </VStack>
      {selectedChild?.id && (
        <ConfirmDelete
          action={getDeleteAction()}
          name={getDeleteName()}
          text={`Are you sure you want to remove this ${
            selectedChild.type === "item" ? "item" : "timecard"
          }?`}
          isOpen={deleteDisclosure.isOpen}
          onCancel={onDeleteCancel}
          onSubmit={onDeleteCancel}
        />
      )}
      {selectedChild?.id && selectedChild.type === "event" && (
        <EditTimecardModal
          open={editDisclosure.isOpen}
          onClose={onEditClose}
          dispatchId={dispatchId}
          event={selectedChild}
        />
      )}
    </ScrollArea>
  );
}

function MaintenanceExplorerItem({
  node,
  filterText,
  dispatchId,
  isLocked,
  onDelete,
  onEdit
}: {
  node: MaintenanceExplorerNode;
  filterText: string;
  dispatchId: string;
  isLocked: boolean;
  onDelete: (child: MaintenanceExplorerChild) => void;
  onEdit: (child: MaintenanceExplorerChild) => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const [isExpanded, setIsExpanded] = useState(
    node.children.length > 0 && node.children.length < 10
  );
  const newModal = useDisclosure();
  const permissions = usePermissions();

  const filteredChildren = node.children.filter((child) => {
    const searchText = getChildSearchText(child, locale);
    return searchText.toLowerCase().includes(filterText.toLowerCase());
  });

  return (
    <>
      <div className="flex h-8 items-center overflow-hidden rounded-sm px-2 gap-2 text-sm w-full hover:bg-accent">
        <button
          type="button"
          aria-expanded={isExpanded}
          className="flex flex-grow cursor-pointer items-center overflow-hidden font-medium"
          onClick={(e) => {
            e.stopPropagation();
            setIsExpanded(!isExpanded);
          }}
        >
          <div className="h-8 w-4 flex items-center justify-center">
            <LuChevronRight
              className={cn("size-4", isExpanded && "rotate-90")}
            />
          </div>
          <div className="flex flex-grow items-center justify-between gap-2">
            <span>{node.pluralName}</span>
            {filteredChildren.length > 0 && (
              <Count count={filteredChildren.length} />
            )}
          </div>
        </button>
        {permissions.has(Permissions.Resources.Dispatches.Edit) &&
          !isLocked && (
            <IconButton
              aria-label={t`Add`}
              size="sm"
              variant="ghost"
              icon={<LuCirclePlus />}
              className="ml-auto"
              onClick={newModal.onOpen}
            />
          )}
      </div>

      {isExpanded && (
        <div className="flex flex-col w-full px-2">
          {node.children.length === 0 ? (
            <div className="flex h-8 items-center overflow-hidden rounded-sm px-2 gap-4">
              <LevelLine isSelected={false} />
              <div className="text-xs text-muted-foreground">
                No {node.name.toLowerCase()} found
              </div>
            </div>
          ) : (
            filteredChildren.map((child) => (
              <MaintenanceExplorerChildItem
                key={child.id}
                child={child}
                nodeKey={node.key}
                dispatchId={dispatchId}
                isLocked={isLocked}
                onDelete={onDelete}
                onEdit={onEdit}
              />
            ))
          )}
        </div>
      )}

      {node.key === "items" && (
        <MaintenanceAddPartModal
          open={newModal.isOpen}
          dispatchId={dispatchId}
          onClose={newModal.onClose}
        />
      )}
      {node.key === "events" && (
        <NewTimecardModal
          open={newModal.isOpen}
          onClose={newModal.onClose}
          dispatchId={dispatchId}
        />
      )}
    </>
  );
}

function MaintenanceExplorerChildItem({
  child,
  nodeKey,
  dispatchId,
  isLocked,
  onDelete,
  onEdit
}: {
  child: MaintenanceExplorerChild;
  nodeKey: MaintenanceExplorerNode["key"];
  dispatchId: string;
  isLocked: boolean;
  onDelete: (child: MaintenanceExplorerChild) => void;
  onEdit: (child: MaintenanceExplorerChild) => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const [items] = useItems();
  const link = getChildLink(child, items);
  const icon = getChildIcon(child);
  const label = getChildLabel(child, locale);
  const permissions = usePermissions();

  const content = (
    <div className="flex pr-7 h-8 cursor-pointer items-center overflow-hidden rounded-sm px-1 gap-2 text-sm hover:bg-accent w-full font-medium whitespace-nowrap">
      <LevelLine isSelected={false} />
      <div className="flex flex-grow items-center gap-2">
        {icon}
        <span className="truncate">{label}</span>
      </div>
      {child.type === "item" && <Count count={child.quantity ?? 0} />}
    </div>
  );

  return (
    <div className="group/child relative flex w-full">
      {link ? (
        <Link to={link} className="flex w-full">
          {content}
        </Link>
      ) : (
        <div className="flex w-full">{content}</div>
      )}
      {permissions.has(Permissions.Resources.Dispatches.Edit) && !isLocked && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              aria-label={t`Options`}
              icon={<LuEllipsisVertical />}
              variant="ghost"
              size="sm"
              className="absolute right-1 top-1 flex-shrink-0 md:opacity-0 group-hover/child:opacity-100 group-focus-within/child:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 text-foreground/70 hover:text-foreground"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {child.type === "event" && (
              <DropdownMenuItem
                shortcut={MENU_ITEM_SHORTCUTS.edit}
                onSelect={() => {
                  onEdit(child);
                }}
              >
                <DropdownMenuIcon icon={<EditIcon />} />
                <Trans>Edit</Trans>
              </DropdownMenuItem>
            )}
            {permissions.has(Permissions.Resources.Dispatches.Full) && (
              <DropdownMenuItem
                shortcut={MENU_ITEM_SHORTCUTS.delete}
                destructive
                onSelect={() => {
                  onDelete(child);
                }}
              >
                <DropdownMenuIcon icon={<LuTrash />} />
                <Trans>Delete</Trans>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

function NewTimecardModal({
  open,
  onClose,
  dispatchId
}: {
  open: boolean;
  onClose: () => void;
  dispatchId: string;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent>
        <NewTimecardBody onClose={onClose} dispatchId={dispatchId} />
      </ModalContent>
    </Modal>
  );
}

function NewTimecardBody({
  onClose,
  dispatchId
}: {
  onClose: () => void;
  dispatchId: string;
}) {
  const { t } = useLingui();
  const fetcher = useAction<typeof newEventAction>({
    onSuccess: ({ data }) => {
      if (data?.warning) toast.error(data.warning);
      onClose();
    }
  });

  return (
    <ValidatedForm
      method="post"
      action={path.to.newMaintenanceDispatchEvent(dispatchId)}
      validator={maintenanceDispatchEventValidator}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Add Timecard</Trans>
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Hidden name="maintenanceDispatchId" value={dispatchId} />
        <VStack spacing={4}>
          <Employee name="employeeId" label={t`Employee`} />
          <WorkCenter
            name="workCenterId"
            label={t`Work Center`}
            termId="work-center"
          />
          <DateTimePicker name="startTime" label={t`Start Time`} />
          <DateTimePicker name="endTime" label={t`End Time`} />
          <TextArea name="notes" label={t`Notes`} />
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Submit>
          <Trans>Add</Trans>
        </Submit>
      </ModalFooter>
    </ValidatedForm>
  );
}

function EditTimecardModal({
  open,
  onClose,
  dispatchId,
  event
}: {
  open: boolean;
  onClose: () => void;
  dispatchId: string;
  event: MaintenanceDispatchEvent & { type: "event" };
}) {
  const { t } = useLingui();
  const fetcher = useAction<typeof editEventAction>({
    onSuccess: ({ data }) => {
      if (data?.warning) toast.error(data.warning);
      onClose();
    }
  });

  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent>
        <ValidatedForm
          method="post"
          action={path.to.editMaintenanceDispatchEvent(dispatchId, event.id)}
          validator={maintenanceDispatchEventValidator}
          fetcher={fetcher}
          defaultValues={{
            maintenanceDispatchId: dispatchId,
            employeeId: event.employee?.id,
            workCenterId: event.workCenter?.id,
            startTime: event.startTime,
            endTime: event.endTime ?? undefined,
            notes: event.notes ?? undefined
          }}
        >
          <ModalHeader>
            <ModalTitle>
              <Trans>Edit Timecard</Trans>
            </ModalTitle>
          </ModalHeader>
          <ModalBody>
            <Hidden name="maintenanceDispatchId" value={dispatchId} />
            <VStack spacing={4}>
              <Employee name="employeeId" label={t`Employee`} />
              <WorkCenter
                name="workCenterId"
                label={t`Work Center`}
                termId="work-center"
              />
              <DateTimePicker name="startTime" label={t`Start Time`} />
              <DateTimePicker name="endTime" label={t`End Time`} />
              <TextArea name="notes" label={t`Notes`} />
            </VStack>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Submit>
              <Trans>Save</Trans>
            </Submit>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}

function getChildIcon(child: MaintenanceExplorerChild) {
  switch (child.type) {
    case "item":
      return <LuBox className="text-blue-500" />;
    case "event":
      // Blue clock for open (no end time), green check for completed (has end time)
      if (child.endTime) {
        return <LuCircleCheck className="text-green-500" />;
      }
      return <LuClock className="text-blue-500" />;
    default:
      return null;
  }
}

function getChildLabel(
  child: MaintenanceExplorerChild,
  locale?: string
): string {
  switch (child.type) {
    case "item":
      return child.item?.name ?? child.itemId;
    case "event": {
      const employeeName = child.employee?.fullName;
      const timeLabel = child.startTime
        ? formatDate(
            child.startTime,
            { dateStyle: "medium", timeStyle: "short" },
            locale
          )
        : "Timecard";
      return employeeName ? `${employeeName} - ${timeLabel}` : timeLabel;
    }
    default:
      return "";
  }
}

function getChildSearchText(
  child: MaintenanceExplorerChild,
  locale?: string
): string {
  switch (child.type) {
    case "item":
      return child.item?.name ?? child.itemId;
    case "event": {
      const parts = [
        child.employee?.fullName,
        child.notes,
        child.startTime
          ? new Date(child.startTime).toLocaleString(locale)
          : null
      ].filter(Boolean);
      return parts.join(" ");
    }
    default:
      return "";
  }
}

function getChildLink(
  child: MaintenanceExplorerChild,
  items: ReturnType<typeof useItems>[0]
): string | null {
  switch (child.type) {
    case "item": {
      const item = items.find((i) => i.id === child.itemId);
      if (!item) return null;
      return getLinkToItemDetails(item.type as MethodItemType, child.itemId);
    }
    default:
      return null;
  }
}

export default MaintenanceDispatchExplorer;
