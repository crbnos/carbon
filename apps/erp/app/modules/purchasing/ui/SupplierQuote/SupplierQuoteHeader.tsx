// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { useRevalidator } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Copy,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  InputGroup,
  InputRightElement,
  MENU_ITEM_SHORTCUTS,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Status,
  useDisclosure,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useMemo, useState } from "react";
import {
  LuCheckCheck,
  LuChevronDown,
  LuCircleStop,
  LuExternalLink,
  LuEye,
  LuGitCompare,
  LuLoaderCircle,
  LuSend,
  LuShoppingCart,
  LuTrash,
  LuTriangleAlert
} from "react-icons/lu";
import type { FetcherWithComponents } from "react-router";
import { useFetcher, useParams } from "react-router";
import { usePanels } from "~/components/Layout";
import { RecordAction, RecordHeader } from "~/components/Layout/RecordHeader";
import ConfirmDelete from "~/components/Modals/ConfirmDelete";
import {
  usePermissions,
  useRouteData,
  useSupplierApprovalRequired
} from "~/hooks";
import { isSupplierQuoteLocked } from "~/modules/purchasing/purchasing.models";
import type {
  SupplierInteraction,
  SupplierQuote,
  SupplierQuoteLine,
  SupplierQuoteLinePrice
} from "~/modules/purchasing/types";
import { supplierQuoteToPurchaseOrderPermission } from "~/modules/shared/shared.utils";
import { useSuppliers } from "~/stores/suppliers";
import { path } from "~/utils/path";
import SupplierQuoteCompareDrawer from "./SupplierQuoteCompareDrawer";
import SupplierQuoteSendModal from "./SupplierQuoteSendModal";
import SupplierQuoteStatus from "./SupplierQuoteStatus";
import SupplierQuoteToOrderDrawer from "./SupplierQuoteToOrderDrawer";

