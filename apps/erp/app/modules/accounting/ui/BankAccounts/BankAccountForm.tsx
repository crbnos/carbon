// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { isBankRegisterAccount } from "@carbon/database/account-import";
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
import { Trans, useLingui } from "@lingui/react/macro";
import {
  Boolean,
  Combobox,
  DatePicker,
  Input,
  Number,
  Submit
} from "~/components/Form";
import {
  useBaseCurrency,
  useCurrencyDecimals,
  usePermissions,
  useRouteData
} from "~/hooks";
import { bankAccountFormValidator } from "~/modules/accounting/accounting.models";
import type { BankAccount } from "~/modules/accounting/types";
import { useAccountsById } from "~/modules/accounting/ui/Activation/ActivationSteps";
import { path } from "~/utils/path";

const FORM_ID = "bank-account-form";

type BankAccountFormProps = {
  account?: BankAccount;
  open: boolean;
  onClose: () => void;
};

export default function BankAccountForm({
  account,
  open,
  onClose
}: BankAccountFormProps) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const currency = useBaseCurrency();
  const currencyCode = account?.currencyCode ?? currency;
  const decimals = useCurrencyDecimals(currencyCode);
  const accounts = useAccountsById();
  const register = useRouteData<{ accounts: BankAccount[] }>(
    path.to.companyBankAccounts
  );
  const linked = new Set(
    register?.accounts
      .filter((bank) => bank.id !== account?.id)
      .map((bank) => bank.glAccountId)
  );
  const options = Array.from(accounts.values())
    .filter((row) => !linked.has(row.id) && isBankRegisterAccount(row))
    .map(({ id, number, name }) => ({ value: id, label: `${number} ${name}` }));
  const canSave =
    permissions.has(
      account
        ? Permissions.Accounting.CompanyBankAccounts.Edit
        : Permissions.Accounting.CompanyBankAccounts.Create
    ) && account?.active !== false;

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
            {account ? (
              <Trans>Edit Bank Account</Trans>
            ) : (
              <Trans>New Bank Account</Trans>
            )}
          </DrawerTitle>
        </DrawerHeader>
        <DrawerBody>
          <ValidatedForm
            id={FORM_ID}
            validator={bankAccountFormValidator}
            method="post"
            action={
              account
                ? path.to.companyBankAccount(account.id)
                : path.to.newCompanyBankAccount
            }
            defaultValues={{
              name: account?.name ?? "",
              glAccountId: account?.glAccountId ?? "",
              currencyCode,
              institutionName: account?.institutionName ?? "",
              accountNumberLast4: account?.accountNumberLast4 ?? "",
              openingStatementDate: account?.openingStatementDate ?? "",
              openingStatementBalance: account?.openingStatementBalance ?? 0,
              reconciliationRequired: account?.reconciliationRequired ?? true
            }}
            className="w-full"
          >
            <VStack spacing={4}>
              <Input name="name" label={t`Name`} />
              <Combobox
                name="glAccountId"
                label={t`GL Account`}
                options={options}
                emptyMessage={t`No available bank, cash or credit card accounts`}
              />
              <Input name="currencyCode" label={t`Currency`} isReadOnly />
              <Input name="institutionName" label={t`Institution`} isOptional />
              <Input
                name="accountNumberLast4"
                label={t`Last 4 Digits`}
                inputMode="numeric"
                maxLength={4}
                isOptional
              />
              <DatePicker
                name="openingStatementDate"
                label={t`Opening Statement Date`}
                helperText={
                  account
                    ? t`Enter the last day on your statement. If the opening expired before activation, saving a later date can include feed transactions in the new balance.`
                    : t`The last day covered by the opening balance.`
                }
              />
              <Number
                name="openingStatementBalance"
                label={t`Opening Statement Balance`}
                formatOptions={INPUT_FORMAT.money(currencyCode, decimals)}
              />
              <Boolean
                name="reconciliationRequired"
                label={t`Require Reconciliation`}
                description={t`Reconcile this account before closing each accounting period.`}
                isDisabled={
                  !permissions.has(
                    Permissions.Accounting.CompanyBankAccounts.Full
                  )
                }
                bordered
              />
            </VStack>
          </ValidatedForm>
        </DrawerBody>
        <DrawerFooter>
          <Submit formId={FORM_ID} isDisabled={!canSave || !options.length}>
            <Trans>Save</Trans>
          </Submit>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
