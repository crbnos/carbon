// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { useRuleViolations } from "@carbon/ee/rules";
import { Select, Submit, ValidatedForm } from "@carbon/form";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  DropdownMenuIcon,
  DropdownMenuItem,
  MENU_ITEM_SHORTCUTS,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  useDisclosure,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import {
  LuCircleCheck,
  LuCircleX,
  LuLoaderCircle,
  LuTrash,
  LuTriangleAlert
} from "react-icons/lu";
import { RiProgress4Line } from "react-icons/ri";
import type { FetcherWithComponents } from "react-router";
import { useFetcher, useParams } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { usePanels } from "~/components/Layout";
import { RecordAction, RecordHeader } from "~/components/Layout/RecordHeader";
import ConfirmDelete from "~/components/Modals/ConfirmDelete";
import { usePermissions, useRouteData, useUser } from "~/hooks";
import { isSalesRfqLocked } from "~/modules/sales/sales.models";
import type {
  Opportunity,
  SalesRFQ,
  SalesRFQLine
} from "~/modules/sales/types";
import { salesRfqToQuotePermission } from "~/modules/shared/shared.utils";
import { path } from "~/utils/path";
import SalesRFQStatus from "./SalesRFQStatus";

const SalesRFQHeader = () => {
  const { t } = useLingui();
  const { rfqId } = useParams();
  if (!rfqId) throw new Error("rfqId not found");

  const convertToQuoteModal = useDisclosure();
  const requiresCustomerAlert = useDisclosure();
  const noQuoteReasonModal = useDisclosure();
  const deleteRFQModal = useDisclosure();
  const { toggleExplorer, toggleProperties } = usePanels();

  const permissions = usePermissions();

  const routeData = useRouteData<{
    rfqSummary: SalesRFQ;
    lines: SalesRFQLine[];
    opportunity: Opportunity;
  }>(path.to.salesRfq(rfqId));

  const status = routeData?.rfqSummary?.status ?? "Draft";
  const isLocked = isSalesRfqLocked(status);

  const statusFetcher = useFetcher<{}>();

  // Phones lead the action bar with the step the desktop highlights; No
  // Quote sits beside Quote while both are open.
  const readyForQuoteSlot = status === "Draft" ? "primary" : "overflow";
  const isQuotable = ["Ready for Quote", "Quoted"].includes(status);
  const quoteSlot = isQuotable ? "primary" : "overflow";
  const noQuoteSlot = status === "Ready for Quote" ? "secondary" : "overflow";
  const menuItems = (
    <>
      <DropdownMenuItem
        disabled={
          routeData?.rfqSummary?.status === "Draft" ||
          (routeData?.opportunity?.quotes.length ?? 0) > 0 ||
          statusFetcher.state !== "idle" ||
          !permissions.has(Permissions.Sales.Rfqs.Edit)
        }
        onClick={() => {
          statusFetcher.submit(
            { status: "Draft" },
            {
              method: "post",
              action: path.to.salesRfqStatus(rfqId)
            }
          );
        }}
      >
        <DropdownMenuIcon icon={<LuLoaderCircle />} />
        <Trans>Reopen</Trans>
      </DropdownMenuItem>
      <DropdownMenuItem
        shortcut={MENU_ITEM_SHORTCUTS.delete}
        disabled={
          isLocked ||
          !permissions.has(Permissions.Sales.Rfqs.Full) ||
          !permissions.is("employee")
        }
        destructive
        onClick={deleteRFQModal.onOpen}
      >
        <DropdownMenuIcon icon={<LuTrash />} />
        <Trans>Delete RFQ</Trans>
      </DropdownMenuItem>
    </>
  );
  const statusBadge = <SalesRFQStatus status={routeData?.rfqSummary?.status} />;
  return (
    <>
      <RecordHeader
        title={routeData?.rfqSummary?.rfqId}
        titleTo={path.to.salesRfqDetails(rfqId)}
        copyValue={routeData?.rfqSummary?.rfqId ?? ""}
        menu={menuItems}
        status={statusBadge}
        onToggleExplorer={toggleExplorer}
        onToggleProperties={toggleProperties}
        actions={
          <>
            {routeData?.rfqSummary?.customerId ? (
              <RecordAction slot={readyForQuoteSlot}>
                <statusFetcher.Form
                  method="post"
                  action={path.to.salesRfqStatus(rfqId)}
                >
                  <input type="hidden" name="status" value="Ready for Quote" />
                  <Button
                    isDisabled={
                      status !== "Draft" ||
                      routeData?.lines?.length === 0 ||
                      !permissions.has(Permissions.Sales.Rfqs.Edit)
                    }
                    isLoading={
                      statusFetcher.state !== "idle" &&
                      statusFetcher.formData?.get("status") ===
                        "Ready for Quote"
                    }
                    leftIcon={<LuCircleCheck />}
                    variant={status === "Draft" ? "primary" : "secondary"}
                    type="submit"
                  >
                    <Trans>Ready for Quote</Trans>
                  </Button>
                </statusFetcher.Form>
              </RecordAction>
            ) : (
              <RecordAction slot={readyForQuoteSlot}>
                <Button
                  isDisabled={
                    status !== "Ready for Quote" ||
                    routeData?.lines?.length === 0 ||
                    !permissions.has(Permissions.Sales.Rfqs.Edit)
                  }
                  leftIcon={<LuCircleCheck />}
                  variant={status === "Draft" ? "primary" : "secondary"}
                  onClick={requiresCustomerAlert.onOpen}
                >
                  <Trans>Ready for Quote</Trans>
                </Button>
              </RecordAction>
            )}

            <RecordAction slot={quoteSlot}>
              <Button
                isLoading={statusFetcher.state !== "idle"}
                isDisabled={
                  status !== "Ready for Quote" ||
                  routeData?.lines?.length === 0 ||
                  !permissions.has(salesRfqToQuotePermission)
                }
                leftIcon={<RiProgress4Line />}
                type="submit"
                variant={isQuotable ? "primary" : "secondary"}
                onClick={convertToQuoteModal.onOpen}
              >
                <Trans>Quote</Trans>
              </Button>
            </RecordAction>
            {/* <statusFetcher.Form
          method="post"
          action={path.to.salesRfqStatus(rfqId)}
        >
          <input type="hidden" name="status" value="Closed" />
          <Button
            isDisabled={
              status !== "Ready for Quote" ||
              statusFetcher.state !== "idle" ||
              !permissions.has({ "sales.rfqs": "Edit" })
            }
            isLoading={
              statusFetcher.state !== "idle" &&
              statusFetcher.formData?.get("status") === "Closed"
            }
            leftIcon={<LuCircleX />}
            type="submit"
            variant={
              ["Ready for Quote", "Closed"].includes(status)
                ? "destructive"
                : "secondary"
            }
          >
            No Quote
          </Button>
        </statusFetcher.Form> */}
            <RecordAction slot={noQuoteSlot}>
              <Button
                onClick={noQuoteReasonModal.onOpen}
                isDisabled={
                  status !== "Ready for Quote" ||
                  statusFetcher.state !== "idle" ||
                  !permissions.has(Permissions.Sales.Rfqs.Edit)
                }
                isLoading={
                  statusFetcher.state !== "idle" &&
                  statusFetcher.formData?.get("status") === "Closed"
                }
                leftIcon={<LuCircleX />}
                variant={
                  ["Ready for Quote", "Closed"].includes(status)
                    ? "destructive"
                    : "secondary"
                }
              >
                <Trans>No Quote</Trans>
              </Button>
            </RecordAction>
          </>
        }
      />
      <ConvertToQuoteModal
        open={convertToQuoteModal.isOpen}
        lines={routeData?.lines ?? []}
        rfqId={rfqId}
        onClose={convertToQuoteModal.onClose}
      />
      <RequiresCustomerAlert
        open={requiresCustomerAlert.isOpen}
        onClose={requiresCustomerAlert.onClose}
      />
      <NoQuoteReasonModal
        open={noQuoteReasonModal.isOpen}
        fetcher={statusFetcher}
        rfqId={rfqId}
        onClose={noQuoteReasonModal.onClose}
      />
      <ConfirmDelete
        action={path.to.deleteSalesRfq(rfqId)}
        isOpen={deleteRFQModal.isOpen}
        name={routeData?.rfqSummary?.rfqId!}
        text={t`Are you sure you want to delete ${
          routeData?.rfqSummary?.rfqId!
        }? This cannot be undone.`}
        onCancel={() => {
          deleteRFQModal.onClose();
        }}
        onSubmit={() => {
          deleteRFQModal.onClose();
        }}
      />
    </>
  );
};

