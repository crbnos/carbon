// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import { Alert, AlertTitle, Button, toast, VStack } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { DateTime } from "~/components";
import { DatePicker, Hidden, Select, Submit } from "~/components/Form";
import { useBaseCurrency } from "~/hooks";
import { bankFeedAction } from "~/modules/accounting/accounting.models";
import type { BankAccount } from "~/modules/accounting/types";
import type { action } from "~/routes/x+/accounting+/bank-accounts.feeds";
import { path } from "~/utils/path";

type Reply = Awaited<ReturnType<typeof action>>;
type BankAccounts = Extract<Reply, { intent: "accounts" }>;
type Preview = Extract<Reply, { intent: "preview" }>;

export default function BankFeedMapping({
  source,
  registers,
  onClose
}: {
  source: BankAccounts;
  registers: BankAccount[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const currency = useBaseCurrency();
  const accounts = source.accounts
    .filter((account) => account.currencyCode === currency)
    .map(({ accountRef, name, mask, type }) => ({
      value: accountRef,
      label: [name, type, mask && `•••• ${mask}`, currency]
        .filter(Boolean)
        .join(" · ")
    }));
  const targets = registers.map(({ id, name, accountNumberLast4 }) => ({
    value: id,
    label: accountNumberLast4 ? `${name} •••• ${accountNumberLast4}` : name
  }));
  const [review, setReview] = useState<Preview>();
  const fetcher = useAction<typeof action>({
    onSettled(result) {
      if (!result || !("intent" in result)) return;
      if (result.intent === "preview") setReview(result);
      if (result.intent === "error") setReview(undefined);
      if (result.intent === "sync" || result.intent === "error") {
        if (result.success) toast.success(result.message);
        else toast.error(result.message);
      }
      // A failed first job still leaves the register linked.
      if (result.intent === "sync" && result.connected) onClose();
    }
  });
  const preview = review?.preview;
  const account = accounts.find((a) => a.value === review?.mapping.accountRef);
  const target = targets.find((a) => a.value === review?.mapping.bankAccountId);

  if (!accounts.length || !targets.length) {
    return (
      <VStack spacing={4}>
        <Alert variant="info">
          <AlertTitle>
            {!accounts.length
              ? t`This login has no unlinked accounts in ${currency}.`
              : t`No active registers in ${currency} are available for a new feed.`}
          </AlertTitle>
        </Alert>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Back to feeds</Trans>
        </Button>
      </VStack>
    );
  }

  return (
    <ValidatedForm
      validator={bankFeedAction}
      method="post"
      action={path.to.bankFeeds}
      fetcher={fetcher}
      className="w-full"
    >
      <VStack spacing={4}>
        <Hidden name="connectionId" value={source.connectionId} />
        <Hidden name="intent" value={preview ? "connect" : "preview"} />
        <fieldset
          hidden={!!preview}
          disabled={fetcher.isPending}
          className="w-full"
        >
          <VStack spacing={4}>
            <Select
              name="accountRef"
              label={t`Account at the bank`}
              options={accounts}
              emptyMessage={t`No accounts in ${currency}`}
              autoSelectSingleOption
            />
            <Select
              name="bankAccountId"
              label={t`Carbon register`}
              options={targets}
              emptyMessage={t`No available registers in ${currency}`}
              autoSelectSingleOption
            />
            <DatePicker
              name="startDate"
              label={t`First day to import`}
              helperText={t`Choose the first day after your last statement or file import. Your bank may provide less than two years of history.`}
            />
          </VStack>
        </fieldset>
        {review && preview && (
          <>
            <Hidden name="previewKey" value={preview.previewKey} />
            <VStack spacing={1}>
              <span className="text-sm text-muted-foreground">
                {account?.label}
              </span>
              <strong>{target?.label}</strong>
              <p className="text-sm">
                <Trans>
                  Import from{" "}
                  <DateTime value={review.mapping.startDate} variant="date" />
                </Trans>
              </p>
            </VStack>
            <dl className="grid w-full grid-cols-3 gap-3 text-sm">
              {[
                [t`New`, preview.imported],
                [t`Skipped`, preview.skipped],
                [t`To review`, preview.review]
              ].map(([label, count]) => (
                <div key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="text-lg font-medium tabular-nums">{count}</dd>
                </div>
              ))}
            </dl>
            {preview.history !== "ready" && (
              <Alert variant="info">
                <AlertTitle>
                  <Trans>
                    The bank is preparing your history. These counts may change.
                  </Trans>
                </AlertTitle>
              </Alert>
            )}
            <p className="text-sm text-muted-foreground">
              <Trans>
                Confirm the accounts and start date. Carbon imports posted
                transactions for reconciliation. It creates no journal entries.
              </Trans>
            </p>
          </>
        )}
        <div className="flex w-full justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            isDisabled={fetcher.isPending}
            onClick={() => (preview ? setReview(undefined) : onClose())}
          >
            {preview ? t`Back` : t`Cancel`}
          </Button>
          <Submit
            isDisabled={
              fetcher.isPending || (!!preview && (!account || !target))
            }
          >
            {preview ? t`Confirm and sync` : t`Preview`}
          </Submit>
        </div>
      </VStack>
    </ValidatedForm>
  );
}
