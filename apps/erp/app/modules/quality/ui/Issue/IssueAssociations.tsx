// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { anyOf } from "@carbon/database/access";
import { Combobox, Hidden, Number, Submit, ValidatedForm } from "@carbon/form";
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
  toastError,
  useDisclosure,
  useMount,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { getItemReadableId } from "@carbon/utils/items";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { flushSync } from "react-dom";
import { AiOutlinePartition } from "react-icons/ai";
import {
  LuChevronRight,
  LuCirclePlay,
  LuCirclePlus,
  LuClipboardCheck,
  LuContainer,
  LuEllipsisVertical,
  LuFileText,
  LuGitPullRequestArrow,
  LuHandCoins,
  LuQrCode,
  LuSearch,
  LuShoppingCart,
  LuSquareUser,
  LuTrash,
  LuTruck,
  LuUndo2
} from "react-icons/lu";
import { RiProgress8Line } from "react-icons/ri";
import { Link, useParams } from "react-router";
import { Customer, Item, Supplier } from "~/components/Form";
import { ConfirmDelete } from "~/components/Modals";
import { LevelLine } from "~/components/TreeView";
import { usePermissions } from "~/hooks";
import { ChangeNoticeStatus } from "~/modules/items/ui/ChangeNotice";
import { issueAssociationValidator } from "~/modules/quality/quality.models";
import type {
  IssueAssociationKey,
  IssueAssociationNode
} from "~/modules/quality/types";
import type { MethodItemType } from "~/modules/shared/types";
import type { action as associationAction } from "~/routes/x+/issue+/$id.association.new";
import { useItems } from "~/stores";
import { path } from "~/utils/path";

export function IssueAssociationsSkeleton() {
  return (
    <div className="flex flex-col gap-1 w-full">
      <Skeleton className="h-7 w-full" />
      <Skeleton className="h-7 w-full" />
      <Skeleton className="h-7 w-3/4" />
      <Skeleton className="h-7 w-1/2" />
    </div>
  );
}

export function IssueAssociationsTree({
  tree,
  nonConformanceId,
  items
}: {
  tree: IssueAssociationNode[];
  nonConformanceId: string;
  items?: string[];
}) {
  const { t } = useLingui();
  const [filterText, setFilterText] = useState("");
  const deleteDisclosure = useDisclosure();
  const [selectedChild, setSelectedChild] = useState<
    IssueAssociationNode["children"][number] | null
  >(null);

  const onDelete = (child: IssueAssociationNode["children"][number]) => {
    flushSync(() => {
      setSelectedChild(child);
    });
    deleteDisclosure.onOpen();
  };

  const onDeleteCancel = () => {
    deleteDisclosure.onClose();
  };

  return (
    <ScrollArea className="h-full">
      <VStack className="px-2">
        <HStack className="w-full py-2">
          <InputGroup size="sm" className="flex flex-grow">
            <InputLeftElement>
              <LuSearch className="h-4 w-4" />
            </InputLeftElement>
            <Input
              aria-label={t`Search associations`}
              placeholder={t`Search...`}
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
          </InputGroup>
        </HStack>
        <VStack spacing={0}>
          {tree
            .sort((a, b) => a.name.localeCompare(b.name))
            .filter((node) => {
              if (
                node.key === "trackedEntities" &&
                (!Array.isArray(items) || items.length == 0)
              ) {
                return false;
              }

              return true;
            })
            .map((node) => (
              <IssueAssociationItem
                key={node.key}
                filterText={filterText}
                items={items}
                node={node}
                nonConformanceId={nonConformanceId}
                onDelete={onDelete}
              />
            ))}
        </VStack>
      </VStack>
      {selectedChild?.id && (
        <ConfirmDelete
          action={path.to.deleteIssueAssociation(
            nonConformanceId,
            selectedChild.type,
            selectedChild.id
          )}
          name={`${selectedChild?.documentReadableId ?? ""}`}
          text={`Are you sure you want to deactivate the association with ${selectedChild?.documentReadableId}?`}
          isOpen={deleteDisclosure.isOpen}
          onCancel={onDeleteCancel}
          onSubmit={onDeleteCancel}
        />
      )}
    </ScrollArea>
  );
}

