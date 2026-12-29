// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { purchaseOrderStatus } from "@carbon/database/lifecycle";
import { getPurchaseOrderDisplayId } from "@carbon/documents/utils";
import type { ApprovalDecision } from "@carbon/ee/approvals";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  HStack,
  MENU_ITEM_SHORTCUTS,
  SplitButton,
  Status,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDisclosure
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import {
  LuArrowRightLeft,
  LuCalculator,
  LuCheckCheck,
  LuChevronDown,
  LuCirclePlus,
  LuCircleStop,
  LuCreditCard,
  LuEye,
  LuFile,
  LuGitBranchPlus,
  LuHandCoins,
  LuLoaderCircle,
  LuShieldAlert,
  LuTrash,
  LuTruck,
  LuUndo2,
  LuX
} from "react-icons/lu";
import { Link, useFetcher, useNavigation, useParams } from "react-router";
import { RevisionSuffix } from "~/components";
import type { ResolvedAttachmentItem } from "~/components/AttachmentsList";
import { useAuditLog } from "~/components/AuditLog";
import {
  EditDocumentMenuItem,
  useDocumentEditModal
} from "~/components/DocumentEditModal";
import { usePanels } from "~/components/Layout";
import { RecordAction, RecordHeader } from "~/components/Layout/RecordHeader";
import Confirm from "~/components/Modals/Confirm/Confirm";
import ConfirmDelete from "~/components/Modals/ConfirmDelete";
import {
  useCompanySettings,
  useDrawerItem,
  usePermissions,
  useRouteData,
  useSupplierApprovalRequired,
  useUser
} from "~/hooks";
import { useResolved } from "~/hooks/useResolved";
import { ReceiptStatus } from "~/modules/inventory/ui/Receipts";
import { ShipmentStatus } from "~/modules/inventory/ui/Shipments";
import PurchaseInvoicingStatus from "~/modules/invoicing/ui/PurchaseInvoice/PurchaseInvoicingStatus";
import {
  canCreatePurchaseOrderRevision,
  isPurchaseOrderLocked,
  linesMissingPromisedDate
} from "~/modules/purchasing/purchasing.models";
import type {
  PurchaseOrder,
  PurchaseOrderLine
} from "~/modules/purchasing/types";
import { PurchaseReturnOrderStatus } from "~/modules/purchasing/ui/PurchaseReturnOrders";
import { useSuppliers } from "~/stores/suppliers";
import { path } from "~/utils/path";
import ApprovalSignatureModal from "./ApprovalSignatureModal";
import MovePurchaseOrderLinesModal from "./MovePurchaseOrderLinesModal";
import PurchaseOrderApprovalModal from "./PurchaseOrderApprovalModal";
import PurchaseOrderFinalizeModal from "./PurchaseOrderFinalizeModal";
import { PurchaseOrderForceDeleteModal } from "./PurchaseOrderForceDelete";
import PurchasingStatus from "./PurchasingStatus";
import RepriceOutsideProcessingModal from "./RepriceOutsideProcessingModal";
import {
  usePurchaseOrder,
  usePurchaseOrderRelatedDocuments
} from "./usePurchaseOrder";

// Wraps a single-create action button so it shows a "couldn't load related
// documents" tooltip while disabled, keeping the Ship/Receive/Invoice branches
// from repeating the same Tooltip scaffolding.
function RelatedDocsErrorTooltip({
  hasError,
  message,
  children
}: {
  hasError: boolean;
  message: string;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {hasError && <TooltipContent>{message}</TooltipContent>}
    </Tooltip>
  );
}

