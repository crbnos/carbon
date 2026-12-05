// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { useAction, useLoaderQuery } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  Button,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  Table,
  Tbody,
  Td,
  Tfoot,
  Th,
  Thead,
  Tr,
  toast
} from "@carbon/react";
import { parseDate } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { Account, DatePicker, Submit } from "~/components/Form";
import Money from "~/components/Money";
import { useBaseCurrency } from "~/hooks/useCurrencyFormatter";
import { purchaseInvoicePostToLedgerValidator } from "~/modules/invoicing/invoicing.models";
import type { PurchaseInvoiceLedgerPreview } from "~/modules/invoicing/invoicing.service";
import type { action as postToLedgerAction } from "~/routes/x+/purchase-invoice+/$invoiceId.post-to-ledger";
import { path } from "~/utils/path";

type PostToLedgerProps = {
  invoiceId: string;
  /** The earliest date the journal can take. */
  cutoverDate: string;
  /** The first date on or after the cutover in an Open period. */
  defaultPostingDate: string;
  /** The company's Migration Clearing account, the offset unless another
   *  is chosen. */
  defaultOffsetAccountId: string | null;
  onClose: () => void;
};

/** Posts a purchase invoice from before the accounting cutover, whose amount
 *  never reached the GL, as the invoice posting would post it today. Shows
 *  the journal first; the server builds both from the same plan. */
export default function PurchaseInvoicePostToLedgerModal({
  open,
  ...props
}: PostToLedgerProps & { open: boolean }) {
  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) props.onClose();
      }}
    >
      <ModalContent size="large">
        <PostToLedgerBody {...props} />
      </ModalContent>
    </Modal>
  );
}

/** The dialog's content: Radix unmounts it on close, so the date, the offset
 *  and the preview start again from the defaults on each open. */
function PostToLedgerBody({
  invoiceId,
  cutoverDate,
  defaultPostingDate,
  defaultOffsetAccountId,
  onClose
}: PostToLedgerProps) {
  const { t } = useLingui();
  const baseCurrency = useBaseCurrency();
  const [postingDate, setPostingDate] = useState(defaultPostingDate);
  const [offsetAccountId, setOffsetAccountId] = useState<string | undefined>(
    defaultOffsetAccountId ?? undefined
  );

  // Read for each date and offset, and on each open; the last answer stays
  // on screen while the next loads. Not invalidated by saves: the post itself
  // is one, and a re-read after it is refused (the payable is in the GL)
  // while the dialog closes.
  const search = new URLSearchParams({ postingDate });
  if (offsetAccountId) search.set("openingOffsetAccountId", offsetAccountId);
  const preview = useLoaderQuery<{
    data: PurchaseInvoiceLedgerPreview | null;
    error: { message: string } | null;
  }>(
    postingDate
      ? `${path.to.api.purchaseInvoiceLedgerPreview(invoiceId)}?${search}`
      : null,
    { keepPreviousData: true, refetchOnMount: "always", invalidate: false }
  );

  const fetcher = useAction<typeof postToLedgerAction>({
    onSuccess: () => {
      toast.success(t`Invoice posted to the GL`);
      onClose();
    }
  });

  const result = preview.data;
  const lines = result?.data?.lines ?? [];
  const refusal =
    result?.error?.message ??
    (preview.isError ? t`The preview could not be loaded.` : null);
  const choosesOffset = !!result?.data?.hasOpeningValue;
  const offsetAccountRequired = !!result?.data?.offsetAccountRequired;
  const loading = preview.isFetching;
  const totalDebit = lines.reduce((sum, line) => sum + line.debit, 0);
  const totalCredit = lines.reduce((sum, line) => sum + line.credit, 0);

  return (
    <ValidatedForm
      method="post"
      action={path.to.purchaseInvoicePostToLedger(invoiceId)}
      validator={purchaseInvoicePostToLedgerValidator}
      defaultValues={{
        postingDate: defaultPostingDate,
        openingOffsetAccountId: defaultOffsetAccountId ?? undefined
      }}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Post to GL</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>
            This invoice was posted before the accounting cutover, and its
            amount never reached the GL, so payments cannot be applied to it.
            Posting books what each line would book today: received goods clear
            GR/IR, goods still in stock add to their inventory cost, used goods
            go to purchase price variance, and Accounts Payable is credited for
            the invoice. The invoice itself does not change.
          </Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody className="flex flex-col gap-4">
        <DatePicker
          name="postingDate"
          label={t`Posting Date`}
          minValue={parseDate(cutoverDate)}
          onChange={(date) => setPostingDate(date ?? "")}
        />
        {choosesOffset && (
          <Account
            name="openingOffsetAccountId"
            label={t`Offset for value in the opening balance`}
            helperText={t`Part of this invoice is already in the opening inventory. That part is posted to this account instead of inventory.`}
            onChange={(account) => setOffsetAccountId(account?.value)}
          />
        )}
        {refusal ? (
          <Alert variant="destructive">
            <AlertDescription>{refusal}</AlertDescription>
          </Alert>
        ) : offsetAccountRequired ? (
          <Alert>
            <AlertDescription>
              <Trans>
                Choose the account to offset the opening balance against to see
                the journal.
              </Trans>
            </AlertDescription>
          </Alert>
        ) : loading && lines.length === 0 ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : (
          <Table>
            <Thead>
              <Tr>
                <Th>
                  <Trans>Account</Trans>
                </Th>
                <Th className="text-right">
                  <Trans>Debit</Trans>
                </Th>
                <Th className="text-right">
                  <Trans>Credit</Trans>
                </Th>
              </Tr>
            </Thead>
            <Tbody>
              {lines.map((line) => (
                <Tr key={`${line.accountId}-${line.description}`}>
                  <Td>
                    <div>
                      {line.accountNumber
                        ? `${line.accountNumber} ${line.accountName}`
                        : line.accountName}
                    </div>
                    {line.description !== line.accountName && (
                      <div className="text-xs text-muted-foreground">
                        {line.description}
                      </div>
                    )}
                  </Td>
                  <Td className="text-right">
                    {line.debit ? (
                      <Money value={line.debit} currency={baseCurrency} />
                    ) : null}
                  </Td>
                  <Td className="text-right">
                    {line.credit ? (
                      <Money value={line.credit} currency={baseCurrency} />
                    ) : null}
                  </Td>
                </Tr>
              ))}
            </Tbody>
            <Tfoot>
              <Tr>
                <Td className="font-medium">
                  <Trans>Total</Trans>
                </Td>
                <Td className="text-right font-medium">
                  <Money value={totalDebit} currency={baseCurrency} />
                </Td>
                <Td className="text-right font-medium">
                  <Money value={totalCredit} currency={baseCurrency} />
                </Td>
              </Tr>
            </Tfoot>
          </Table>
        )}
      </ModalBody>
      <ModalFooter>
        <HStack>
          <Button type="button" variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Submit
            withBlocker={false}
            isDisabled={!!refusal || loading || lines.length === 0}
          >
            <Trans>Post</Trans>
          </Submit>
        </HStack>
      </ModalFooter>
    </ValidatedForm>
  );
}