export function IssueAssociationItem({
  node,
  filterText,
  nonConformanceId,
  items,
  onDelete
}: {
  node: IssueAssociationNode;
  filterText: string;
  nonConformanceId: string;
  items?: string[];
  onDelete: (child: IssueAssociationNode["children"][number]) => void;
}) {
  const newAssociationModal = useDisclosure();
  const [isExpanded, setIsExpanded] = useState(
    node.children.length > 0 && node.children.length < 10
  );
  const { t } = useLingui();
  const permissions = usePermissions();

  if (!permissions.has(anyOf(node.pages, "View"))) {
    return null;
  }

  const filteredChildren = node.children.filter((child) =>
    child.documentReadableId.toLowerCase().includes(filterText.toLowerCase())
  );

  return (
    <>
      <div className="flex h-8 items-center overflow-hidden rounded-sm px-2 gap-2 text-sm w-full hover:bg-accent">
        <button
          aria-expanded={isExpanded}
          type="button"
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
        {!node.readOnly && permissions.has(anyOf(node.pages, "Create")) && (
          <IconButton
            aria-label={t`Add ${node.pluralName}`}
            size="sm"
            variant="ghost"
            icon={<LuCirclePlus />}
            className="ml-auto"
            onClick={() => {
              newAssociationModal.onOpen();
            }}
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
            filteredChildren.map((child, index) => (
              <div
                key={index}
                className="group/association relative flex w-full"
              >
                <Link
                  to={getAssociationLink(child, node.key)}
                  className={cn(
                    "flex h-8 cursor-pointer items-center overflow-hidden rounded-sm px-1 gap-2 text-sm hover:bg-accent w-full font-medium whitespace-nowrap",
                    // Read-only rows have no ⋮ button, so they keep that space.
                    node.readOnly ? "pr-1" : "pr-7"
                  )}
                >
                  <LevelLine isSelected={false} className="shrink-0" />
                  <div className="flex flex-grow min-w-0 justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2 [&>svg]:shrink-0">
                      {getAssociationIcon(node.key)}
                      <span className="truncate">
                        {child.documentReadableId}
                      </span>
                    </div>
                    {node.key === "items" && (
                      <Count count={child.quantity ?? 0} />
                    )}
                    {node.key === "changeNotices" && child.status && (
                      <div className="shrink-0">
                        <ChangeNoticeStatus status={child.status} />
                      </div>
                    )}
                  </div>
                </Link>
                {!node.readOnly &&
                  permissions.has(anyOf(node.pages, "Full")) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <IconButton
                          aria-label={t`Options`}
                          icon={<LuEllipsisVertical />}
                          variant="ghost"
                          size="sm"
                          className="absolute right-1 top-1 flex-shrink-0 md:opacity-0 group-hover/association:opacity-100 group-focus-within/association:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 text-foreground/70 hover:text-foreground"
                        />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent>
                        <DropdownMenuItem
                          shortcut={MENU_ITEM_SHORTCUTS.delete}
                          destructive
                          onSelect={() => {
                            onDelete(child);
                          }}
                        >
                          <DropdownMenuIcon icon={<LuTrash />} />
                          <Trans>Delete Association</Trans>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
              </div>
            ))
          )}
        </div>
      )}
      {!node.readOnly && (
        <NewAssociationModal
          open={newAssociationModal.isOpen}
          onClose={newAssociationModal.onClose}
          type={node.key}
          name={node.name}
          items={items}
        />
      )}
    </>
  );
}

