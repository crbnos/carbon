// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Button,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  toast
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { Hidden, Select, Submit } from "~/components/Form";
import { useCurrencyFormatter } from "~/hooks";
import { paymentRequestPaidValidator } from "~/modules/invoicing/invoicing.models";
import type {
  PaymentRequestPaymentOption,
  PaymentRequestRow
} from "~/modules/invoicing/types";
import type { action as paymentRequestAction } from "~/routes/x+/payment-request";
import { path } from "~/utils/path";

/**
 * Marks a request Paid by a payment the person posted by hand, for a supplier
 * paid outside Ramp. The operation checks the supplier and the order.
 */
export default function PaymentRequestPaidForm({
  request,
  paymentOptions,
  currencyCode,
  onClose
}: {
  request: PaymentRequestRow;
  paymentOptions: PaymentRequestPaymentOption[];
  currencyCode: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const formatter = useCurrencyFormatter({ currency: currencyCode });
  const fetcher = useAction<typeof paymentRequestAction>({
    onSuccess: () => {
      toast.success(t`Request marked paid`);
      onClose();
    }
  });

  const options = paymentOptions.map((p) => ({
    value: p.id,
    label: [
      p.paymentId,
      formatDate(p.paymentDate, undefined, locale),
      p.currencyCode === currencyCode
        ? formatter.format(p.totalAmount)
        : `${p.totalAmount} ${p.currencyCode}`
    ].join(" · ")
  }));

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent>
        <ValidatedForm
          method="post"
          action={path.to.paymentRequestAction}
          validator={paymentRequestPaidValidator}
          fetcher={fetcher}
          defaultValues={{
            id: request.id,
            paymentId: options.length === 1 ? options[0]!.value : undefined
          }}
        >
          <ModalHeader>
            <ModalTitle>
              <Trans>Mark request {request.requestNumber} paid</Trans>
            </ModalTitle>
            <ModalDescription>
              {options.length > 0 ? (
                <Trans>Choose the posted payment that paid this request.</Trans>
              ) : (
                <Trans>
                  No posted payment to link yet. Post the payment to the
                  supplier on this document first.
                </Trans>
              )}
            </ModalDescription>
          </ModalHeader>
          {options.length > 0 && (
            <ModalBody className="flex flex-col gap-4">
              <Hidden name="intent" value="paid" />
              <Hidden name="id" />
              <Select name="paymentId" label={t`Payment`} options={options} />
            </ModalBody>
          )}
          <ModalFooter>
            <HStack>
              <Button type="button" variant="secondary" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              {options.length > 0 && (
                <Submit>
                  <Trans>Mark paid</Trans>
                </Submit>
              )}
            </HStack>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}