export default SalesRFQHeader;

const rfqNoQuoteReasonValidator = z.object({
  status: z.enum(["Closed"]),
  noQuoteReasonId: zfd.text(z.string().optional())
});

function NoQuoteReasonModal({
  open,
  fetcher,
  rfqId,
  onClose
}: {
  open: boolean;
  fetcher: FetcherWithComponents<{}>;
  rfqId: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const user = useUser();
  const [noQuoteReasons, setNoQuoteReasons] = useState<
    {
      label: string;
      value: string;
    }[]
  >([]);
  const { carbon } = useCarbon();
  const fetchReasons = async () => {
    if (!carbon) return;
    const { data } = await carbon
      .from("noQuoteReason")
      .select("*")
      .eq("companyId", user.company.id);

    setNoQuoteReasons(
      data?.map((reason) => ({ label: reason.name, value: reason.id })) ?? []
    );
  };

  useEffect(() => {
    if (open) fetchReasons();
    // oxlint-disable-next-line react/exhaustive-deps -- load the reasons each time the modal opens
  }, [open]);

  return (
    <Modal open={open} onOpenChange={(open) => !open && onClose()}>
      <ModalContent>
        <ValidatedForm
          method="post"
          action={path.to.salesRfqStatus(rfqId)}
          validator={rfqNoQuoteReasonValidator}
          fetcher={fetcher}
          onSubmit={() => {
            onClose();
          }}
        >
          <ModalHeader>
            <ModalTitle>
              <Trans>No Quote Reason</Trans>
            </ModalTitle>
            <ModalDescription>
              <Trans>Select a reason for why the quote was not created.</Trans>
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            <input type="hidden" name="status" value="Closed" />
            <VStack spacing={2}>
              <Select
                name="noQuoteReasonId"
                label={t`No Quote Reason`}
                options={noQuoteReasons}
              />
            </VStack>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Submit withBlocker={false}>
              <Trans>Save</Trans>
            </Submit>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}

function RequiresCustomerAlert({
  open,
  onClose
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Modal open={open} onOpenChange={(open) => !open && onClose()}>
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Cannot convert RFQ to quote</Trans>
          </ModalTitle>
        </ModalHeader>
        <ModalBody>
          <Alert variant="destructive">
            <LuTriangleAlert className="h-4 w-4" />
            <AlertTitle>
              <Trans>RFQ has no customer</Trans>
            </AlertTitle>
            <AlertDescription>
              <Trans>
                In order to convert this RFQ to a quote, it must be associated
                with a customer.
              </Trans>
            </AlertDescription>
          </Alert>
        </ModalBody>
        <ModalFooter>
          <Button onClick={onClose}>
            <Trans>OK</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function ConvertToQuoteModal({
  open,
  lines,
  rfqId,
  onClose
}: {
  open: boolean;
  lines: SalesRFQLine[];
  rfqId: string;
  onClose: () => void;
}) {
  const routeData = useRouteData<{ rfqSummary: SalesRFQ }>(
    path.to.salesRfq(rfqId)
  );

  // Converting re-evaluates sales rules across the RFQ's mapped lines (the
  // terminal gate in the action) before the server function mints quote lines.
  // Route the submission through the violations hook so a blocked convert
  // opens the shared modal instead of silently doing nothing.
  const ruleViolations = useRuleViolations({
    action: path.to.salesRfqConvert(rfqId),
    onSuccess: onClose
  });
  const fetcher = ruleViolations.fetcher as ReturnType<
    typeof useFetcher<{ error: string | null; violations?: unknown[] }>
  >;
  const isLoading = fetcher.state !== "idle";
  const linesWithoutItems = lines.filter((line) => !line.itemId);
  const requiresPartNumbers = linesWithoutItems.length > 0;
  const requiresCustomer = !routeData?.rfqSummary?.customerId;

  // NOTE: do NOT close on `fetcher.state === "loading"`. A fetcher passes
  // through `loading` (revalidation) even when the action RETURNS data, so that
  // would unmount this modal — and the nested ViolationModal — the moment the
  // sales-rule gate returns violations. Closing is owned by the hook's
  // `onSuccess`, which fires only when the action actually succeeded.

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
            <Trans>Convert to Quote</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>Are you sure you want to convert the RFQ to a quote?</Trans>
          </ModalDescription>
        </ModalHeader>

        <ModalBody>
          {requiresCustomer && (
            <Alert variant="destructive">
              <LuTriangleAlert className="h-4 w-4" />
              <AlertTitle>
                <Trans>RFQ has no customer</Trans>
              </AlertTitle>
              <AlertDescription>
                <Trans>
                  In order to convert this RFQ to a quote, it must have a
                  customer.
                </Trans>
              </AlertDescription>
            </Alert>
          )}
          {requiresPartNumbers && (
            <Alert variant="warning">
              <LuTriangleAlert className="h-4 w-4" />
              <AlertTitle>
                <Trans>Lines need internal part numbers</Trans>
              </AlertTitle>
              <AlertDescription>
                <Trans>
                  In order to convert this RFQ to a quote, all lines must have
                  an internal part number.
                </Trans>{" "}
                <br />
                <br />
                <Trans>
                  Upon clicking Convert, parts will be created with the
                  following internal part numbers:
                </Trans>
                <ul className="list-disc py-2 pl-4">
                  {linesWithoutItems.map((line) => (
                    <li key={line.id}>
                      {line.customerPartId}
                      {line.customerPartRevision &&
                        `.${line.customerPartRevision}`}
                    </li>
                  ))}
                </ul>
                <br />
                <Trans>
                  If you wish to change the part numbers, please click Cancel
                  and manually assign the parts for each line item before
                  converting.
                </Trans>
              </AlertDescription>
            </Alert>
          )}
        </ModalBody>

        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <fetcher.Form method="post" action={path.to.salesRfqConvert(rfqId)}>
            <Button isDisabled={isLoading} type="submit" isLoading={isLoading}>
              <Trans>Convert</Trans>
            </Button>
          </fetcher.Form>
        </ModalFooter>
      </ModalContent>
      {ruleViolations.violationModal}
    </Modal>
  );
}