function getAssociationIcon(key: IssueAssociationNode["key"]) {
  switch (key) {
    case "items":
      return <AiOutlinePartition />;
    case "customers":
      return <LuSquareUser />;
    case "suppliers":
      return <LuContainer />;
    case "jobOperations":
      return <LuCirclePlay className="text-amber-600" />;
    case "purchaseOrderLines":
      return <LuShoppingCart className="text-blue-600" />;
    case "salesOrderLines":
      return <RiProgress8Line className="text-green-600" />;
    case "shipmentLines":
      return <LuTruck className="text-indigo-600" />;
    case "receiptLines":
      return <LuHandCoins className="text-red-600" />;
    case "salesReturnOrderLines":
      return <LuUndo2 className="text-green-600" />;
    case "purchaseReturnOrderLines":
      return <LuUndo2 className="text-blue-600" />;
    case "trackedEntities":
      return <LuQrCode />;
    case "inspections":
      return <LuClipboardCheck className="text-teal-600" />;
    case "changeNotices":
      return <LuGitPullRequestArrow className="text-purple-600" />;
    default:
      return <LuFileText />;
  }
}

function NewItemAssociation() {
  const { t } = useLingui();
  const [itemType, setItemType] = useState<MethodItemType | "Item">("Item");
  const onTypeChange = (t: MethodItemType | "Item") => {
    setItemType(t as MethodItemType);
  };

  return (
    <>
      <Item
        name="id"
        label={itemType}
        type={itemType}
        onTypeChange={onTypeChange}
      />
      <Number
        name="quantity"
        label={t`Quantity`}
        minValue={0}
        defaultValue={0}
      />
    </>
  );
}

function NewCustomerAssociation() {
  const { t } = useLingui();
  return (
    <>
      <Customer name="id" label={t`Customer`} />
    </>
  );
}

function NewSupplierAssociation() {
  const { t } = useLingui();
  return (
    <>
      <Supplier name="id" label={t`Supplier`} />
    </>
  );
}

function NewJobOperationAssociation({ items }: { items?: string[] }) {
  const { t } = useLingui();
  const [jobs, setJobs] = useState<{ label: string; value: string }[]>([]);

  const [jobsAreLoading, setJobsAreLoading] = useState(true);
  const [jobOperations, setJobOperations] = useState<
    { label: string; value: string }[]
  >([]);
  const [jobOperationsAreLoading, setJobOperationsAreLoading] = useState(false);

  const { carbon } = useCarbon();

  async function fetchJobs() {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }
    const { data, error } = await carbon.from("job").select("id, jobId");
    if (error) {
      toastError(t`Failed to load jobs`, error);
    }
    setJobs(data?.map((job) => ({ label: job.jobId, value: job.id })) ?? []);
    setJobsAreLoading(false);
  }

  async function fetchJobOperations(jobId: string) {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }
    const { data, error } = await carbon
      .from("jobOperation")
      .select("id, description")
      .eq("jobId", jobId);

    if (error) {
      toastError(t`Failed to load job operations`, error);
    }

    setJobOperations(
      data?.map((job) => ({ label: job.description ?? "", value: job.id })) ??
        []
    );
    setJobOperationsAreLoading(false);
  }

  useMount(() => {
    fetchJobs();
  });

  return (
    <>
      <Combobox
        name="id"
        label={t`Job`}
        options={jobs}
        isLoading={jobsAreLoading}
        onChange={(value) => {
          if (value) {
            flushSync(() => {
              setJobOperationsAreLoading(true);
            });
            fetchJobOperations(value.value);
          } else {
            setJobOperations([]);
          }
        }}
      />
      <Combobox
        name="lineId"
        label={t`Job Operation`}
        options={jobOperations}
        isLoading={jobOperationsAreLoading}
      />
    </>
  );
}