const SupplierQuoteHeader = () => {
  const { id } = useParams();
  if (!id) throw new Error("id not found");

  const { toggleExplorer, toggleProperties } = usePanels();
  const { t } = useLingui();
  const permissions = usePermissions();
  const revalidator = useRevalidator();

  const supplierApprovalRequired = useSupplierApprovalRequired();
  const routeData = useRouteData<{
    quote: SupplierQuote;
    lines: SupplierQuoteLine[];
    interaction: SupplierInteraction;
    prices: SupplierQuoteLinePrice[];
    siblingQuotes: (SupplierQuote & {
      supplier: { id: string; name: string };
    })[];
  }>(path.to.supplierQuote(id));

  const [suppliers] = useSuppliers();
  const isSupplierApproved = useMemo(
    () =>
      !supplierApprovalRequired ||
      suppliers.find((s) => s.id === routeData?.quote?.supplierId)
        ?.supplierStatus === "Active",
    [supplierApprovalRequired, routeData?.quote?.supplierId, suppliers]
  );

  const isOutsideProcessing =
    routeData?.quote?.supplierQuoteType === "Outside Processing";

  const convertToOrderModal = useDisclosure();
  const compareModal = useDisclosure();
  const deleteModal = useDisclosure();
  const shareModal = useDisclosure();
  const finalizeModal = useDisclosure();
  const sendModal = useDisclosure();

  const finalizeFetcher = useFetcher<{}>();
  const sendFetcher = useFetcher<{}>();
  const statusFetcher = useFetcher<{}>();

  const hasLines = routeData?.lines && routeData.lines.length > 0;
  const isLocked = isSupplierQuoteLocked(routeData?.quote?.status);
  const quoteStatus: string = routeData?.quote?.status ?? "";
  const editableStatuses = ["Draft", "Declined"];
  const isEditableStatus = editableStatuses.includes(quoteStatus);

  // Get the first linked RFQ ID for comparison
  const linkedRfqId = routeData?.interaction.purchasingRfq?.id ?? null;

  // Check if sibling quotes exist (for showing Compare option)
  const hasSiblingQuotes = (routeData?.siblingQuotes ?? []).length > 0;

  const canSend =
    isEditableStatus &&
    permissions.has(Permissions.Purchasing.SupplierQuotes.Edit) &&
    hasLines;

  const canFinalize = ["Draft", "Declined"].includes(quoteStatus);

  const menuItems = (
    <>
      <DropdownMenuItem
        disabled={
          routeData?.quote?.status === "Draft" ||
          statusFetcher.state !== "idle" ||
          !permissions.has(Permissions.Purchasing.SupplierQuotes.Edit)
        }
        onClick={() => {
          statusFetcher.submit(
            { status: "Draft" },
            {
              method: "post",
              action: path.to.supplierQuoteStatus(id)
            }
          );
        }}
      >
        <DropdownMenuIcon icon={<LuLoaderCircle />} />
        <Trans>Reopen</Trans>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        shortcut={MENU_ITEM_SHORTCUTS.delete}
        disabled={
          isLocked ||
          !permissions.has(Permissions.Purchasing.SupplierQuotes.Full) ||
          !permissions.is("employee")
        }
        destructive
        onClick={deleteModal.onOpen}
      >
        <DropdownMenuIcon icon={<LuTrash />} />
        <Trans>Delete Supplier Quote</Trans>
      </DropdownMenuItem>
    </>
  );
  const statusBadges = (
    <>
      <SupplierQuoteStatus status={routeData?.quote?.status} />
      {isOutsideProcessing && (
        <Badge variant="default">{routeData?.quote?.supplierQuoteType}</Badge>
      )}
      {supplierApprovalRequired && !isSupplierApproved && (
        <Status color="red">
          <Trans>Unapproved Supplier</Trans>
        </Status>
      )}
    </>
  );
  return (
    <>
      <RecordHeader
        title={routeData?.quote?.supplierQuoteId}
        titleTo={path.to.supplierQuoteDetails(id)}
        copyValue={routeData?.quote?.supplierQuoteId ?? ""}
        menu={menuItems}
        status={statusBadges}
        onToggleExplorer={toggleExplorer}
        onToggleProperties={toggleProperties}
        actions={
          <>
            <RecordAction slot="overflow">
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
                      href={path.to.externalSupplierQuote(
                        (routeData?.quote as any).externalLinkId
                      )}
                      rel="noreferrer"
                    >
                      <DropdownMenuIcon icon={<LuExternalLink />} />
                      <Trans>Digital Quote</Trans>
                    </a>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </RecordAction>

            {canSend && (
              <RecordAction slot="primary">
                <Button
                  onClick={sendModal.onOpen}
                  isLoading={sendFetcher.state !== "idle"}
                  isDisabled={
                    quoteStatus == "Active" ||
                    sendFetcher.state !== "idle" ||
                    !permissions.has(
                      Permissions.Purchasing.SupplierQuotes.Edit
                    ) ||
                    !hasLines
                  }
                  variant="primary"
                  leftIcon={<LuSend />}
                >
                  <Trans>Send</Trans>
                </Button>
              </RecordAction>
            )}

            {canFinalize && (
              <RecordAction slot="secondary">
                <Button
                  onClick={() => {
                    revalidator.revalidate();
                    finalizeModal.onOpen();
                  }}
                  isLoading={finalizeFetcher.state !== "idle"}
                  isDisabled={
                    finalizeFetcher.state !== "idle" ||
                    !permissions.has(
                      Permissions.Purchasing.SupplierQuotes.Edit
                    ) ||
                    !hasLines
                  }
                  variant="secondary"
                  leftIcon={<LuCheckCheck />}
                >
                  <Trans>Finalize</Trans>
                </Button>
              </RecordAction>
            )}

            {routeData?.quote?.status === "Active" &&
              (hasSiblingQuotes ? (
                <RecordAction slot="primary">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        isDisabled={
                          !permissions.has(
                            supplierQuoteToPurchaseOrderPermission
                          ) || !isSupplierApproved
                        }
                        variant="primary"
                        leftIcon={<LuShoppingCart />}
                        rightIcon={<LuChevronDown />}
                      >
                        <Trans>Order</Trans>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuItem onClick={convertToOrderModal.onOpen}>
                        <DropdownMenuIcon icon={<LuShoppingCart />} />
                        <Trans>Order</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={compareModal.onOpen}>
                        <DropdownMenuIcon icon={<LuGitCompare />} />
                        <Trans>Compare and Order</Trans>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </RecordAction>
              ) : (
                <RecordAction slot="primary">
                  <Button
                    isDisabled={
                      !permissions.has(
                        supplierQuoteToPurchaseOrderPermission
                      ) || !isSupplierApproved
                    }
                    variant="primary"
                    leftIcon={<LuShoppingCart />}
                    onClick={convertToOrderModal.onOpen}
                  >
                    <Trans>Order</Trans>
                  </Button>
                </RecordAction>
              ))}

            {routeData?.quote?.status === "Draft" && (
              <RecordAction slot="overflow">
                <statusFetcher.Form
                  method="post"
                  action={path.to.supplierQuoteStatus(id)}
                >
                  <input type="hidden" name="status" value="Cancelled" />
                  <Button
                    isDisabled={
                      statusFetcher.state !== "idle" ||
                      !permissions.has(
                        Permissions.Purchasing.SupplierQuotes.Edit
                      )
                    }
                    isLoading={
                      statusFetcher.state !== "idle" &&
                      statusFetcher.formData?.get("status") === "Cancelled"
                    }
                    leftIcon={<LuCircleStop />}
                    type="submit"
                    variant="secondary"
                  >
                    <Trans>Cancel</Trans>
                  </Button>
                </statusFetcher.Form>
              </RecordAction>
            )}
          </>
        }
      />

      <SupplierQuoteToOrderDrawer
        isOpen={convertToOrderModal.isOpen}
        onClose={convertToOrderModal.onClose}
        quote={routeData?.quote!}
        lines={routeData?.lines ?? []}
        pricing={routeData?.prices ?? []}
      />
      <ConfirmDelete
        action={path.to.deleteSupplierQuote(id)}
        isOpen={deleteModal.isOpen}
        name={routeData?.quote?.supplierQuoteId ?? "supplier quote"}
        text={t`Are you sure you want to delete ${routeData?.quote?.supplierQuoteId}? This cannot be undone.`}
        onCancel={() => {
          deleteModal.onClose();
        }}
        onSubmit={() => {
          deleteModal.onClose();
        }}
      />
      <SupplierQuoteFinalizeModal
        quote={routeData?.quote}
        lines={routeData?.lines ?? []}
        prices={routeData?.prices ?? []}
        open={finalizeModal.isOpen}
        onClose={finalizeModal.onClose}
        fetcher={finalizeFetcher}
      />
      <SupplierQuoteSendModal
        quote={routeData?.quote}
        lines={routeData?.lines ?? []}
        open={sendModal.isOpen}
        onClose={sendModal.onClose}
        fetcher={sendFetcher}
        externalLinkId={routeData?.quote?.externalLinkId ?? ""}
        // @ts-expect-error TS2339 - TODO: fix type
        defaultCc={routeData?.defaultCc ?? []}
      />
      <ShareQuoteModal
        id={id}
        externalLinkId={routeData?.quote?.externalLinkId || ""}
        onClose={shareModal.onClose}
        isOpen={shareModal.isOpen}
      />
      {linkedRfqId && (
        <SupplierQuoteCompareDrawer
          isOpen={compareModal.isOpen}
          onClose={compareModal.onClose}
          purchasingRfqId={linkedRfqId}
        />
      )}
    </>
  );
};

