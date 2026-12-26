// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import type { ParsedBankStatement } from "@carbon/database/banking/parse-statement";
import { useControlField, ValidatedForm, validator } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Alert,
  AlertTitle,
  Button,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  File,
  toast,
  useRouteDialog,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuFileUp, LuTriangleAlert } from "react-icons/lu";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useSearchParams } from "react-router";
import { Combobox, Hidden, Input, Select, Submit } from "~/components/Form";
import { usePermissions, useRouteData } from "~/hooks";
import { bankStatementFormValidator } from "~/modules/accounting/accounting.models";
import { moduleMeta } from "~/utils/meta";
import { path } from "~/utils/path";
import type { loader as accountsLoader } from "./bank-accounts";

export const meta = moduleMeta("Import Bank Statement");

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(
    request,
    Permissions.all(
      Permissions.Accounting.CompanyBankAccounts.View,
      Permissions.Accounting.BankReconciliation.Create
    )
  );
  return null;
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(bankStatementFormValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const { intent, ...statement } = input.data;
  const result = await api.accounting.importBankStatementFile({
    ...statement,
    dryRun: intent === "preview"
  });
  if (result.error)
    return respond(args.request, result).redirect(path.to.companyBankAccounts);
  const { imported, skipped } = result.data;
  if (intent === "preview") {
    return {
      imported,
      skipped,
      accountVerification: result.data.accountVerification,
      bankAccountId: statement.bankAccountId,
      format: statement.format
    };
  }
  return respond(args.request, result).redirect(path.to.companyBankAccounts, {
    message: `Bank statement imported. New transactions: ${imported}. Skipped: ${skipped}.`
  });
}

const formats = bankStatementFormValidator.shape.format.options;
const formatNames = {
  CSV: "CSV",
  OFX: "OFX / QFX / QBO",
  CAMT053: "ISO 20022 camt.053",
  BAI2: "BAI2",
  MT940: "MT940"
};