function NewPurchaseOrderLineAssociation({ items }: { items?: string[] }) {
  const { t } = useLingui();
  const [purchaseOrders, setPurchaseOrders] = useState<
    { label: string; value: string }[]
  >([]);
  const [purchaseOrdersAreLoading, setPurchaseOrdersAreLoading] =
    useState(true);
  const [purchaseOrderLines, setPurchaseOrderLines] = useState<
    { label: string; value: string }[]
  >([]);
  const [purchaseOrderLinesAreLoading, setPurchaseOrderLinesAreLoading] =
    useState(false);
  const { carbon } = useCarbon();

  async function fetchPurchaseOrders() {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }
    const { data, error } = await carbon
      .from("purchaseOrder")
      .select("id, purchaseOrderId");

    if (error) {
      toastError(t`Failed to load purchase orders`, error);
      return;
    }

    setPurchaseOrders(
      data?.map((po) => ({
        label: po.purchaseOrderId ?? "",
        value: po.id
      })) ?? []
    );
    setPurchaseOrdersAreLoading(false);
  }

  async function fetchPurchaseOrderLines(purchaseOrderId: string) {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }

    if (!purchaseOrderId) {
      setPurchaseOrderLines([]);
      setPurchaseOrderLinesAreLoading(false);
      return;
    }

    let query = carbon
      .from("purchaseOrderLine")
      .select("id, itemId, item!purchaseOrderLine_itemId_fkey(name)")
      .eq("purchaseOrderId", purchaseOrderId);

    if (items) {
      query = query.in("itemId", items);
    }

    const { data, error } = await query;

    if (error) {
      toastError(t`Failed to load purchase order lines`, error);
    }

    setPurchaseOrderLines(
      data?.map((line) => ({
        label: line.item?.name ?? `Line ${line.id}`,
        value: line.id
      })) ?? []
    );
    setPurchaseOrderLinesAreLoading(false);
  }

  useMount(() => {
    fetchPurchaseOrders();
  });

  return (
    <>
      <Combobox
        name="id"
        label={t`Purchase Order`}
        options={purchaseOrders}
        isLoading={purchaseOrdersAreLoading}
        onChange={(value) => {
          if (value) {
            flushSync(() => {
              setPurchaseOrderLinesAreLoading(true);
            });
            fetchPurchaseOrderLines(value.value);
          } else {
            setPurchaseOrderLines([]);
          }
        }}
      />
      <Combobox
        name="lineId"
        label={t`Purchase Order Line`}
        options={purchaseOrderLines}
        isLoading={purchaseOrderLinesAreLoading}
      />
    </>
  );
}

function NewSalesOrderLineAssociation({ items }: { items?: string[] }) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const [salesOrders, setSalesOrders] = useState<
    { label: string; value: string }[]
  >([]);
  const [salesOrdersAreLoading, setSalesOrdersAreLoading] = useState(true);
  const [salesOrderLines, setSalesOrderLines] = useState<
    { label: string; value: string }[]
  >([]);
  const [salesOrderLinesAreLoading, setSalesOrderLinesAreLoading] =
    useState(false);

  async function fetchSalesOrders() {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }
    const { data, error } = await carbon
      .from("salesOrder")
      .select("id, salesOrderId");

    if (error) {
      toastError(t`Failed to load sales orders`, error);
    }

    setSalesOrders(
      data?.map((order) => ({
        label: order.salesOrderId ?? "",
        value: order.id
      })) ?? []
    );
    setSalesOrdersAreLoading(false);
  }

  async function fetchSalesOrderLines(salesOrderId: string) {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }

    if (!salesOrderId) {
      setSalesOrderLines([]);
      setSalesOrderLinesAreLoading(false);
      return;
    }

    let query = carbon
      .from("salesOrderLine")
      .select("id, itemId, item(name)")
      .eq("salesOrderId", salesOrderId);

    if (items) {
      query = query.in("itemId", items);
    }

    const { data, error } = await query;

    if (error) {
      toastError(t`Failed to load sales order lines`, error);
    }

    setSalesOrderLines(
      data?.map((line) => ({
        label: line.item?.name ?? `Line ${line.id}`,
        value: line.id
      })) ?? []
    );
    setSalesOrderLinesAreLoading(false);
  }

  useMount(() => {
    fetchSalesOrders();
  });

  return (
    <>
      <Combobox
        name="id"
        label={t`Sales Order`}
        options={salesOrders}
        isLoading={salesOrdersAreLoading}
        onChange={(value) => {
          if (value) {
            flushSync(() => {
              setSalesOrderLinesAreLoading(true);
            });
            fetchSalesOrderLines(value.value);
          } else {
            setSalesOrderLines([]);
          }
        }}
      />
      <Combobox
        name="lineId"
        label={t`Sales Order Line`}
        options={salesOrderLines}
        isLoading={salesOrderLinesAreLoading}
      />
    </>
  );
}