function SupplierQuoteFinalizeModal({
  quote,
  lines,
  prices: loadedPrices,
  open,
  onClose,
  fetcher
}: {
  quote?: SupplierQuote;
  lines: SupplierQuoteLine[];
  prices: SupplierQuoteLinePrice[];
  open: boolean;
  onClose: () => void;
  fetcher: FetcherWithComponents<{}>;
}) {
  const { id } = useParams();
  const { carbon } = useCarbon();
  // The price grid saves each cell on its own and does not load the page
  // again, so the page's prices can lack one typed a moment ago. Read them
  // when the dialog opens; until they arrive nothing can be finalized.
  // If the read fails, the page's prices are checked.
  const [read, setRead] = useState<SupplierQuoteLinePrice[] | "failed" | null>(
    null
  );
  const prices = read === "failed" ? loadedPrices : read;
  useEffect(() => {
    if (!open || !carbon || !id) return;
    let isCurrent = true;
    setRead(null);
    carbon
      .from("supplierQuoteLinePrice")
      .select("*")
      .eq("supplierQuoteId", id)
      .then(({ data, error }) => {
        if (isCurrent) setRead(error ? "failed" : data);
      });
    return () => {
      isCurrent = false;
    };
  }, [open, carbon, id]);
  if (!id) throw new Error("id not found");

  // Validation logic: A line is valid if at least ONE quantity has both price and lead time
  // (not all quantities need them)
  const warningLineReadableIds = (prices === null ? [] : lines)
    .filter((line) => {
      if (!line.id) return true; // Missing line ID is an error

      const linePrices = (prices ?? []).filter(
        (price) => price.supplierQuoteLineId === line.id
      );

      // Check if at least one quantity has both valid price and lead time
      const hasValidPriceAndLeadTime = linePrices.some(
        (price) =>
          price.supplierUnitPrice !== null &&
          price.supplierUnitPrice !== 0 &&
          price.leadTime !== null &&
          price.leadTime !== 0
      );

      // If no valid price/lead time found, this line has a warning
      return !hasValidPriceAndLeadTime;
    })
    .map((line) => line.itemReadableId)
    .filter((id): id is string => id !== undefined);

  const hasErrors = warningLineReadableIds.length > 0;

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
        <ModalHeader>
          <ModalTitle>
            <Trans>Finalize</Trans> {quote?.supplierQuoteId}
          </ModalTitle>
          <ModalDescription>
            <Trans>Are you sure you want to finalize the supplier quote?</Trans>
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <VStack spacing={4}>
            {hasErrors && (
              <Alert variant="destructive">
                <LuTriangleAlert className="h-4 w-4" />
                <AlertTitle>
                  <Trans>Lines need prices or lead times</Trans>
                </AlertTitle>
                <AlertDescription>
                  <Trans>
                    The following line items are missing prices or lead times:
                  </Trans>
                  <ul className="list-disc py-2 pl-4">
                    {warningLineReadableIds.map((readableId) => (
                      <li key={readableId}>{readableId}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
          </VStack>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <fetcher.Form
            method="post"
            action={path.to.supplierQuoteFinalize(id)}
            onSubmit={onClose}
          >
            <Button
              type="submit"
              isDisabled={
                prices === null || hasErrors || fetcher.state !== "idle"
              }
              isLoading={fetcher.state !== "idle"}
            >
              <Trans>Finalize</Trans>
            </Button>
          </fetcher.Form>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function ShareQuoteModal({
  id,
  externalLinkId,
  onClose,
  isOpen
}: {
  id?: string;
  externalLinkId?: string;
  onClose: () => void;
  isOpen: boolean;
}) {
  const { t } = useLingui();
  if (!externalLinkId) return null;
  if (typeof window === "undefined") return null;

  const digitalQuoteUrl = `${
    window.location.origin
  }${path.to.externalSupplierQuote(externalLinkId)}`;
  return (
    <Modal
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Share Quote</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>Copy this link to share the quote with a supplier</Trans>
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <InputGroup>
            <Input aria-label={t`Share link`} value={digitalQuoteUrl} />
            <InputRightElement>
              <Copy text={digitalQuoteUrl} />
            </InputRightElement>
          </InputGroup>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Close</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

export default SupplierQuoteHeader;
