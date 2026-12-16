// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Button,
  Copy,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Heading,
  HStack,
  IconButton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDisclosure
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import {
  LuChevronDown,
  LuCircleCheck,
  LuCirclePlus,
  LuCircleStop,
  LuCreditCard,
  LuEllipsisVertical,
  LuListChecks,
  LuPackageCheck,
  LuPanelLeft,
  LuPlay,
  LuTrash,
  LuTruck
} from "react-icons/lu";
import { Link, useSubmit } from "react-router";
import {
  EditDocumentMenuItem,
  useDocumentEditModal
} from "~/components/DocumentEditModal";
import { usePanels } from "~/components/Layout";
import { Confirm, ConfirmDelete } from "~/components/Modals";
import { useCompanyToday, usePermissions } from "~/hooks";
import { ReceiptStatus } from "~/modules/inventory/ui/Receipts";
import { ShipmentStatus } from "~/modules/inventory/ui/Shipments";
import { path } from "~/utils/path";
import {
  canDeleteRentalAgreement,
  holdsDeposit,
  rentalEquipmentStatus
} from "../../sales.utils";
import RentalInvoiceModal from "./RentalInvoiceModal";
import { RentalCommencementPreview } from "./RentalLeaseClassification";
import RentalStatus, { RentalEquipmentStatusBadge } from "./RentalStatus";
import type { RentalAgreementRouteData } from "./types";

type RentalAgreementHeaderProps = Pick<
  RentalAgreementRouteData,
  | "rentalAgreement"
  | "lines"
  | "periods"
  | "leasePolicy"
  | "leaseInputs"
  | "shipments"
  | "receipts"
  | "deposits"
  | "depositsFailed"
>;

type PendingAction = "activate" | "close" | "cancel";