function NewShipmentLineAssociation({ items }: { items?: string[] }) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const [storedItems] = useItems();
  const [shipments, setShipments] = useState<
    { label: string; value: string }[]
  >([]);
  const [shipmentsAreLoading, setShipmentsAreLoading] = useState(true);
  const [shipmentLines, setShipmentLines] = useState<
    { label: string; value: string }[]
  >([]);
  const [shipmentLinesAreLoading, setShipmentLinesAreLoading] = useState(false);

  async function fetchShipments() {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }
    const { data, error } = await carbon
      .from("shipment")
      .select("id, shipmentId");

    if (error) {
      toastError(t`Failed to load shipments`, error);
    }

    setShipments(
      data?.map((shipment) => ({
        label: `Shipment ${shipment.shipmentId}`,
        value: shipment.id
      })) ?? []
    );
    setShipmentsAreLoading(false);
  }

  async function fetchShipmentLines(shipmentId: string) {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }

    let query = carbon
      .from("shipmentLine")
      .select("id, itemId")
      .eq("shipmentId", shipmentId);

    if (items) {
      query = query.in("itemId", items);
    }

    const { data, error } = await query;

    if (error) {
      toastError(t`Failed to load shipment lines`, error);
    }

    setShipmentLines(
      data?.map((line) => ({
        label: getItemReadableId(storedItems, line.itemId) ?? `Line ${line.id}`,
        value: line.id
      })) ?? []
    );
    setShipmentLinesAreLoading(false);
  }

  useMount(() => {
    fetchShipments();
  });

  return (
    <>
      <Combobox
        name="id"
        label={t`Shipment`}
        options={shipments}
        isLoading={shipmentsAreLoading}
        onChange={(value) => {
          if (value) {
            flushSync(() => {
              setShipmentLinesAreLoading(true);
            });
            fetchShipmentLines(value.value);
          } else {
            setShipmentLines([]);
          }
        }}
      />
      <Combobox
        name="lineId"
        label={t`Shipment Line`}
        options={shipmentLines}
        isLoading={shipmentLinesAreLoading}
      />
    </>
  );
}

function NewReceiptLineAssociation({ items }: { items?: string[] }) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const [storedItems] = useItems();
  const [receipts, setReceipts] = useState<{ label: string; value: string }[]>(
    []
  );
  const [receiptsAreLoading, setReceiptsAreLoading] = useState(true);
  const [receiptLines, setReceiptLines] = useState<
    { label: string; value: string }[]
  >([]);
  const [receiptLinesAreLoading, setReceiptLinesAreLoading] = useState(false);

  async function fetchReceipts() {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }
    const { data, error } = await carbon
      .from("receipt")
      .select("id, receiptId");

    if (error) {
      toastError(t`Failed to load receipts`, error);
    }

    setReceipts(
      data?.map((receipt) => ({
        label: `Receipt ${receipt.receiptId}`,
        value: receipt.id
      })) ?? []
    );
    setReceiptsAreLoading(false);
  }

  async function fetchReceiptLines(receiptId: string) {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }

    let query = carbon
      .from("receiptLine")
      .select("id, itemId")
      .eq("receiptId", receiptId);

    if (items) {
      query = query.in("itemId", items);
    }

    const { data, error } = await query;

    if (error) {
      toastError(t`Failed to load receipt lines`, error);
    }

    setReceiptLines(
      data?.map((line) => ({
        label: getItemReadableId(storedItems, line.itemId) ?? `Line ${line.id}`,
        value: line.id
      })) ?? []
    );
    setReceiptLinesAreLoading(false);
  }

  useMount(() => {
    fetchReceipts();
  });

  return (
    <>
      <Combobox
        name="id"
        label={t`Receipt`}
        options={receipts}
        isLoading={receiptsAreLoading}
        onChange={(value) => {
          if (value) {
            flushSync(() => {
              setReceiptLinesAreLoading(true);
            });
            fetchReceiptLines(value.value);
          } else {
            setReceiptLines([]);
          }
        }}
      />
      <Combobox
        name="documentLineId"
        label={t`Receipt Line`}
        options={receiptLines}
        isLoading={receiptLinesAreLoading}
      />
    </>
  );
}

