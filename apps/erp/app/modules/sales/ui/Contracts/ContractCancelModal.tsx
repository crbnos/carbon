// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { currentPeriodEnd } from "@carbon/database/contract-schedule";
import { ValidatedForm } from "@carbon/form";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  cn,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  useDebounce,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { LuCircleAlert } from "react-icons/lu";
import { useFetcher } from "react-router";
import {
  Boolean,
  DatePicker,
  Hidden,
  Submit,
  TextArea
} from "~/components/Form";
import { useCompanyToday, useCurrencyFormatter, usePermissions } from "~/hooks";
import { customerContractCancelValidator } from "~/modules/sales/sales.models";
import type { ContractCancellationPreview } from "~/modules/sales/sales.service";
import { toContractTerms } from "./contractTerms";
import type { Contract } from "./types";

type PreviewResponse = {
  preview: ContractCancellationPreview | null;
  error: string | null;
};

type ContractCancelModalProps = {
  contract: Contract;
  action: string;
  open?: boolean;
  onClose: () => void;
};

/** Cancel an Active contract: it ends on the chosen date and does not renew.
 *  The end date is previewed — the cancellation runs and rolls back on the
 *  server — to learn whether any billed time after it can be credited. */
const ContractCancelModal = ({
  open = true,
  onClose,
  ...props
}: ContractCancelModalProps) => (
  <Modal
    open={open}
    onOpenChange={(open) => {
      if (!open) onClose();
    }}
  >
    <ModalContent size="medium">
      <ContractCancelBody onClose={onClose} {...props} />
    </ModalContent>
  </Modal>
);

const ContractCancelBody = ({
  contract,
  action,
  onClose
}: Omit<ContractCancelModalProps, "open">) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const today = useCompanyToday();
  const fetcher = useFetcher<{}>();
  const previewFetcher = useFetcher<PreviewResponse>();
  const currencyFormatter = useCurrencyFormatter({
    currency: contract.currencyCode
  });

  const id = contract.id!;
  // The end of the billing period running today: nothing billed is unused.
  const defaultEndDate = currentPeriodEnd(toContractTerms(contract), today);
  const [endDate, setEndDate] = useState(defaultEndDate);
  const [submittedDate, setSubmittedDate] = useState<string | null>(null);

  const submitPreview = useDebounce((date: string) => {
    const formData = new FormData();
    formData.set("intent", "preview");
    formData.set("customerContractId", id);
    formData.set("endDate", date);
    setSubmittedDate(date);
    previewFetcher.submit(formData, { method: "post", action });
  }, 300);
  useEffect(() => {
    if (endDate) submitPreview(endDate);
    // oxlint-disable-next-line react/exhaustive-deps -- the date is the only input; the debounced submitter is a new function each render
  }, [endDate]);

  const isPreviewing =
    previewFetcher.state !== "idle" || submittedDate !== endDate;
  const preview = endDate ? previewFetcher.data?.preview : null;
  const previewError = endDate ? previewFetcher.data?.error : null;
  const isRefused = !isPreviewing && !!previewError;
  const credit = preview ? currencyFormatter.format(preview.credit) : "";
  const removed = preview?.removedInvoices ?? 0;
  // The credit is a credit memo, which needs the invoicing permission.
  const canCredit = permissions.has(Permissions.Invoicing.CreditMemos.Create);

  return (
    <ValidatedForm
      data-testid={getTestId("form", "contract.cancel")}
      validator={customerContractCancelValidator}
      method="post"
      action={action}
      fetcher={fetcher}
      defaultValues={{
        customerContractId: id,
        endDate: defaultEndDate,
        creditUnusedTime: false
      }}
      onSubmit={onClose}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Cancel {contract.customerContractId}</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>
            The contract ends on the end date and does not renew. Planned
            invoices after it are removed.
          </Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <Hidden name="customerContractId" value={id} />
        <VStack spacing={4}>
          <DatePicker
            name="endDate"
            label={t`End Date`}
            onChange={(date) => setEndDate(date ?? "")}
          />
          {endDate && (
            <div className={cn("w-full", isPreviewing && "opacity-60")}>
              {isRefused ? (
                <Alert variant="destructive">
                  <LuCircleAlert className="h-4 w-4" />
                  <AlertTitle>
                    <Trans>The contract cannot be cancelled then</Trans>
                  </AlertTitle>
                  <AlertDescription>{previewError}</AlertDescription>
                </Alert>
              ) : preview ? (
                <VStack spacing={4}>
                  <p className="text-sm text-muted-foreground">
                    {removed === 0 ? (
                      <Trans>No planned invoices are removed.</Trans>
                    ) : removed === 1 ? (
                      <Trans>1 planned invoice is removed.</Trans>
                    ) : (
                      <Trans>{removed} planned invoices are removed.</Trans>
                    )}
                  </p>
                  {preview.creditAvailable && (
                    <Boolean
                      name="creditUnusedTime"
                      label={t`Credit unused time (${credit})`}
                      description={
                        canCredit
                          ? t`Drafts a credit memo for the time already invoiced after the end date.`
                          : t`Crediting needs permission to create invoices.`
                      }
                      isDisabled={!canCredit}
                      bordered
                    />
                  )}
                </VStack>
              ) : (
                <p className="text-sm text-muted-foreground">
                  <Trans>Previewing the cancellation…</Trans>
                </p>
              )}
            </div>
          )}
          <TextArea name="reason" label={t`Reason`} />
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Close</Trans>
        </Button>
        <Submit
          variant="destructive"
          isDisabled={
            !endDate ||
            isRefused ||
            !permissions.has(Permissions.Sales.ServiceContracts.Edit)
          }
        >
          <Trans>Cancel Contract</Trans>
        </Submit>
      </ModalFooter>
    </ValidatedForm>
  );
};

export default ContractCancelModal;