export default function ImportBankStatementRoute() {
  const { t } = useLingui();
  const [params] = useSearchParams();
  const dialog = useRouteDialog(path.to.companyBankAccounts);
  const permissions = usePermissions();
  const data = useRouteData<Awaited<ReturnType<typeof accountsLoader>>>(
    path.to.companyBankAccounts
  );
  const banks = (data?.accounts ?? []).filter((bank) => bank.active);
  const selected = banks.find(
    (bank) => bank.id === params.get("bankAccountId")
  );
  const [file, setFile] = useState<{ name: string; content: string } | null>(
    null
  );
  const [reading, setReading] = useState(false);
  const [review, setReview] = useState<{
    bankAccountId: string;
    accountVerification?: ParsedBankStatement["accountVerification"];
    format: (typeof formats)[number];
    imported: number;
    skipped: number;
  } | null>(null);
  const fetcher = useAction<typeof action>({ onSuccess: setReview });

  return (
    <Drawer
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) dialog.close();
      }}
    >
      <DrawerContent>
        <ValidatedForm
          validator={bankStatementFormValidator}
          method="post"
          action={path.to.importBankStatement}
          fetcher={fetcher}
          defaultValues={{
            bankAccountId:
              selected?.id ?? (banks.length === 1 ? banks[0]?.id : ""),
            format: "CSV",
            csvMapping: {
              dateColumn: "Date",
              amountColumn: "Amount",
              dateFormat: "MDY"
            }
          }}
          className="flex flex-col h-full"
        >
          <DrawerHeader>
            <DrawerTitle>
              <Trans>Import Bank Statement</Trans>
            </DrawerTitle>
          </DrawerHeader>
          <DrawerBody>
            <Hidden name="intent" value={review ? "import" : "preview"} />
            <Hidden name="content" value={file?.content ?? ""} />
            <fieldset hidden={!!review} disabled={fetcher.isPending}>
              <VStack spacing={4}>
                <Combobox
                  name="bankAccountId"
                  label={t`Bank Account`}
                  options={banks.map(({ id, name, currencyCode }) => ({
                    value: id,
                    label: `${name} (${currencyCode})`
                  }))}
                  emptyMessage={t`No active bank accounts`}
                />
                <Select
                  name="format"
                  label={t`File Format`}
                  options={formats.map((value) => ({
                    value,
                    label: formatNames[value]
                  }))}
                />
                <File
                  type="button"
                  accept=".csv,.qbo,.qfx,.ofx,.xml,.camt053,.bai,.bai2,.mt940,.sta,.txt"
                  leftIcon={<LuFileUp />}
                  isLoading={reading}
                  onChange={async (event) => {
                    const picked = event.target.files?.[0];
                    event.target.value = "";
                    if (!picked) return;
                    setFile(null);
                    if (!picked.size || picked.size > 2 * 1024 * 1024) {
                      toast.error(t`Choose a nonempty statement up to 2 MB.`);
                      return;
                    }
                    setReading(true);
                    try {
                      setFile({
                        name: picked.name,
                        content: await picked.text()
                      });
                    } catch {
                      toast.error(t`Could not read the statement file.`);
                    } finally {
                      setReading(false);
                    }
                  }}
                >
                  {file ? t`Replace statement` : t`Upload statement`}
                </File>
                <p className="text-sm text-muted-foreground break-all">
                  {file?.name ?? t`Up to 2 MB and 5,000 transactions.`}
                </p>
                <CsvColumns />
              </VStack>
            </fieldset>
            {review && (
              <VStack spacing={2}>
                <p className="font-medium">
                  {banks.find((bank) => bank.id === review.bankAccountId)?.name}
                </p>
                <p className="break-all">
                  {file?.name} · {formatNames[review.format]}
                </p>
                {review.accountVerification !== "full" && (
                  <Alert variant="warning">
                    <LuTriangleAlert />
                    <AlertTitle className="leading-5">
                      {review.accountVerification === "last4"
                        ? t`Only the last four digits matched. Check the selected account before importing.`
                        : t`Carbon could not verify the account number. Check the selected account before importing.`}
                    </AlertTitle>
                  </Alert>
                )}
                <p>
                  <Trans>New transactions</Trans> · {review.imported}
                </p>
                <p>
                  <Trans>Skipped transactions</Trans> · {review.skipped}
                </p>
              </VStack>
            )}
          </DrawerBody>
          <DrawerFooter>
            {review && (
              <Button
                type="button"
                variant="secondary"
                isDisabled={fetcher.isPending}
                onClick={() => setReview(null)}
              >
                <Trans>Back</Trans>
              </Button>
            )}
            <Submit
              isDisabled={
                !permissions.has(
                  Permissions.Accounting.BankReconciliation.Create
                ) ||
                !banks.length ||
                !file ||
                reading ||
                review?.imported === 0
              }
            >
              {review ? t`Import Statement` : t`Preview`}
            </Submit>
          </DrawerFooter>
        </ValidatedForm>
      </DrawerContent>
    </Drawer>
  );
}

function CsvColumns() {
  const { t } = useLingui();
  const [format] = useControlField<string>("format");
  if (format !== "CSV") return null;
  return (
    <>
      <p className="text-sm text-muted-foreground">
        <Trans>
          Enter the column names from the first row of the CSV. Include a
          transaction ID when available to identify repeat imports.
        </Trans>
      </p>
      <div className="grid w-full grid-cols-2 gap-4">
        <Input name="csvMapping.dateColumn" label={t`Date`} />
        <Input name="csvMapping.amountColumn" label={t`Signed Amount`} />
        <Input
          name="csvMapping.externalIdColumn"
          label={t`Transaction ID`}
          isOptional
        />
        <Input
          name="csvMapping.descriptionColumn"
          label={t`Description`}
          isOptional
        />
        <Input
          name="csvMapping.referenceColumn"
          label={t`Reference`}
          isOptional
        />
        <Input
          name="csvMapping.checkNumberColumn"
          label={t`Check Number`}
          isOptional
        />
        <Input
          name="csvMapping.currencyColumn"
          label={t`Currency`}
          isOptional
        />
        <Input
          name="csvMapping.accountNumberColumn"
          label={t`Account Number or IBAN`}
          isOptional
        />
        <Select
          name="csvMapping.dateFormat"
          label={t`Date Format`}
          isOptional={false}
          options={[
            { value: "MDY", label: "MM/DD/YYYY" },
            { value: "DMY", label: "DD/MM/YYYY" },
            { value: "ISO", label: "YYYY-MM-DD" }
          ]}
        />
      </div>
    </>
  );
}
