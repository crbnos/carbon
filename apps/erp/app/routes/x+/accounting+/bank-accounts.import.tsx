// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow, respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { holdsGate, Permissions } from "@carbon/database/access";
import type { ParsedBankStatement } from "@carbon/database/banking/parse-statement";
import { useControlField, ValidatedForm, validator } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Alert,
  AlertTitle,
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  File,
  useRouteDialog,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuChevronRight, LuFileUp, LuTriangleAlert } from "react-icons/lu";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useOutletContext, useSearchParams } from "react-router";
import { DateTime } from "~/components";
import { Combobox, Hidden, Input, Select, Submit } from "~/components/Form";
import { Confirm } from "~/components/Modals";
import Money from "~/components/Money";
import { useDrawerItem, usePermissions, useRouteData } from "~/hooks";
import {
  bankStatementFormValidator,
  undoBankStatementGate
} from "~/modules/accounting/accounting.models";
import { moduleMeta } from "~/utils/meta";
import { path } from "~/utils/path";
import type {
  loader as accountsLoader,
  StatementDraftContext
} from "./bank-accounts";

export { RouteErrorBoundary as ErrorBoundary } from "@carbon/react/ErrorBoundary";

export const meta = moduleMeta("Import Bank Statement");

export async function loader({ request }: LoaderFunctionArgs) {
  const { api, permissions, companyId } = await authorize(
    request,
    Permissions.all(
      Permissions.Accounting.CompanyBankAccounts.View,
      Permissions.Accounting.BankReconciliation.Create
    )
  );
  return holdsGate(permissions, undoBankStatementGate, companyId)
    ? dataOrThrow(await api.accounting.getRemovableBankStatementImports({}))
    : [];
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(bankStatementFormValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const { intent, reviewed: _reviewed, ...statement } = input.data;
  const result = await api.accounting.importBankStatementFile({
    ...statement,
    dryRun: intent === "preview"
  });
  // Show the refusal in the drawer. A persistent toast covers its submit button.
  if (result.error) return { formError: result.error };
  const { imported, skipped } = result.data;
  if (intent === "preview") {
    return {
      imported,
      skipped,
      preview: result.data.preview ?? [],
      accountVerification: result.data.accountVerification,
      bankAccountId: statement.bankAccountId,
      format: statement.format
    };
  }
  return respond(args.request, result).redirect(path.to.companyBankAccounts, {
    message: `Bank statement imported. New transactions: ${imported}. Skipped: ${skipped}.`
  });
}

type RemovableImport = Awaited<ReturnType<typeof loader>>[number];

const formats = bankStatementFormValidator.shape.format.options;
const formatNames = {
  CSV: "CSV",
  OFX: "OFX / QFX / QBO",
  CAMT053: "ISO 20022 camt.053",
  BAI2: "BAI2",
  MT940: "MT940"
};

type StatementFile = { name: string; content: string };
type StatementReview = {
  reviewed?: boolean;
  bankAccountId: string;
  accountVerification?: ParsedBankStatement["accountVerification"];
  format: (typeof formats)[number];
  imported: number;
  skipped: number;
  preview: { transactionDate: string; amount: number }[];
};

function StatementFilePicker({
  fileName,
  reading,
  onStart,
  onRead
}: {
  fileName?: string;
  reading: boolean;
  onStart: () => void;
  onRead: (file: StatementFile | null) => void;
}) {
  const { t } = useLingui();
  const [fileError, setFileError] = useState<string>();
  return (
    <>
      <File
        type="button"
        accept=".csv,.qbo,.qfx,.ofx,.xml,.camt053,.bai,.bai2,.mt940,.sta,.txt"
        leftIcon={<LuFileUp />}
        isLoading={reading}
        onChange={async (event) => {
          const picked = event.target.files?.[0];
          event.target.value = "";
          if (!picked) return;
          onStart();
          setFileError(undefined);
          if (!picked.size || picked.size > 2 * 1024 * 1024) {
            onRead(null);
            setFileError(t`Choose a nonempty statement up to 2 MB.`);
            return;
          }
          try {
            onRead({
              name: picked.name,
              content: await picked.text()
            });
          } catch {
            onRead(null);
            setFileError(t`Could not read the statement file.`);
          }
        }}
      >
        {fileName ? t`Replace statement` : t`Upload statement`}
      </File>
      {fileError && (
        <Alert variant="destructive">
          <AlertTitle>{fileError}</AlertTitle>
        </Alert>
      )}
      <p className="text-sm text-muted-foreground break-all">
        {fileName ?? t`Up to 2 MB and 5,000 transactions.`}
      </p>
    </>
  );
}

// The preview carries no bank identifiers. Equal fees can recur on one date.
function previewRows(preview: StatementReview["preview"]) {
  const occurrences = new Map<string, number>();
  return preview.map((row) => {
    const signature = `${row.transactionDate}:${row.amount}`;
    const count = (occurrences.get(signature) ?? 0) + 1;
    occurrences.set(signature, count);
    return { ...row, key: `${signature}:${count}` };
  });
}

function StatementPreview({
  review,
  reviewBank,
  fileName,
  pending,
  onReviewed
}: {
  review: StatementReview;
  reviewBank?: { name: string; currencyCode: string };
  fileName?: string;
  pending: boolean;
  onReviewed: (reviewed: boolean) => void;
}) {
  const { t } = useLingui();
  return (
    <VStack spacing={2}>
      <p className="font-medium">{reviewBank?.name}</p>
      <p className="break-all">
        {fileName} · {formatNames[review.format]}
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
      {reviewBank && review.preview.length > 0 && (
        <VStack spacing={1} className="pt-2">
          <p className="font-medium">
            <Trans>First new transactions</Trans>
          </p>
          {previewRows(review.preview).map(
            ({ transactionDate, amount, key }) => (
              <div key={key} className="flex w-full justify-between text-sm">
                <DateTime value={transactionDate} variant="date" />
                <Money value={amount} currency={reviewBank.currencyCode} />
              </div>
            )
          )}
        </VStack>
      )}
      {review.imported > 0 && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            name="reviewed"
            disabled={pending}
            isChecked={!!review.reviewed}
            onCheckedChange={(checked) => onReviewed(checked === true)}
          />
          <Trans>I reviewed the account and transactions</Trans>
        </label>
      )}
    </VStack>
  );
}