const RentalAgreementHeader = ({
  rentalAgreement,
  lines,
  periods,
  leasePolicy,
  leaseInputs,
  shipments,
  receipts,
  deposits,
  depositsFailed
}: RentalAgreementHeaderProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const submit = useSubmit();
  const { toggleExplorer } = usePanels();
  const today = useCompanyToday();

  const confirm = useDisclosure();
  const deleteDisclosure = useDisclosure();
  const invoiceDisclosure = useDisclosure();
  const [action, setAction] = useState<PendingAction | null>(null);

  const id = rentalAgreement.id!;
  const documentEdit = useDocumentEditModal("rentalAgreementInvoice", id);
  const readableId = rentalAgreement.rentalAgreementId ?? "";
  const status = rentalAgreement.status;
  const canUpdate = permissions.has({ "sales.rentalAgreements": "Edit" });
  // Invoicing drafts sales invoices, so it needs the invoicing permission too.
  const canInvoice =
    canUpdate && permissions.has({ "invoicing.salesInvoices": "Create" });

  const isDraft = status === "Draft";
  const isActive = status === "Active";
  // A deposit keeps the agreement: a Draft holding one is cancelled, not deleted.
  const hasDeposit = holdsDeposit(deposits);
  // Unread deposits leave a Draft's choice unknown: offer Cancel, disabled, not Delete.
  const draftChoiceUnknown = isDraft && depositsFailed;
  const hasLines = lines.length > 0;
  // Activation refuses a unit at no rate.
  const hasUnpricedUnit = lines.some((line) => Number(line.rate) <= 0);
  const allLinesBack = lines.every(
    (line) => line.status === "Returned" || line.status === "Sold"
  );
  const allPeriodsBilled = periods.every(
    (period) => period.status === "Invoiced"
  );
  const hasUnitOnRent = lines.some((line) => line.status === "On Rent");
  // Delivering and returning draft inventory documents.
  const canMoveUnits =
    canUpdate &&
    permissions.has({
      "inventory.shipments": "Create",
      "inventory.receipts": "Create"
    });
  const hasPendingUnit = lines.some((line) => line.status === "Pending");
  // A receipt also holds Pending units (spec Q8).
  const canReturn = hasUnitOnRent || hasPendingUnit;
  const hasInvoicedPeriod = periods.some(
    (period) => period.status === "Invoiced"
  );
  // With no Pending period left, the Invoice dialog starts on the due charges.
  // A unit treated as a sale is never invoiced early, so its periods do not count.
  const saleLineIds = new Set(
    lines
      .filter((line) => line.lessorClassification === "Sale")
      .map((line) => line.id)
  );
  const hasPendingPeriod = periods.some(
    (period) =>
      period.status === "Pending" &&
      !period.isAdjustment &&
      !saleLineIds.has(period.rentalAgreementLineId)
  );
  // A commenced sales-type lease has already derecognized its unit; undoing
  // that is a manual journal in v1, so cancel is refused (spec §4).
  const hasCommencedSalesTypeLine =
    !isDraft && lines.some((line) => line.lessorClassification === "Sale");
  // A unit still out past the end date keeps billing at the same rates.
  const isPastEndDate =
    isActive &&
    !!rentalAgreement.endDate &&
    rentalAgreement.endDate < today &&
    hasUnitOnRent;

  // POST the agreement to the create route, which drafts the document (or
  // finds the open Draft) and redirects into it.
  const deliver = () => {
    const formData = new FormData();
    formData.set("sourceDocument", "Rental Agreement");
    formData.set("sourceDocumentId", id);
    submit(formData, { method: "post", action: path.to.newShipment });
  };
  const returnUnits = () => {
    const formData = new FormData();
    formData.set("sourceDocument", "Rental Agreement");
    formData.set("sourceDocumentId", id);
    submit(formData, { method: "post", action: path.to.newReceipt });
  };

  const open = (next: PendingAction) => {
    setAction(next);
    confirm.onOpen();
  };

  const confirmProps: Record<
    PendingAction,
    {
      action: string;
      title: string;
      text: string;
      confirmText: string;
      intent?: string;
      destructive?: boolean;
    }
  > = {
    activate: {
      action: path.to.rentalAgreementActivate(id),
      title: t`Activate ${readableId}`,
      text: t`Activating checks every unit is available, classifies each unit's accounting treatment and cuts the first billing periods at each unit's rate. The terms and lines are fixed afterwards.`,
      confirmText: t`Activate`
    },
    close: {
      action: path.to.rentalAgreementStatus(id),
      title: t`Close ${readableId}`,
      text: t`Closing finishes the agreement. Every unit must be returned or sold and every billing period invoiced.`,
      confirmText: t`Close Agreement`,
      intent: "close"
    },
    cancel: {
      action: path.to.rentalAgreementStatus(id),
      title: t`Cancel ${readableId}`,
      text: t`Cancelling voids the agreement and releases its units. An agreement with a unit on rent or an invoiced period cannot be cancelled.`,
      confirmText: t`Cancel Agreement`,
      intent: "cancel",
      destructive: true
    }
  };

  const current = action ? confirmProps[action] : null;

  return (
    <>
      <div className="flex flex-shrink-0 items-center justify-between gap-x-4 p-2 bg-card border-b h-[var(--header-height)] overflow-x-auto scrollbar-hide">
        <HStack className="w-full justify-between">
          <HStack>
            <IconButton
              aria-label={t`Toggle Explorer`}
              icon={<LuPanelLeft />}
              onClick={toggleExplorer}
              variant="ghost"
            />
            <Link to={path.to.rentalAgreementDetails(id)}>
              <Heading as="h1" size="h4" className="flex items-center gap-2">
                <span>{readableId}</span>
              </Heading>
            </Link>
            <Copy text={readableId} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  aria-label={t`More options`}
                  icon={<LuEllipsisVertical />}
                  variant="secondary"
                  size="sm"
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {documentEdit.canEdit && (
                  <EditDocumentMenuItem onSelect={documentEdit.openEditor}>
                    <Trans>Edit invoice document</Trans>
                  </EditDocumentMenuItem>
                )}
                <DropdownMenuItem
                  destructive
                  disabled={
                    !canDeleteRentalAgreement(rentalAgreement) ||
                    hasDeposit ||
                    depositsFailed ||
                    !permissions.has({ "sales.rentalAgreements": "Full" })
                  }
                  onClick={deleteDisclosure.onOpen}
                >
                  <DropdownMenuIcon icon={<LuTrash />} />
                  <Trans>Delete Agreement</Trans>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <HStack role="group" aria-label={t`Status`}>
              <RentalStatus status={status} />
              {isActive && (
                <RentalEquipmentStatusBadge
                  status={rentalEquipmentStatus(lines)}
                />
              )}
              {isPastEndDate && (
                <Badge variant="orange">
                  <Trans>Past end date</Trans>
                </Badge>
              )}
            </HStack>
          </HStack>
          <HStack>
            {isActive &&
              canMoveUnits &&
              (shipments.length === 0 ? (
                <Button
                  variant={hasPendingUnit ? "primary" : "secondary"}
                  leftIcon={<LuTruck />}
                  isDisabled={!hasPendingUnit}
                  onClick={deliver}
                >
                  <Trans>Deliver</Trans>
                </Button>
              ) : (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      leftIcon={<LuTruck />}
                      variant={hasPendingUnit ? "primary" : "secondary"}
                      rightIcon={<LuChevronDown />}
                    >
                      <Trans>Shipments</Trans>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    <DropdownMenuItem
                      disabled={!hasPendingUnit}
                      onClick={deliver}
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
              ))}
            {isActive &&
              canMoveUnits &&
              (receipts.length === 0 ? (
                <Button
                  variant="secondary"
                  leftIcon={<LuPackageCheck />}
                  isDisabled={!canReturn}
                  onClick={returnUnits}
                >
                  <Trans>Return</Trans>
                </Button>
              ) : (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      leftIcon={<LuPackageCheck />}
                      variant="secondary"
                      rightIcon={<LuChevronDown />}
                    >
                      <Trans>Receipts</Trans>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    <DropdownMenuItem
                      disabled={!canReturn}
                      onClick={returnUnits}
                    >
                      <DropdownMenuIcon icon={<LuCirclePlus />} />
                      <Trans>New Receipt</Trans>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {receipts.map((receipt) => (
                      <DropdownMenuItem key={receipt.id} asChild>
                        <Link to={path.to.receipt(receipt.id)}>
                          <DropdownMenuIcon icon={<LuPackageCheck />} />
                          <HStack spacing={8}>
                            <span>{receipt.receiptId}</span>
                            <ReceiptStatus status={receipt.status} />
                          </HStack>
                        </Link>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ))}
            {isActive && (
              <Button
                variant="secondary"
                leftIcon={<LuCreditCard />}
                isDisabled={!canInvoice}
                onClick={invoiceDisclosure.onOpen}
              >
                <Trans>Invoice</Trans>
              </Button>
            )}
            {(isActive || (isDraft && hasDeposit) || draftChoiceUnknown) &&
              (hasCommencedSalesTypeLine ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    {/* A disabled button fires no pointer events, so the
                          span carries the tooltip. */}
                    <span tabIndex={0}>
                      <Button
                        variant="secondary"
                        leftIcon={<LuCircleStop />}
                        isDisabled
                      >
                        <Trans>Cancel</Trans>
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    <Trans>
                      Ending a rental treated as a sale early is a manual
                      journal.
                    </Trans>
                  </TooltipContent>
                </Tooltip>
              ) : (
                <Button
                  variant="secondary"
                  leftIcon={<LuCircleStop />}
                  isDisabled={
                    !canUpdate ||
                    hasUnitOnRent ||
                    hasInvoicedPeriod ||
                    draftChoiceUnknown
                  }
                  onClick={() => open("cancel")}
                >
                  <Trans>Cancel</Trans>
                </Button>
              ))}
            {isActive && (
              <Button
                variant={allPeriodsBilled ? "primary" : "secondary"}
                leftIcon={<LuCircleCheck />}
                isDisabled={!canUpdate || !allLinesBack || !allPeriodsBilled}
                onClick={() => open("close")}
              >
                <Trans>Close</Trans>
              </Button>
            )}
            {isDraft && (
              <Button
                variant="secondary"
                leftIcon={<LuListChecks />}
                isDisabled={!canUpdate}
                asChild
              >
                <Link to={path.to.rentalAgreementSetup(id, "units")}>
                  <Trans>Continue Setup</Trans>
                </Link>
              </Button>
            )}
            {isDraft && (
              <Button
                variant="primary"
                leftIcon={<LuPlay />}
                isDisabled={!canUpdate || !hasLines || hasUnpricedUnit}
                onClick={() => open("activate")}
              >
                <Trans>Activate</Trans>
              </Button>
            )}
          </HStack>
        </HStack>
      </div>

      {current && (
        <Confirm
          action={current.action}
          isOpen={confirm.isOpen}
          title={current.title}
          text={current.text}
          confirmText={current.confirmText}
          confirmVariant={current.destructive ? "destructive" : "primary"}
          onCancel={confirm.onClose}
          onSubmit={confirm.onClose}
          details={
            action === "activate" ? (
              <RentalCommencementPreview
                rentalAgreement={rentalAgreement}
                lines={lines}
                leaseInputs={leaseInputs}
                leasePolicy={leasePolicy}
              />
            ) : undefined
          }
        >
          {current.intent && (
            <input type="hidden" name="intent" value={current.intent} />
          )}
        </Confirm>
      )}

      <RentalInvoiceModal
        open={invoiceDisclosure.isOpen}
        onClose={invoiceDisclosure.onClose}
        rentalAgreement={rentalAgreement}
        initialPeriods={hasPendingPeriod ? 1 : 0}
      />

      <ConfirmDelete
        action={path.to.deleteRentalAgreement(id)}
        isOpen={deleteDisclosure.isOpen}
        name={readableId}
        text={t`Are you sure you want to delete ${readableId}? This cannot be undone.`}
        onCancel={deleteDisclosure.onClose}
        onSubmit={deleteDisclosure.onClose}
      />

      {documentEdit.modal}
    </>
  );
};

export default RentalAgreementHeader;
