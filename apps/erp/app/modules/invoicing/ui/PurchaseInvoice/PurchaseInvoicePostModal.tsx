// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { useAction, useLoaderQuery } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  VStack
} from "@carbon/react";

import { getTestId } from "@carbon/testing";
import { distinctItemText, getItemReadableId } from "@carbon/utils/items";
import { parseDate } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { LuTriangleAlert } from "react-icons/lu";
import { useNavigate } from "react-router";
import { DatePicker, Hidden } from "~/components/Form";
import { useCompanyToday, useRouteData } from "~/hooks";
import { purchaseInvoicePostValidator } from "~/modules/invoicing/invoicing.models";
import type { PaymentRequestsData } from "~/modules/invoicing/ui/PaymentRequest";
import type { loader as checkPostingDate } from "~/routes/api+/purchase-invoice.$invoiceId.posting-date";
import type { action as postAction } from "~/routes/x+/purchase-invoice+/$invoiceId.post";
import { useItems } from "~/stores";
import { path } from "~/utils/path";

type PurchaseInvoicePostModalProps = {
  isOpen: boolean;
  onClose: () => void;
  invoiceId: string;
  /** The supplier's invoice date: the day the post offers first. */
  dateIssued: string | null;
  linesToReceive: {
    itemId: string | null;
    description: string | null;
    quantity: number;
  }[];
};

const PurchaseInvoicePostModal = ({
  isOpen,
  ...props
}: PurchaseInvoicePostModalProps) => (
  <Modal
    open={isOpen}
    onOpenChange={(open) => {
      if (!open) props.onClose();
    }}
  >
    <ModalContent data-testid={getTestId("dialog", "purchaseInvoice.post")}>
      <PurchaseInvoicePostBody {...props} />
    </ModalContent>
  </Modal>
);

/** The dialog's content: Radix unmounts it on close, so the date and its
 *  check start again from the invoice date on each open. */
const PurchaseInvoicePostBody = ({
  onClose,
  invoiceId,
  dateIssued,
  linesToReceive
}: Omit<PurchaseInvoicePostModalProps, "isOpen">) => {
  const { t } = useLingui();
  const [items] = useItems();
  const navigate = useNavigate();
  const hasLinesToReceive = linesToReceive.length > 0;
  // The details tab already loaded the requests: no second read.
  const requestCount =
    useRouteData<{ paymentRequests: PaymentRequestsData | null }>(
      path.to.purchaseInvoiceDetails(invoiceId)
    )?.paymentRequests?.requests.filter((r) => r.status !== "Cancelled")
      .length ?? 0;

  const hasTrackedItems = useMemo(() => {
    return linesToReceive.some((line) => {
      const item = items.find((i) => i.id === line.itemId);
      return (
        item?.itemTrackingType === "Serial" ||
        item?.itemTrackingType === "Batch"
      );
    });
  }, [linesToReceive, items]);

  // The invoice date is offered first. When the server refuses it (stock,
  // an asset, a locked period), the post takes today and says why; a date
  // the user picked is theirs to change.
  const today = useCompanyToday();
  const invoiceDate = dateIssued && dateIssued <= today ? dateIssued : today;
  const [picked, setPicked] = useState<string | null>(null);
  const candidate = picked ?? invoiceDate;
  const dateCheck = useLoaderQuery<typeof checkPostingDate>(
    path.to.api.purchaseInvoicePostingDate(invoiceId, candidate),
    { refetchOnMount: "always" }
  );
  const dateError =
    dateCheck.data?.error?.message ??
    (dateCheck.isError ? t`The preview could not be loaded.` : null);
  const postsToday = picked === null && !!dateError && invoiceDate !== today;
  const postingDate = postsToday ? today : candidate;
  const dateBlocked = dateCheck.isFetching || (!!dateError && !postsToday);

  // A failed post is toasted by useAction.
  const fetcher = useAction<typeof postAction>({
    onSuccess: ({ data }) => {
      // A tracked item's receipt is created unposted: open it.
      if (data?.receiptId) navigate(path.to.receipt(data.receiptId));
      onClose();
    }
  });

  return (
    <ValidatedForm
      method="post"
      action={path.to.purchaseInvoicePost(invoiceId)}
      validator={purchaseInvoicePostValidator}
      defaultValues={{ postingDate }}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Post Invoice</Trans>
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        {requestCount > 0 && (
          <p className="text-sm text-muted-foreground mb-4">
            <Trans>
              No automatic request: this invoice already has {requestCount}{" "}
              payment requests.
            </Trans>
          </p>
        )}
        {hasLinesToReceive ? (
          <div className="gap-4 w-full flex flex-col">
            {hasTrackedItems ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Are you sure you want to post this invoice? A receipt will be
                  created for:
                </p>
                <Alert variant="destructive">
                  <LuTriangleAlert className="h-4 w-4" />
                  <AlertTitle>
                    <Trans>Serial or Batch Tracking Required</Trans>
                  </AlertTitle>
                  <AlertDescription>
                    Some items require serial or batch tracking. The receipt
                    will be created but not posted. You will be redirected to
                    the receipt to enter tracking information.
                  </AlertDescription>
                </Alert>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Are you sure you want to post this invoice? A receipt will be
                automatically created and posted for:
              </p>
            )}
            <Table>
              <Thead>
                <Tr>
                  <Th>
                    <Trans>Item</Trans>
                  </Th>
                  <Th className="text-right">Quantity</Th>
                </Tr>
              </Thead>
              <Tbody>
                {linesToReceive.map((line) => (
                  <Tr key={line.itemId} className="text-sm">
                    <Td>
                      <VStack spacing={0}>
                        <span>
                          {getItemReadableId(items, line.itemId) ?? ""}
                        </span>
                        {distinctItemText(
                          getItemReadableId(items, line.itemId) ?? "",
                          line.description
                        ) && (
                          <span className="text-xs text-muted-foreground">
                            {line.description}
                          </span>
                        )}
                      </VStack>
                    </Td>
                    <Td className="text-right">{line.quantity}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Are you sure you want to post this invoice?
          </p>
        )}
        <div className="mt-4 flex w-full flex-col gap-4">
          <DatePicker
            name="postingDate"
            label={t`Posting Date`}
            value={postingDate}
            maxValue={parseDate(today)}
            isRequired
            onChange={setPicked}
          />
          {postsToday && (
            <p role="status" className="text-sm text-muted-foreground">
              <Trans>This invoice posts today, not on its invoice date:</Trans>{" "}
              {dateError}
            </p>
          )}
          {dateError && !postsToday && (
            <Alert variant="destructive" className="w-full">
              <LuTriangleAlert className="h-4 w-4" />
              <AlertTitle>
                <Trans>Can't post on this date</Trans>
              </AlertTitle>
              <AlertDescription>{dateError}</AlertDescription>
            </Alert>
          )}
        </div>
      </ModalBody>
      <ModalFooter>
        <HStack>
          <Button variant="solid" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          {hasTrackedItems && <Hidden name="skipReceiptPost" value="true" />}
          <Button
            isDisabled={fetcher.state !== "idle" || dateBlocked}
            isLoading={fetcher.state !== "idle"}
            data-testid={getTestId("action", "submit")}
            type="submit"
          >
            {hasLinesToReceive
              ? hasTrackedItems
                ? "Post and Create Receipt"
                : "Post and Receive Invoice"
              : "Post Invoice"}
          </Button>
        </HStack>
      </ModalFooter>
    </ValidatedForm>
  );
};

export default PurchaseInvoicePostModal;