function useStatementAccounts() {
  const [params] = useSearchParams();
  const data = useRouteData<Awaited<ReturnType<typeof accountsLoader>>>(
    path.to.companyBankAccounts
  );
  const banks = (data?.accounts ?? []).filter((bank) => bank.active);
  const selected = banks.find(
    (bank) => bank.id === params.get("bankAccountId")
  );
  return {
    banks,
    defaultBankId: selected?.id ?? (banks.length === 1 ? banks[0]?.id : "")
  };
}

export default function ImportBankStatementRoute() {
  const { t } = useLingui();
  const undo = useDrawerItem<RemovableImport>();
  const dialog = useRouteDialog(path.to.companyBankAccounts);
  const permissions = usePermissions();
  const { banks, defaultBankId } = useStatementAccounts();
  const [draft, setDraft] = useOutletContext<StatementDraftContext>();
  const [file, setFile] = useState<StatementFile | null>(
    draft ? { name: draft.name, content: draft.input.content } : null
  );
  const fileName = file?.name;
  const [reading, setReading] = useState(false);
  const [review, setReview] = useState<StatementReview | null>(null);
  const fetcher = useAction<typeof action>({ onSuccess: setReview });
  const reviewBank = banks.find((bank) => bank.id === review?.bankAccountId);

  return (
    <Drawer
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) dialog.close();
      }}
    >
      <DrawerContent>
        {/* Form errors render first. Keep them below the drawer's close button. */}
        <DrawerHeader>
          <DrawerTitle>
            <Trans>Import Bank Statement</Trans>
          </DrawerTitle>
        </DrawerHeader>
        <ValidatedForm
          validator={bankStatementFormValidator}
          method="post"
          action={path.to.importBankStatement}
          fetcher={fetcher}
          onSubmit={({ bankAccountId, format, csvMapping, content }) => {
            if (file)
              setDraft({
                name: file.name,
                input: { bankAccountId, format, csvMapping, content }
              });
          }}
          defaultValues={
            draft?.input ?? {
              bankAccountId: defaultBankId,
              format: "CSV",
              csvMapping: {
                dateColumn: "Date",
                amountColumn: "Amount",
                amountSignConvention: "standard",
                dateFormat: "MDY"
              }
            }
          }
          className="flex min-h-0 flex-1 flex-col"
        >
          <DrawerBody>
            <Hidden name="intent" value={review ? "import" : "preview"} />
            <input type="hidden" name="content" value={file?.content ?? ""} />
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
                {!file && <RemovableImports onUndo={undo.open} />}
                <Select
                  name="format"
                  label={t`File Format`}
                  options={formats.map((value) => ({
                    value,
                    label: formatNames[value]
                  }))}
                />
                <StatementFilePicker
                  fileName={fileName}
                  reading={reading}
                  onStart={() => {
                    fetcher.reset();
                    setDraft(undefined);
                    setReading(true);
                  }}
                  onRead={(file) => {
                    setFile(file);
                    setReading(false);
                  }}
                />
                <CsvColumns />
              </VStack>
            </fieldset>
            {review && (
              <StatementPreview
                review={review}
                reviewBank={reviewBank}
                fileName={fileName}
                pending={fetcher.isPending}
                onReviewed={(reviewed) => setReview({ ...review, reviewed })}
              />
            )}
          </DrawerBody>
          <DrawerFooter>
            {review && (
              <Button
                type="button"
                variant="secondary"
                isDisabled={fetcher.isPending}
                onClick={() => {
                  fetcher.reset();
                  setReview(null);
                }}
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
                fetcher.isPending ||
                (!!review && !review.reviewed)
              }
            >
              {review ? t`Import Statement` : t`Preview`}
            </Submit>
          </DrawerFooter>
        </ValidatedForm>
        {undo.item && (
          <Confirm
            key={undo.key}
            isOpen={undo.isOpen}
            action={path.to.companyBankAccounts}
            title={t`Undo Statement Import`}
            text={t`Remove every transaction added by this file? You can then import a corrected file.`}
            details={<ImportDetails statement={undo.item} />}
            confirmText={t`Remove Import`}
            confirmVariant="destructive"
            onCancel={undo.close}
            onSubmit={undo.close}
          >
            <input
              type="hidden"
              name="bankAccountId"
              value={undo.item.bankAccountId}
            />
            <input type="hidden" name="bankStatementId" value={undo.item.id} />
          </Confirm>
        )}
      </DrawerContent>
    </Drawer>
  );
}