function NewSalesReturnOrderLineAssociation({ items }: { items?: string[] }) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const [salesReturnOrders, setSalesReturnOrders] = useState<
    { label: string; value: string }[]
  >([]);
  const [salesReturnOrdersAreLoading, setSalesReturnOrdersAreLoading] =
    useState(true);
  const [salesReturnOrderLines, setSalesReturnOrderLines] = useState<
    { label: string; value: string }[]
  >([]);
  const [salesReturnOrderLinesAreLoading, setSalesReturnOrderLinesAreLoading] =
    useState(false);

  async function fetchSalesReturnOrders() {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }
    const { data, error } = await carbon
      .from("salesReturnOrders")
      .select("id, salesReturnOrderId");

    if (error) {
      toastError(t`Failed to load RMAs`, error);
    }

    setSalesReturnOrders(
      data?.map((order) => ({
        label: order.salesReturnOrderId ?? "",
        value: order.id ?? ""
      })) ?? []
    );
    setSalesReturnOrdersAreLoading(false);
  }

  async function fetchSalesReturnOrderLines(salesReturnOrderId: string) {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }

    if (!salesReturnOrderId) {
      setSalesReturnOrderLines([]);
      setSalesReturnOrderLinesAreLoading(false);
      return;
    }

    let query = carbon
      .from("salesReturnOrderLine")
      .select("id, lineNumber, itemId")
      .eq("salesReturnOrderId", salesReturnOrderId);

    if (items) {
      query = query.in("itemId", items);
    }

    const { data, error } = await query;

    if (error) {
      toastError(t`Failed to load RMA lines`, error);
    }

    setSalesReturnOrderLines(
      data?.map((line) => ({
        label: `Line ${line.lineNumber}`,
        value: line.id
      })) ?? []
    );
    setSalesReturnOrderLinesAreLoading(false);
  }

  useMount(() => {
    fetchSalesReturnOrders();
  });

  return (
    <>
      <Combobox
        name="id"
        label={t`RMA`}
        options={salesReturnOrders}
        isLoading={salesReturnOrdersAreLoading}
        onChange={(value) => {
          if (value) {
            flushSync(() => {
              setSalesReturnOrderLinesAreLoading(true);
            });
            fetchSalesReturnOrderLines(value.value);
          } else {
            setSalesReturnOrderLines([]);
          }
        }}
      />
      <Combobox
        name="lineId"
        label={t`RMA Line`}
        options={salesReturnOrderLines}
        isLoading={salesReturnOrderLinesAreLoading}
      />
    </>
  );
}

