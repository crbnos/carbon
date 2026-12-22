// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { quoteStatus } from "@carbon/database/lifecycle";
import { getQuoteDisplayId } from "@carbon/documents/utils";
import {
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
  toast,
  toastError,
  useDisclosure,
  useViewport
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import {
  LuCheck,
  LuCheckCheck,
  LuChevronDown,
  LuCircleStop,
  LuCircleX,
  LuCopy,
  LuExternalLink,
  LuEye,
  LuFile,
  LuGitBranchPlus,
  LuLoaderCircle,
  LuShare2,
  LuTrash,
  LuTrophy
} from "react-icons/lu";
import { Link, useFetcher, useParams } from "react-router";
import { RevisionSuffix } from "~/components";
import { useAuditLog } from "~/components/AuditLog";
import {
  EditDocumentMenuItem,
  useDocumentEditModal
} from "~/components/DocumentEditModal";
import { usePanels } from "~/components/Layout";
import { RecordAction, RecordHeader } from "~/components/Layout/RecordHeader";
import ConfirmDelete from "~/components/Modals/ConfirmDelete";
import { usePermissions, useRouteData, useUser } from "~/hooks";
import { useCompanySettings } from "~/hooks/useCompanySettings";
import { isQuoteLocked } from "~/modules/sales/sales.models";
import type {
  Opportunity,
  Quotation,
  QuotationLine,
  QuotationPrice,
  QuotationShipment
} from "~/modules/sales/types";
import { quoteToSalesOrderPermission } from "~/modules/shared/shared.utils";
import { path } from "~/utils/path";
import QuoteFinalizeModal from "./QuoteFinalizeModal";
import QuoteStatus from "./QuoteStatus";
import QuoteToOrderDrawer from "./QuoteToOrderDrawer";

const QuoteHeader = () => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const { quoteId } = useParams();
  if (!quoteId) throw new Error("quoteId not found");
  const documentEdit = useDocumentEditModal("quote", quoteId);

  const { company } = useUser();
  const { toggleExplorer, toggleProperties } = usePanels();

  const routeData = useRouteData<{
    quote: Quotation;
    lines: QuotationLine[];
    opportunity: Opportunity;
    customer: { name: string | null } | null;
    prices: QuotationPrice[];
    shipment: QuotationShipment;
  }>(path.to.quote(quoteId));

  const eligibleLines = routeData?.lines.filter(
    (line) => line.status !== "No Quote"
  );

  const finalizeModal = useDisclosure();
  const convertToOrderModal = useDisclosure();
  const shareModal = useDisclosure();
  // With Digital Quotes off the share link opens nothing, so it is not offered.
  const externalLinkId = useCompanySettings()?.digitalQuoteEnabled
    ? routeData?.quote.externalLinkId
    : null;
  const createRevisionModal = useDisclosure();
  const deleteQuoteModal = useDisclosure();
  const [asRevision, setAsRevision] = useState(false);

  const statusFetcher = useFetcher<{}>();

  const { trigger: auditLogTrigger, drawer: auditLogDrawer } = useAuditLog({
    entityType: "salesQuote",
    entityId: quoteId,
    companyId: company.id,
    variant: "dropdown"
  });

  // Phones lead the action bar with the step the desktop highlights; Lost
  // sits beside Won while the quote is out with the customer.
  const isDraft = routeData?.quote?.status === "Draft";
  const isWinnable = ["Sent", "Ordered", "Partial"].includes(
    routeData?.quote?.status ?? ""
  );
  const finalizeSlot = isDraft ? "primary" : "overflow";
  const wonSlot = isWinnable ? "primary" : "overflow";
  const lostSlot =
    routeData?.quote?.status === "Sent" ? "secondary" : "overflow";
  const isExpired = routeData?.quote?.status === "Expired";
  const { isPhone } = useViewport();
  const nextStatuses: readonly NonNullable<Quotation["status"]>[] = routeData
    ?.quote?.status
    ? quoteStatus.next(routeData.quote.status)
    : [];
  const isReopenDisabled =
    !nextStatuses.includes("Draft") ||
    (routeData?.opportunity?.salesOrders.length ?? 0) > 0 ||
    statusFetcher.state !== "idle" ||
    !permissions.has(Permissions.Sales.Quotes.Edit);
  const reopen = () => {
    statusFetcher.submit(
      { status: "Draft" },
      {
        method: "post",
        action: path.to.quoteStatus(quoteId)
      }
    );
  };
  const menuItems = (
    <>
      {auditLogTrigger}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        shortcut={MENU_ITEM_SHORTCUTS.copy}
        onClick={() => {
          setAsRevision(false);
          createRevisionModal.onOpen();
        }}
      >
        <DropdownMenuIcon icon={<LuCopy />} />
        <Trans>Copy Quote</Trans>
      </DropdownMenuItem>
      <DropdownMenuItem
        onClick={() => {
          setAsRevision(true);
          createRevisionModal.onOpen();
        }}
      >
        <DropdownMenuIcon icon={<LuGitBranchPlus />} />
        <Trans>Create Quote Revision</Trans>
      </DropdownMenuItem>
      <DropdownMenuItem disabled={isReopenDisabled} onClick={reopen}>
        <DropdownMenuIcon icon={<LuLoaderCircle />} />
        <Trans>Reopen</Trans>
      </DropdownMenuItem>
      <DropdownMenuItem
        shortcut={MENU_ITEM_SHORTCUTS.delete}
        disabled={
          !permissions.has(Permissions.Sales.Quotes.Full) ||
          !permissions.is("employee") ||
          isQuoteLocked(routeData?.quote?.status)
        }
        destructive
        onClick={deleteQuoteModal.onOpen}
      >
        <DropdownMenuIcon icon={<LuTrash />} />
        <Trans>Delete Quote</Trans>
      </DropdownMenuItem>
    </>
  );
  const statusBadge = <QuoteStatus status={routeData?.quote?.status} />;
  // The ID with its revision (desktop title).
  const titleNode = (
    <span className="flex items-center gap-0">
      <span>{routeData?.quote?.quoteId}</span>
      <RevisionSuffix revisionId={routeData?.quote?.revisionId} />
    </span>
  );
  // Phones: the customer under the hero, then the revision the app bar
  // title (the ID alone) does not show.
  const revisionId = routeData?.quote?.revisionId ?? 0;
  const heroSubtitle =
    [routeData?.customer?.name, revisionId > 0 ? t`Rev ${revisionId}` : null]
      .filter(Boolean)
      .join(" · ") || undefined;
  return (
    <>
      <RecordHeader
        title={titleNode}
        subtitle={heroSubtitle}
        titleTo={path.to.quoteDetails(quoteId)}
        copyValue={getQuoteDisplayId(routeData?.quote)}
        menu={menuItems}
        status={statusBadge}
        onToggleExplorer={toggleExplorer}
        onToggleProperties={toggleProperties}
        actions={
          <>
            {externalLinkId && routeData?.quote.status === "Sent" ? (
              <RecordAction slot="overflow">
                <Button
                  onClick={shareModal.onOpen}
                  leftIcon={<LuShare2 />}
                  variant="secondary"
                >
                  <Trans>Share</Trans>
                </Button>
              </RecordAction>
            ) : (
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
                    {externalLinkId && (
                      <DropdownMenuItem asChild>
                        <a
                          target="_blank"
                          href={path.to.externalQuote(externalLinkId)}
                          rel="noreferrer"
                        >
                          <DropdownMenuIcon icon={<LuExternalLink />} />
                          <Trans>Digital Quote</Trans>
                        </a>
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem asChild>
                      <a
                        target="_blank"
                        href={path.to.file.quote(quoteId)}
                        rel="noreferrer"
                      >
                        <DropdownMenuIcon icon={<LuFile />} />
                        <Trans>PDF</Trans>
                      </a>
                    </DropdownMenuItem>
                    {documentEdit.canEdit && (
                      <EditDocumentMenuItem
                        onSelect={documentEdit.openEditor}
                      />
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </RecordAction>
            )}

            <RecordAction slot={finalizeSlot}>
              <Button
                onClick={finalizeModal.onOpen}
                isDisabled={
                  routeData?.quote?.status !== "Draft" ||
                  !permissions.has(Permissions.Sales.Quotes.Edit) ||
                  !eligibleLines?.length
                }
                variant={isDraft ? "primary" : "secondary"}
                leftIcon={<LuCheckCheck />}
              >
                <Trans>Finalize</Trans>
              </Button>
            </RecordAction>

            <RecordAction slot={wonSlot}>
              <Button
                isDisabled={
                  routeData?.quote?.status !== "Sent" ||
                  !permissions.has(quoteToSalesOrderPermission)
                }
                leftIcon={<LuTrophy />}
                variant={isWinnable ? "primary" : "secondary"}
                onClick={convertToOrderModal.onOpen}
              >
                <Trans>Won</Trans>
              </Button>
            </RecordAction>

            <RecordAction slot={lostSlot}>
              <statusFetcher.Form
                method="post"
                action={path.to.quoteStatus(quoteId)}
              >
                <input type="hidden" name="status" value="Lost" />
                <Button
                  isDisabled={
                    routeData?.quote?.status !== "Sent" ||
                    statusFetcher.state !== "idle" ||
                    !permissions.has(Permissions.Sales.Quotes.Edit)
                  }
                  isLoading={
                    statusFetcher.state !== "idle" &&
                    statusFetcher.formData?.get("status") === "Lost"
                  }
                  leftIcon={<LuCircleX />}
                  type="submit"
                  variant={
                    ["Sent", "Lost"].includes(routeData?.quote?.status ?? "")
                      ? "destructive"
                      : "secondary"
                  }
                >
                  <Trans>Lost</Trans>
                </Button>
              </statusFetcher.Form>
            </RecordAction>

            {isDraft && (
              <RecordAction slot="overflow">
                <statusFetcher.Form
                  method="post"
                  action={path.to.quoteStatus(quoteId)}
                >
                  <input type="hidden" name="status" value="Cancelled" />
                  <Button
                    isDisabled={
                      statusFetcher.state !== "idle" ||
                      !permissions.has(Permissions.Sales.Quotes.Edit)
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

            {/* Phones: an Expired quote has no other step, so Reopen (also
                in the ⋯ menu) leads the action bar. */}
            {isPhone && isExpired && (
              <RecordAction slot="primary">
                <Button
                  leftIcon={<LuLoaderCircle />}
                  isDisabled={isReopenDisabled}
                  isLoading={
                    statusFetcher.state !== "idle" &&
                    statusFetcher.formData?.get("status") === "Draft"
                  }
                  onClick={reopen}
                >
                  <Trans>Reopen</Trans>
                </Button>
              </RecordAction>
            )}
          </>
        }
      />
      <QuoteFinalizeModal
        open={finalizeModal.isOpen}
        quote={routeData?.quote}
        shipment={routeData?.shipment ?? null}
        onClose={finalizeModal.onClose}
        // @ts-expect-error TS2339 - TODO: fix type
        defaultCc={routeData?.defaultCc ?? []}
      />
      <CreateRevisionModal
        open={createRevisionModal.isOpen}
        quote={routeData?.quote}
        asRevision={asRevision}
        onClose={createRevisionModal.onClose}
      />
      <ShareQuoteModal
        open={shareModal.isOpen}
        id={quoteId}
        externalLinkId={routeData?.quote.externalLinkId ?? undefined}
        onClose={shareModal.onClose}
      />
      {/* we use isOpen so we don't lose state */}
      <QuoteToOrderDrawer
        isOpen={convertToOrderModal.isOpen}
        onClose={convertToOrderModal.onClose}
        quote={routeData?.quote!}
        lines={eligibleLines ?? []}
        pricing={routeData?.prices ?? []}
      />
      <ConfirmDelete
        action={path.to.deleteQuote(quoteId)}
        isOpen={deleteQuoteModal.isOpen}
        name={getQuoteDisplayId(routeData?.quote)}
        text={t`Are you sure you want to delete ${getQuoteDisplayId(
          routeData?.quote
        )}? This cannot be undone.`}
        onCancel={() => {
          deleteQuoteModal.onClose();
        }}
        onSubmit={() => {
          deleteQuoteModal.onClose();
        }}
      />
      {auditLogDrawer}
      {documentEdit.modal}
    </>
  );
};

export default QuoteHeader;

function CreateRevisionModal({
  open,
  quote,
  asRevision,
  onClose
}: {
  open: boolean;
  quote?: Quotation;
  asRevision: boolean;
  onClose: () => void;
}) {
  if (!quote) return null;
  return (
    <Modal open={open} onOpenChange={onClose}>
      <ModalContent>
        <CreateRevisionBody
          quote={quote}
          asRevision={asRevision}
          onClose={onClose}
        />
      </ModalContent>
    </Modal>
  );
}

function CreateRevisionBody({
  quote,
  asRevision,
  onClose
}: {
  quote: Quotation;
  asRevision: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [newQuoteId, setNewQuoteId] = useState<string | null>(null);
  const fetcher = useFetcher<
    | { success: false; message: string }
    | { success: true; data: { newQuoteId: string } }
  >();

  useEffect(() => {
    if (fetcher.data?.success === false) {
      toastError(fetcher.data.message, fetcher.data);
    }

    if (fetcher.data?.success === true) {
      toast.success(
        asRevision
          ? t`Successfully created a new revision`
          : t`Successfully copied quote`
      );
      setNewQuoteId(fetcher.data?.data.newQuoteId ?? null);
    }
    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
  }, [fetcher.data?.success, t]);

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          {asRevision ? (
            <Trans>Create Quote Revision</Trans>
          ) : (
            <Trans>Copy Quote</Trans>
          )}
        </ModalTitle>
        <ModalDescription>
          {asRevision ? (
            <Trans>The quote will be copied with a revision suffix</Trans>
          ) : (
            <Trans>Create a quote with a new quote ID</Trans>
          )}
        </ModalDescription>
      </ModalHeader>
      {newQuoteId ? (
        <>
          <ModalBody>
            <div className="flex flex-col items-center justify-center py-8">
              <div>
                <LuCheck className="w-16 h-16 text-green-500" />
              </div>
              <h2 className="animate-fade-in">
                <Trans>The quote has been created</Trans>
              </h2>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button asChild>
              <Link to={path.to.quoteDetails(newQuoteId)}>
                <Trans>Open</Trans>
              </Link>
            </Button>
          </ModalFooter>
        </>
      ) : (
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <fetcher.Form
            method="post"
            action={path.to.quoteDuplicate(quote.id!)}
          >
            <input type="hidden" name="quoteId" value={quote?.id ?? ""} />
            <input
              type="hidden"
              name="asRevision"
              value={asRevision ? "true" : "false"}
            />
            <Button
              isLoading={fetcher.state !== "idle"}
              isDisabled={fetcher.state !== "idle"}
              variant="primary"
              type="submit"
            >
              {asRevision ? (
                <Trans>Create Revision</Trans>
              ) : (
                <Trans>Copy Quote</Trans>
              )}
            </Button>
          </fetcher.Form>
        </ModalFooter>
      )}
    </>
  );
}

function ShareQuoteModal({
  open,
  id,
  externalLinkId,
  onClose
}: {
  open: boolean;
  id?: string;
  externalLinkId?: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  if (!externalLinkId) return null;
  if (typeof window === "undefined") return null;

  const digitalQuoteUrl = `${window.location.origin}${path.to.externalQuote(
    externalLinkId
  )}`;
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
            <Trans>Share Quote</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>Copy this link to share the quote with a customer</Trans>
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