function ImportDetails({ statement }: { statement: RemovableImport }) {
  return (
    <div className="text-sm">
      <p>
        {statement.format} ·{" "}
        <DateTime value={statement.createdAt} variant="absolute" />
      </p>
      <p>
        <DateTime value={statement.startDate} variant="date" />
        {statement.startDate !== statement.endDate && (
          <>
            {" "}
            – <DateTime value={statement.endDate} variant="date" />
          </>
        )}
      </p>
      <p>
        <Trans>Transactions</Trans> · {statement.importedLineCount} ·{" "}
        <Money value={statement.amount} currency={statement.currencyCode} />
      </p>
    </div>
  );
}

function RemovableImports({
  onUndo
}: {
  onUndo: (row: RemovableImport) => void;
}) {
  const imports = useLoaderData<typeof loader>();
  const [bankAccountId] = useControlField<string>("bankAccountId");
  const rows = imports.filter((row) => row.bankAccountId === bankAccountId);
  if (!rows.length) return null;
  return (
    <Collapsible className="w-full">
      <CollapsibleTrigger
        type="button"
        className="group flex items-center gap-1 text-sm font-medium"
      >
        <LuChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" />
        <Trans>Undo a statement import</Trans>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {rows.map((row) => (
          <div
            key={row.id}
            className="flex items-center justify-between gap-2 border-b py-2"
          >
            <ImportDetails statement={row} />
            <Button
              type="button"
              variant="secondary"
              onClick={() => onUndo(row)}
            >
              <Trans>Undo Import</Trans>
            </Button>
          </div>
        ))}
      </CollapsibleContent>
    </Collapsible>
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
        <Select
          name="csvMapping.amountSignConvention"
          label={t`Positive Amounts`}
          isOptional={false}
          options={[
            { value: "standard", label: t`Deposits or refunds` },
            { value: "inverted", label: t`Withdrawals or charges` }
          ]}
        />
      </div>
    </>
  );
}