function NewPurchaseReturnOrderLineAssociation({
  items
}: {
  items?: string[];
}) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const [purchaseReturnOrders, setPurchaseReturnOrders] = useState<
    { label: string; value: string }[]
  >([]);
  const [purchaseReturnOrdersAreLoading, setPurchaseReturnOrdersAreLoading] =
    useState(true);
  const [purchaseReturnOrderLines, setPurchaseReturnOrderLines] = useState<
    { label: string; value: string }[]
  >([]);
  const [
    purchaseReturnOrderLinesAreLoading,
    setPurchaseReturnOrderLinesAreLoading
  ] = useState(false);

  async function fetchPurchaseReturnOrders() {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }
    const { data, error } = await carbon
      .from("purchaseReturnOrders")
      .select("id, purchaseReturnOrderId");

    if (error) {
      toastError(t`Failed to load supplier returns`, error);
    }

    setPurchaseReturnOrders(
      data?.map((order) => ({
        label: order.purchaseReturnOrderId ?? "",
        value: order.id ?? ""
      })) ?? []
    );
    setPurchaseReturnOrdersAreLoading(false);
  }

  async function fetchPurchaseReturnOrderLines(purchaseReturnOrderId: string) {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }

    if (!purchaseReturnOrderId) {
      setPurchaseReturnOrderLines([]);
      setPurchaseReturnOrderLinesAreLoading(false);
      return;
    }

    let query = carbon
      .from("purchaseReturnOrderLine")
      .select("id, lineNumber, itemId")
      .eq("purchaseReturnOrderId", purchaseReturnOrderId);

    if (items) {
      query = query.in("itemId", items);
    }

    const { data, error } = await query;

    if (error) {
      toastError(t`Failed to load supplier return lines`, error);
    }

    setPurchaseReturnOrderLines(
      data?.map((line) => ({
        label: `Line ${line.lineNumber}`,
        value: line.id
      })) ?? []
    );
    setPurchaseReturnOrderLinesAreLoading(false);
  }

  useMount(() => {
    fetchPurchaseReturnOrders();
  });

  return (
    <>
      <Combobox
        name="id"
        label={t`Supplier Return`}
        options={purchaseReturnOrders}
        isLoading={purchaseReturnOrdersAreLoading}
        onChange={(value) => {
          if (value) {
            flushSync(() => {
              setPurchaseReturnOrderLinesAreLoading(true);
            });
            fetchPurchaseReturnOrderLines(value.value);
          } else {
            setPurchaseReturnOrderLines([]);
          }
        }}
      />
      <Combobox
        name="lineId"
        label={t`Supplier Return Line`}
        options={purchaseReturnOrderLines}
        isLoading={purchaseReturnOrderLinesAreLoading}
      />
    </>
  );
}

function NewTrackedEntityAssociation({ items }: { items?: string[] }) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const [trackedEntities, setTrackedEntities] = useState<
    { label: string; value: string; helper?: string }[]
  >([]);
  const [trackedEntitiesAreLoading, setTrackedEntitiesAreLoading] =
    useState(true);

  useMount(() => {
    fetchTrackedEntities();
  });

  async function fetchTrackedEntities() {
    if (!carbon || !items) {
      toast.error(t`Failed to load data`);
      return;
    }

    const { data, error } = await carbon
      .from("trackedEntity")
      .select("id, readableId, sourceDocumentReadableId")
      .eq("sourceDocument", "Item")
      .in("sourceDocumentId", items!);

    if (error) {
      toastError(t`Failed to load tracked entities`, error);
    }

    setTrackedEntities(
      data?.map((entity) => ({
        label: entity.readableId
          ? `${entity.readableId} — ${entity.id}`
          : entity.id,
        value: entity.id
      })) ?? []
    );
    setTrackedEntitiesAreLoading(false);
  }

  return (
    <Combobox
      name="id"
      label={t`Tracked Entity`}
      options={trackedEntities}
      isLoading={trackedEntitiesAreLoading}
    />
  );
}

function NewInspectionAssociation() {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const [storedItems] = useItems();
  const [inspections, setInspections] = useState<
    { label: string; value: string; helper?: string }[]
  >([]);
  const [inspectionsAreLoading, setInspectionsAreLoading] = useState(true);

  async function fetchInspections() {
    if (!carbon) {
      toast.error(t`Failed to load data`);
      return;
    }
    const { data, error } = await carbon
      .from("inspection")
      .select("id, inspectionId, itemId, status");

    if (error) {
      toastError(t`Failed to load inbound inspections`, error);
    }

    setInspections(
      data?.map((inspection) => ({
        label: (inspection as any).inspectionId ?? inspection.id,
        value: inspection.id,
        helper: [
          getItemReadableId(storedItems, inspection.itemId),
          inspection.status
        ]
          .filter(Boolean)
          .join(" · ")
      })) ?? []
    );
    setInspectionsAreLoading(false);
  }

  useMount(() => {
    fetchInspections();
  });

  return (
    <Combobox
      name="id"
      label={t`Inspection`}
      options={inspections}
      isLoading={inspectionsAreLoading}
    />
  );
}

