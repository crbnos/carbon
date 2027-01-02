// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  VStack
} from "@carbon/react";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { parseDate } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { Combobox, DatePicker, Number, Submit } from "~/components/Form";
import {
  useBaseCurrency,
  useCompanyToday,
  useCurrencyDecimals,
  usePermissions,
  useUrlParams
} from "~/hooks";
import { bankReconciliationFormValidator } from "~/modules/accounting/accounting.models";
import { path } from "~/utils/path";

const FORM_ID = "bank-reconciliation-form";

type BankReconciliationFormProps = {
  accounts: { value: string; label: string }[];
  open: boolean;
  onClose: () => void;
};

export default function BankReconciliationForm({
  accounts,
  open,
  onClose
}: BankReconciliationFormProps) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const [params] = useUrlParams();
  const currency = useBaseCurrency();
  const decimals = useCurrencyDecimals(currency);
  const today = useCompanyToday();
  const selected = accounts.find(
    (a) => a.value === params.get("bankAccountId")
  );
  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>
            <Trans>New Bank Reconciliation</Trans>
          </DrawerTitle>
        </DrawerHeader>
        <DrawerBody>
          <ValidatedForm
            id={FORM_ID}
            validator={bankReconciliationFormValidator}
            method="post"
            action={path.to.newBankReconciliation}
            defaultValues={{ bankAccountId: selected?.value ?? "" }}
            className="w-full"
          >
            <VStack spacing={4}>
              <Combobox
                name="bankAccountId"
                label={t`Bank Account`}
                options={accounts}
                autoSelectSingleOption
                helperText={
                  accounts.length
                    ? undefined
                    : t`Set an opening statement date on a bank account or finish the reconciliation in progress.`
                }
              />
              <DatePicker
                name="statementDate"
                label={t`Statement Date`}
                maxValue={parseDate(today)}
              />
              <Number
                name="endingStatementBalance"
                label={t`Ending Statement Balance`}
                formatOptions={INPUT_FORMAT.money(currency, decimals)}
              />
            </VStack>
          </ValidatedForm>
        </DrawerBody>
        <DrawerFooter>
          <Submit
            formId={FORM_ID}
            isDisabled={
              !accounts.length ||
              !permissions.has(Permissions.Accounting.BankReconciliation.Create)
            }
          >
            <Trans>Start Reconciliation</Trans>
          </Submit>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