const PurchaseOrderHeader = () => {
  const { orderId } = useParams();
  if (!orderId) throw new Error("orderId not found");
  const documentEdit = useDocumentEditModal("purchaseOrder", orderId);

  const { company } = useUser();
  const { toggleExplorer, toggleProperties } = usePanels();

  const { t, i18n } = useLingui();
  const supplierApprovalRequired = useSupplierApprovalRequired();
  const companySettings = useCompanySettings();
  const routeData = useRouteData<{
    purchaseOrder: PurchaseOrder;
    lines: PurchaseOrderLine[];
    approvalRequest: { id: string } | null;
    canApprove: boolean;
    approvalNeedsSignature: boolean;
    canReopen: boolean;
    canDelete: boolean;
    isAdmin: boolean;
    forceDeleteRequest: { id: string } | null;
    defaultCc: string[];
    supplier: { status: string | null; name: string | null } | null;
    resolvedAttachments: Promise<ResolvedAttachmentItem[]>;
  }>(path.to.purchaseOrder(orderId));
  const resolvedAttachments = useResolved(
    routeData?.resolvedAttachments,
    [],
    orderId
  );

  const [suppliers] = useSuppliers();
  const isSupplierApproved = useMemo(
    () =>
      !supplierApprovalRequired ||
      suppliers.find((s) => s.id === routeData?.purchaseOrder?.supplierId)
        ?.supplierStatus === "Active",
    [supplierApprovalRequired, routeData?.purchaseOrder?.supplierId, suppliers]
  );

  if (!routeData?.purchaseOrder)
    throw new Error("Failed to load purchase order");

  const permissions = usePermissions();

  const statusFetcher = useFetcher<{}>();
  const approvalFetcher = useFetcher<{}>();
  const navigation = useNavigation();
  const { receive, invoice, ship } = usePurchaseOrder();

  const isReceiving =
    navigation.state !== "idle" && navigation.formAction === path.to.newReceipt;
  const isInvoicing =
    navigation.state !== "idle" &&
    navigation.location?.pathname === path.to.newPurchaseInvoice;

  const isNeedsApproval = routeData?.purchaseOrder?.status === "Needs Approval";
  const hasApprovalRequest = !!routeData?.approvalRequest;
  const canApprove = routeData?.canApprove ?? false;
  const isLocked = isPurchaseOrderLocked(routeData?.purchaseOrder?.status);
  const {
    receipts,
    invoices,
    shipments,
    returnOrders,
    hasError: relatedDocsError
  } = usePurchaseOrderRelatedDocuments(
    routeData?.purchaseOrder?.supplierInteractionId ?? "",
    routeData?.purchaseOrder?.purchaseOrderType === "Outside Processing",
    orderId
  );

  const { trigger: auditLogTrigger, drawer: auditLogDrawer } = useAuditLog({
    entityType: "purchaseOrder",
    entityId: orderId,
    companyId: company.id,
    variant: "dropdown"
  });

  const finalizeDisclosure = useDisclosure();
  const deleteModal = useDisclosure();
  const forceDeleteModal = useDisclosure();
  const cancelModal = useDisclosure();
  const createRevisionModal = useDisclosure();
  const repriceModal = useDisclosure();
  const moveLinesModal = useDisclosure();
  const approval = useDrawerItem<ApprovalDecision>();
  // The server checks the same rule on finalize and on approve; this is its
  // refusal in the user's language.
  const missingPromisedDates =
    companySettings?.requirePromisedDateToFinalizePurchaseOrder
      ? linesMissingPromisedDate(
          routeData?.lines ?? [],
          routeData?.purchaseOrder?.receiptPromisedDate,
          (position) => t`line ${position}`
        )
      : [];
  const promisedDateRefusal = (action: "finalize" | "approve") => {
    if (missingPromisedDates.length === 0) return null;
    const more = missingPromisedDates.length - 3;
    const list = new Intl.ListFormat(i18n.locale, {
      type: "conjunction"
    }).format(
      more > 0
        ? [...missingPromisedDates.slice(0, 3), t`${more} more`]
        : missingPromisedDates
    );
    return action === "approve"
      ? t`Add a promised date to ${list} before you approve this purchase order.`
      : t`Add a promised date to ${list} before you finalize this purchase order.`;
  };
  const [isSignaturePromptOpen, setIsSignaturePromptOpen] = useState(false);

  const relatedDocsErrorMessage = t`Couldn't load related documents. Refresh before creating a new one to avoid duplicates.`;

  // Interpolated into translated confirmations, so the fallback has to be
  // translated too — a raw English literal would render mid-sentence in every
  // other locale.
  const orderLabel =
    getPurchaseOrderDisplayId(routeData?.purchaseOrder) ||
    t`this purchase order`;

  const isOutsideProcessing =
    routeData?.purchaseOrder?.purchaseOrderType === "Outside Processing";
  const hasShipments = shipments.length > 0;
  const requiresShipment = isOutsideProcessing && !hasShipments;
  const hasReceivableLines = useMemo(
    () =>
      routeData?.lines?.some(
        (line) =>
          line.purchaseOrderLineType !== "Comment" &&
          line.purchaseOrderLineType !== "G/L Account"
      ) ?? false,
    [routeData?.lines]
  );

  const isMarkAsPlannedDisabled =
    !["Draft"].includes(routeData?.purchaseOrder?.status ?? "") ||
    routeData?.lines.length === 0 ||
    !isSupplierApproved;
  const markAsPlanned = () => {
    statusFetcher.submit(
      { status: "Planned" },
      { method: "post", action: path.to.purchaseOrderStatus(orderId) }
    );
  };

  // Phones lead the action bar with the control the desktop highlights for
  // this status, with Invoice beside Receive when both apply.
  const status = routeData?.purchaseOrder?.status ?? "";
  const isReceiveStep = ["To Receive", "To Receive and Invoice"].includes(
    status
  );
  const isFinalizable = ["Draft", "Planned"].includes(status);
  const isInvoiceStep = ["To Invoice", "To Receive and Invoice"].includes(
    status
  );
  // A closed order still bills what it received; it is just not the next
  // step. One closed with nothing received (cancelled before release) has
  // nothing to bill.
  const canInvoice =
    isInvoiceStep ||
    (status === "Closed" &&
      (routeData?.lines ?? []).some(
        (line) => Number(line.quantityReceived ?? 0) > 0
      ));
  const finalizeSlot = isFinalizable ? "primary" : "overflow";
  const shipSlot = isReceiveStep && requiresShipment ? "primary" : "overflow";
  const receiveSlot =
    isReceiveStep && !requiresShipment ? "primary" : "overflow";
  const invoiceSlot =
    !isInvoiceStep || requiresShipment
      ? "overflow"
      : receiveSlot === "primary" && hasReceivableLines
        ? "secondary"
        : "primary";
  const invoiceVariant =
    isInvoiceStep && !requiresShipment ? "primary" : "secondary";

  const hasOutsideProcessingLines =
    routeData?.lines?.some((line) => !!line.jobOperationId) ?? false;
  // Outside processing lines are repriced or moved only before the order
  // goes to the supplier.
  const canStageOutsideProcessing =
    purchaseOrderStatus.is("staging", routeData?.purchaseOrder?.status) &&
    permissions.has(Permissions.Purchasing.PurchaseOrders.Edit);

  const menuItems = (
    <>
      {auditLogTrigger}
      <DropdownMenuSeparator />
      {hasOutsideProcessingLines && (
        <>
          <DropdownMenuItem
            disabled={!canStageOutsideProcessing}
            onClick={repriceModal.onOpen}
          >
            <DropdownMenuIcon icon={<LuCalculator />} />
            <Trans>Reprice Outside Processing</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!canStageOutsideProcessing}
            onClick={moveLinesModal.onOpen}
          >
            <DropdownMenuIcon icon={<LuArrowRightLeft />} />
            <Trans>Move Lines</Trans>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuItem
        disabled={
          ["Draft"].includes(routeData?.purchaseOrder?.status ?? "") ||
          statusFetcher.state !== "idle" ||
          !permissions.has(Permissions.Purchasing.PurchaseOrders.Edit) ||
          (isNeedsApproval && !routeData?.canReopen)
        }
        onClick={() => {
          statusFetcher.submit(
            { status: "Draft" },
            {
              method: "post",
              action: path.to.purchaseOrderStatus(orderId)
            }
          );
        }}
      >
        <DropdownMenuIcon icon={<LuLoaderCircle />} />
        <Trans>Reopen</Trans>
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={
          !canCreatePurchaseOrderRevision({
            newStatus: "Draft",
            currentStatus: routeData?.purchaseOrder?.status,
            orderDate: routeData?.purchaseOrder?.orderDate
          }) ||
          statusFetcher.state !== "idle" ||
          !permissions.has(Permissions.Purchasing.PurchaseOrders.Full)
        }
        onClick={createRevisionModal.onOpen}
      >
        <DropdownMenuIcon icon={<LuGitBranchPlus />} />
        <Trans>Create PO Revision</Trans>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        shortcut={MENU_ITEM_SHORTCUTS.delete}
        disabled={
          isLocked ||
          !permissions.has(Permissions.Purchasing.PurchaseOrders.Full) ||
          !permissions.is("employee") ||
          (isNeedsApproval && !routeData?.canDelete)
        }
        destructive
        onClick={deleteModal.onOpen}
      >
        <DropdownMenuIcon icon={<LuTrash />} />
        <Trans>Delete Purchase Order</Trans>
      </DropdownMenuItem>
      {routeData?.isAdmin && (
        <DropdownMenuItem
          disabled={!!routeData?.forceDeleteRequest}
          destructive
          onClick={forceDeleteModal.onOpen}
        >
          <DropdownMenuIcon icon={<LuShieldAlert />} />
          <Trans>Force Delete (Admin)</Trans>
        </DropdownMenuItem>
      )}
    </>
  );
  const statusBadges = (
    <>
      <PurchasingStatus status={routeData?.purchaseOrder?.status} />
      {isOutsideProcessing && (
        <Badge variant="default">
          {routeData?.purchaseOrder?.purchaseOrderType}
        </Badge>
      )}
      {supplierApprovalRequired && !isSupplierApproved && (
        <Status color="red">
          <Trans>Unapproved Supplier</Trans>
        </Status>
      )}
    </>
  );
  // The ID with its revision (desktop title).
  const titleNode = (
    <span className="flex items-center gap-0">
      <span>{routeData?.purchaseOrder?.purchaseOrderId}</span>
      <RevisionSuffix revisionId={routeData?.purchaseOrder?.revisionId} />
    </span>
  );
  // Phones: the supplier under the hero, then the revision the app bar
  // title (the ID alone) does not show.
  const revisionId = routeData?.purchaseOrder?.revisionId ?? 0;
  const heroSubtitle =
    [routeData?.supplier?.name, revisionId > 0 ? t`Rev ${revisionId}` : null]
      .filter(Boolean)
      .join(" · ") || undefined;
  return (
    <>
      <RecordHeader
        title={titleNode}
        subtitle={heroSubtitle}
        titleTo={path.to.purchaseOrderDetails(orderId)}
        copyValue={getPurchaseOrderDisplayId(routeData?.purchaseOrder)}
        menu={menuItems}
        status={statusBadges}
        onToggleExplorer={toggleExplorer}
        onToggleProperties={toggleProperties}
        actions={
          <>
            <RecordAction slot="icon">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    leftIcon={<LuEye />}
                    variant="secondary"
                    rightIcon={<LuChevronDown />}
                  >
                    <Trans>Preview</Trans>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem asChild>
                    <a
                      target="_blank"
                      href={path.to.file.purchaseOrder(orderId)}
                      rel="noreferrer"
                    >
                      <DropdownMenuIcon icon={<LuFile />} />
                      <Trans>PDF</Trans>
                    </a>
                  </DropdownMenuItem>
                  {documentEdit.canEdit && (
                    <EditDocumentMenuItem onSelect={documentEdit.openEditor} />
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </RecordAction>

            <RecordAction slot={finalizeSlot}>
              <SplitButton
                leftIcon={<LuCheckCheck />}
                isLoading={
                  statusFetcher.formAction ===
                  path.to.purchaseOrderFinalize(orderId)
                }
                variant={isFinalizable ? "primary" : "secondary"}
                data-testid={getTestId("action", "purchaseOrder.finalize")}
                onClick={finalizeDisclosure.onOpen}
                isDisabled={
                  !isFinalizable ||
                  routeData?.lines.length === 0 ||
                  !isSupplierApproved
                }
                dropdownItems={[
                  {
                    label: t`Mark as Planned`,
                    icon: <LuCheckCheck />,
                    onClick: markAsPlanned,
                    disabled: isMarkAsPlannedDisabled
                  }
                ]}
              >
                <Trans>Finalize</Trans>
              </SplitButton>
            </RecordAction>
            {routeData?.purchaseOrder?.purchaseOrderType ===
              "Outside Processing" &&
              (shipments.length > 0 ? (
                <RecordAction slot="overflow">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        leftIcon={<LuTruck />}
                        variant="secondary"
                        rightIcon={<LuChevronDown />}
                      >
                        <Trans>Shipments</Trans>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuItem
                        disabled={
                          ![
                            "To Receive",
                            "To Receive and Invoice",
                            "To Invoice"
                          ].includes(routeData?.purchaseOrder?.status ?? "")
                        }
                        onClick={() => {
                          ship(routeData?.purchaseOrder);
                        }}
                      >
                        <DropdownMenuIcon icon={<LuCirclePlus />} />
                        <Trans>New Shipment</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      {shipments.map((shipment) => (
                        <DropdownMenuItem key={shipment.id} asChild>
                          <Link to={path.to.shipment(shipment.id)}>
                            <DropdownMenuIcon icon={<LuTruck />} />
                            <HStack spacing={8}>
                              <span>{shipment.shipmentId}</span>
                              <ShipmentStatus status={shipment.status} />
                            </HStack>
                          </Link>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </RecordAction>
              ) : (
                <RecordAction slot={shipSlot}>
                  <RelatedDocsErrorTooltip
                    hasError={relatedDocsError}
                    message={relatedDocsErrorMessage}
                  >
                    <Button
                      leftIcon={<LuTruck />}
                      isDisabled={relatedDocsError || !isReceiveStep}
                      variant={isReceiveStep ? "primary" : "secondary"}
                      onClick={() => {
                        ship(routeData?.purchaseOrder);
                      }}
                    >
                      <Trans>Ship</Trans>
                    </Button>
                  </RelatedDocsErrorTooltip>
                </RecordAction>
              ))}
            {isNeedsApproval && hasApprovalRequest && canApprove ? (
              <>
                <RecordAction slot="primary">
                  <Button
                    leftIcon={<LuCheckCheck />}
                    variant="primary"
                    isLoading={
                      approvalFetcher.state !== "idle" &&
                      approvalFetcher.formData?.get("decision") === "Approved"
                    }
                    isDisabled={approvalFetcher.state !== "idle"}
                    onClick={() =>
                      routeData?.approvalNeedsSignature
                        ? setIsSignaturePromptOpen(true)
                        : approval.open("Approved")
                    }
                  >
                    <Trans>Approve</Trans>
                  </Button>
                </RecordAction>
                <RecordAction slot="secondary">
                  <Button
                    leftIcon={<LuX />}
                    variant="destructive"
                    isLoading={
                      approvalFetcher.state !== "idle" &&
                      approvalFetcher.formData?.get("decision") === "Rejected"
                    }
                    isDisabled={approvalFetcher.state !== "idle"}
                    onClick={() => approval.open("Rejected")}
                  >
                    <Trans>Reject</Trans>
                  </Button>
                </RecordAction>
              </>
            ) : hasReceivableLines ? (
              receipts.length > 0 ? (
                <RecordAction slot={receiveSlot}>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        leftIcon={<LuHandCoins />}
                        variant={
                          isReceiveStep && !requiresShipment
                            ? "primary"
                            : "secondary"
                        }
                        rightIcon={<LuChevronDown />}
                      >
                        <Trans>Receipts</Trans>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuItem
                        disabled={
                          ![
                            "To Receive",
                            "To Receive and Invoice",
                            "To Invoice"
                          ].includes(routeData?.purchaseOrder?.status ?? "") ||
                          isReceiving
                        }
                        onClick={() => {
                          receive(routeData?.purchaseOrder);
                        }}
                      >
                        <DropdownMenuIcon icon={<LuCirclePlus />} />
                        <Trans>New Receipt</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      {receipts.map((receipt) => (
                        <DropdownMenuItem key={receipt.id} asChild>
                          <Link to={path.to.receipt(receipt.id)}>
                            <DropdownMenuIcon icon={<LuHandCoins />} />
                            <HStack spacing={8}>
                              <span>{receipt.receiptId}</span>
                              <ReceiptStatus status={receipt.status} />
                            </HStack>
                          </Link>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </RecordAction>
              ) : (
                <RecordAction slot={receiveSlot}>
                  <RelatedDocsErrorTooltip
                    hasError={relatedDocsError}
                    message={relatedDocsErrorMessage}
                  >
                    <Button
                      leftIcon={<LuHandCoins />}
                      data-testid={getTestId("action", "purchaseOrder.receive")}
                      isLoading={isReceiving}
                      isDisabled={
                        relatedDocsError || !isReceiveStep || isReceiving
                      }
                      variant={
                        isReceiveStep && !requiresShipment
                          ? "primary"
                          : "secondary"
                      }
                      onClick={() => {
                        receive(routeData?.purchaseOrder);
                      }}
                    >
                      <Trans>Receive</Trans>
                    </Button>
                  </RelatedDocsErrorTooltip>
                </RecordAction>
              )
            ) : null}

            {!isNeedsApproval && (
              <>
                {invoices?.length > 0 ? (
                  <RecordAction slot={invoiceSlot}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          leftIcon={<LuCreditCard />}
                          rightIcon={<LuChevronDown />}
                          variant={invoiceVariant}
                        >
                          <Trans>Invoice</Trans>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          disabled={!canInvoice || isInvoicing}
                          onClick={() => {
                            invoice(routeData?.purchaseOrder);
                          }}
                        >
                          <DropdownMenuIcon icon={<LuCirclePlus />} />
                          <Trans>New Invoice</Trans>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        {invoices.map((invoice) => (
                          <DropdownMenuItem key={invoice.id} asChild>
                            <Link to={path.to.purchaseInvoice(invoice.id!)}>
                              <DropdownMenuIcon icon={<LuCreditCard />} />
                              <HStack spacing={8}>
                                <span>{invoice.invoiceId}</span>
                                <PurchaseInvoicingStatus
                                  // @ts-expect-error - Return type is not defined
                                  status={invoice.status}
                                />
                              </HStack>
                            </Link>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </RecordAction>
                ) : (
                  <RecordAction slot={invoiceSlot}>
                    <RelatedDocsErrorTooltip
                      hasError={relatedDocsError}
                      message={relatedDocsErrorMessage}
                    >
                      <Button
                        data-testid={getTestId(
                          "action",
                          "purchaseOrder.invoice"
                        )}
                        leftIcon={<LuCreditCard />}
                        isLoading={isInvoicing}
                        isDisabled={
                          relatedDocsError || !canInvoice || isInvoicing
                        }
                        variant={invoiceVariant}
                        onClick={() => {
                          invoice(routeData?.purchaseOrder);
                        }}
                      >
                        <Trans>Invoice</Trans>
                      </Button>
                    </RelatedDocsErrorTooltip>
                  </RecordAction>
                )}
              </>
            )}
            {returnOrders.length > 0 && (
              <RecordAction slot="overflow">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      leftIcon={<LuUndo2 />}
                      rightIcon={<LuChevronDown />}
                      variant="secondary"
                    >
                      <Trans>Returns</Trans>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {returnOrders.map((returnOrder) => (
                      <DropdownMenuItem key={returnOrder.id} asChild>
                        <Link to={path.to.purchaseReturnOrder(returnOrder.id)}>
                          <DropdownMenuIcon icon={<LuUndo2 />} />
                          <HStack spacing={8}>
                            <span>{returnOrder.purchaseReturnOrderId}</span>
                            <PurchaseReturnOrderStatus
                              status={
                                returnOrder.status as Database["public"]["Enums"]["purchaseReturnOrderStatus"]
                              }
                            />
                          </HStack>
                        </Link>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </RecordAction>
            )}
            <RecordAction slot="overflow">
              <Button
                onClick={cancelModal.onOpen}
                isLoading={
                  statusFetcher.state !== "idle" &&
                  statusFetcher.formData?.get("status") === "Closed"
                }
                isDisabled={
                  ["Closed", "Completed"].includes(
                    routeData?.purchaseOrder?.status ?? ""
                  ) ||
                  statusFetcher.state !== "idle" ||
                  !permissions.has(Permissions.Purchasing.PurchaseOrders.Full)
                }
                leftIcon={<LuCircleStop />}
                variant="secondary"
              >
                <Trans>Cancel Order</Trans>
              </Button>
            </RecordAction>
          </>
        }
      />

      <PurchaseOrderFinalizeModal
        fetcher={statusFetcher}
        purchaseOrder={routeData?.purchaseOrder}
        open={finalizeDisclosure.isOpen}
        onClose={finalizeDisclosure.onClose}
        defaultCc={routeData?.defaultCc ?? []}
        resolvedAttachments={resolvedAttachments}
        refusal={promisedDateRefusal("finalize")}
      />
      <ConfirmDelete
        action={path.to.deletePurchaseOrder(orderId)}
        isOpen={deleteModal.isOpen}
        name={orderLabel}
        text={t`Are you sure you want to delete ${orderLabel}? This cannot be undone.`}
        onCancel={() => {
          deleteModal.onClose();
        }}
        onSubmit={() => {
          deleteModal.onClose();
        }}
      />
      {routeData?.isAdmin && (
        <PurchaseOrderForceDeleteModal
          purchaseOrderReadableId={
            routeData?.purchaseOrder?.purchaseOrderId ?? orderLabel
          }
          open={forceDeleteModal.isOpen}
          onClose={forceDeleteModal.onClose}
        />
      )}
      <Confirm
        action={path.to.purchaseOrderStatus(orderId)}
        title={t`Cancel Purchase Order`}
        text={t`Are you sure you want to cancel ${orderLabel}? This will close the order.`}
        confirmText={t`Cancel Order`}
        confirmVariant="destructive"
        cancelText={t`Back`}
        isOpen={cancelModal.isOpen}
        onCancel={cancelModal.onClose}
        onSubmit={cancelModal.onClose}
      >
        <input type="hidden" name="status" value="Closed" />
      </Confirm>
      <Confirm
        action={path.to.purchaseOrderStatus(orderId)}
        title={t`Create PO Revision`}
        text={t`${orderLabel} will be reopened for editing as revision ${
          (routeData?.purchaseOrder?.revisionId ?? 0) + 1
        }. The document already sent to the supplier is unchanged until you finalize and resend the order.`}
        confirmText={t`Create Revision`}
        isOpen={createRevisionModal.isOpen}
        onCancel={createRevisionModal.onClose}
        onSubmit={createRevisionModal.onClose}
      >
        <input type="hidden" name="status" value="Draft" />
        <input type="hidden" name="createRevision" value="true" />
      </Confirm>
      {approval.item && routeData?.approvalRequest?.id && (
        <PurchaseOrderApprovalModal
          purchaseOrder={routeData?.purchaseOrder}
          approvalRequestId={routeData.approvalRequest.id}
          decision={approval.item}
          fetcher={approvalFetcher}
          open={approval.isOpen}
          onClose={approval.close}
          defaultCc={routeData?.defaultCc ?? []}
          refusal={promisedDateRefusal("approve")}
        />
      )}
      <RepriceOutsideProcessingModal
        purchaseOrderId={orderId}
        currencyCode={routeData?.purchaseOrder?.currencyCode}
        open={repriceModal.isOpen}
        onClose={repriceModal.onClose}
      />
      <MovePurchaseOrderLinesModal
        purchaseOrderId={orderId}
        lines={routeData?.lines ?? []}
        open={moveLinesModal.isOpen}
        onClose={moveLinesModal.onClose}
      />
      <ApprovalSignatureModal
        open={isSignaturePromptOpen}
        onClose={() => setIsSignaturePromptOpen(false)}
      />
      {auditLogDrawer}
      {documentEdit.modal}
    </>
  );
};

export default PurchaseOrderHeader;