type NewAssociationModalProps = {
  open: boolean;
  onClose: () => void;
  type: IssueAssociationKey;
  name: string;
  items?: string[];
};

function NewAssociationModal({
  open,
  onClose,
  ...props
}: NewAssociationModalProps) {
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <ModalContent>
        <NewAssociationBody onClose={onClose} {...props} />
      </ModalContent>
    </Modal>
  );
}

function NewAssociationBody({
  onClose,
  type,
  name,
  items
}: Omit<NewAssociationModalProps, "open">) {
  const { id } = useParams();
  if (!id) throw new Error("No issue ID found");

  const fetcher = useAction<typeof associationAction>({ onSuccess: onClose });

  function renderFields(type: IssueAssociationKey) {
    switch (type) {
      case "items":
        return <NewItemAssociation />;
      case "customers":
        return <NewCustomerAssociation />;
      case "suppliers":
        return <NewSupplierAssociation />;
      case "jobOperations":
        return <NewJobOperationAssociation items={items} />;
      case "purchaseOrderLines":
        return <NewPurchaseOrderLineAssociation items={items} />;
      case "salesOrderLines":
        return <NewSalesOrderLineAssociation items={items} />;
      case "shipmentLines":
        return <NewShipmentLineAssociation items={items} />;
      case "receiptLines":
        return <NewReceiptLineAssociation items={items} />;
      case "salesReturnOrderLines":
        return <NewSalesReturnOrderLineAssociation items={items} />;
      case "purchaseReturnOrderLines":
        return <NewPurchaseReturnOrderLineAssociation items={items} />;
      case "trackedEntities":
        return <NewTrackedEntityAssociation items={items} />;
      case "inspections":
        return <NewInspectionAssociation />;
      default:
        return null;
    }
  }

  return (
    <ValidatedForm
      data-testid={getTestId("form", "issue.association")}
      method="post"
      action={path.to.newIssueAssociation(id)}
      validator={issueAssociationValidator}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>New {name}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Hidden name="type" value={type} />
        <VStack spacing={4}>{renderFields(type)}</VStack>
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

function getAssociationLink(
  child: IssueAssociationNode["children"][number],
  key: IssueAssociationNode["key"]
) {
  switch (key) {
    case "jobOperations":
      if (child.type === "jobOperationsInspection") {
        return path.to.jobInspectionSteps(child.documentId);
      }
      return path.to.jobDetails(child.documentId);
    case "purchaseOrderLines":
      if (!child.documentLineId) return "#";
      return path.to.purchaseOrderLine(child.documentId, child.documentLineId);
    case "salesOrderLines":
      if (!child.documentLineId) return "#";
      return path.to.salesOrderLine(child.documentId, child.documentLineId);
    case "shipmentLines":
      if (!child.documentLineId) return "#";
      return path.to.shipment(child.documentId);
    case "receiptLines":
      if (!child.documentLineId) return "#";
      return path.to.receipt(child.documentId);
    case "salesReturnOrderLines":
      if (!child.documentLineId) return "#";
      return path.to.salesReturnOrderLine(
        child.documentId,
        child.documentLineId
      );
    case "purchaseReturnOrderLines":
      if (!child.documentLineId) return "#";
      return path.to.purchaseReturnOrderLine(
        child.documentId,
        child.documentLineId
      );
    case "trackedEntities":
      return `${path.to.traceabilityGraph}?trackedEntityId=${child.documentId}`;
    case "customers":
      return path.to.customer(child.documentId);
    case "suppliers":
      return path.to.supplier(child.documentId);
    case "inspections":
      return path.to.inspection(child.documentId);
    case "changeNotices":
      return path.to.changeNotice(child.documentId);
    default:
      return "#";
  }
}
