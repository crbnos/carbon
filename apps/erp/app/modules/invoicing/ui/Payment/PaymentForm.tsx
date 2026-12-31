// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { useControlField, ValidatedForm } from "@carbon/form";
import { getTestId } from "@carbon/testing";
import { INPUT_FORMAT, INPUT_STEP } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import type { z } from "zod";
import {
  Account,
  Combobox,
  Currency,
  Customer,
  CustomFormFields,
  DatePicker,
  Employee,
  FormFold,
  Hidden,
  Input,
  Number,
  Select,
  SelectControlled,
  SequenceOrCustomId,
  Submit,
  Supplier,
  TextArea
} from "~/components/Form";
import {
  useCurrencyDecimals,
  useCurrencyFormatter,
  usePermissions,
  useUser
} from "~/hooks";
import type { AccountClass } from "~/modules/accounting/types";
import {
  CARD_ACCOUNT_TYPE,
  type DepositDocument,
  isPaymentLocked,
  paymentMethods,
  paymentUpdateValidator,
  paymentValidator
} from "~/modules/invoicing/invoicing.models";
import { path } from "~/utils/path";
import {
  initialPaymentKind,
  paymentDocumentCurrency,
  paymentKindFields
} from "./payment-logic";

// A supplier can also be paid by credit card. Module constants keep the
// picker's filter stable across renders.
const ASSET_CLASSES: AccountClass[] = ["Asset"];
const CARD_TYPES = [CARD_ACCOUNT_TYPE];

/**
 * Builds the "new payment" URL pre-filled from an invoice. side "ar" seeds the
 * customer (→ Receipt); "ap" seeds the supplier (→ Disbursement). Lives with the
 * PaymentForm (the form on the page these links open) rather than in
 * invoicing.models.ts, which must stay free of the `~/utils/path` import so the
 * model unit tests don't pull in the Lingui-macro glossary via @carbon/auth.
 */
export function getPayInvoiceHref(args: {
  side: "ar" | "ap";
  partyId: string | null | undefined;
  invoiceId: string;
  balance: number | null | undefined;
}): string {
  const partyParam = args.side === "ar" ? "customerId" : "supplierId";
  return `${path.to.paymentNew}?${partyParam}=${encodeURIComponent(
    args.partyId ?? ""
  )}&invoiceId=${encodeURIComponent(
    args.invoiceId
  )}&amount=${encodeURIComponent(String(args.balance ?? 0))}`;
}

/**
 * Builds the "apply credit" URL: a $0 receipt/payment for the party, so the
 * settlement composer opens with no cash and the party's posted credits ready to
 * apply. No invoiceId (that would seed a cash amount from the invoice balance).
 */
export function getApplyCreditHref(args: {
  side: "ar" | "ap";
  partyId: string | null | undefined;
}): string {
  const partyParam = args.side === "ar" ? "customerId" : "supplierId";
  return `${path.to.paymentNew}?${partyParam}=${encodeURIComponent(
    args.partyId ?? ""
  )}&amount=0`;
}

type PaymentFormValues = z.infer<typeof paymentValidator>;

function PaymentMethodFields() {
  const { t } = useLingui();
  const [method] =
    useControlField<PaymentFormValues["paymentMethod"]>("paymentMethod");
  const labels = {
    ACH: t`ACH`,
    Wire: t`Wire`,
    Check: t`Check`,
    SEPA: t`SEPA`,
    Card: t`Card`,
    Cash: t`Cash`,
    Other: t`Other`
  };
  return (
    <>
      <Select
        name="paymentMethod"
        label={t`Payment Method`}
        options={paymentMethods.map((value) => ({
          value,
          label: labels[value]
        }))}
        isOptional
      />
      <div hidden={method !== "Check"}>
        <Input
          name="checkNumber"
          label={t`Check Number`}
          isDisabled={method !== "Check"}
        />
      </div>
    </>
  );
}

// The picker's single value: the ids travel as separate hidden fields
// (`salesOrderId` / `rentalAgreementId` / `customerContractId` /
// `purchaseOrderId`, at most one set — the validator and
// `payment_deposit_document_check` both enforce it).
const depositValue = (doc: Pick<DepositDocument, "kind" | "id">) =>
  `${doc.kind}:${doc.id}`;
const parseDepositValue = (value: string) => {
  const separator = value.indexOf(":");
  if (separator < 0)
    return {
      salesOrderId: "",
      rentalAgreementId: "",
      customerContractId: "",
      purchaseOrderId: ""
    };
  const kind = value.slice(0, separator);
  const id = value.slice(separator + 1);
  return {
    salesOrderId: kind === "salesOrder" ? id : "",
    rentalAgreementId: kind === "rentalAgreement" ? id : "",
    customerContractId: kind === "customerContract" ? id : "",
    purchaseOrderId: kind === "purchaseOrder" ? id : ""
  };
};

type PaymentFormProps = {
  initialValues: PaymentFormValues & { status?: string };
  // When set, a hidden field carries the seed invoice ids through to the
  // action, which auto-creates a starter application against each (re-fetching
  // their open balances server-side). Drives the workbench "pay N invoices"
  // hand-off as well as the single-invoice "Pay Invoice" link.
  seedInvoiceIds?: string[];
  // The deposit or prepayment already held for the seed invoices' orders, which
  // the seeded total leaves out. In the seeded currency.
  heldAdvance?: number;
  // Documents the "Deposit for" picker offers. Omitted = no picker (the saved
  // ids still round-trip through the hidden fields).
  depositDocuments?: DepositDocument[];
  // A contract financing request the new payment receives.
  financingRequestId?: string;
};

/**
 * The payment's own fields. On the detail page they sit under the
 * payment's header; the new-payment page frames them itself. Posting locks
 * them.
 */
const PaymentForm = ({
  initialValues,
  seedInvoiceIds,
  heldAdvance = 0,
  depositDocuments,
  financingRequestId
}: PaymentFormProps) => {
  const { t } = useLingui();
  const { company } = useUser();
  const [currencyCode, setCurrencyCode] = useState(
    paymentDocumentCurrency(
      initialValues.currencyCode,
      company?.baseCurrencyCode
    )
  );
  const [exchangeRate, setExchangeRate] = useState(initialValues.exchangeRate);
  const changedCurrency = currencyCode !== initialValues.currencyCode;
  const isForeign = currencyCode !== company.baseCurrencyCode;
  const currencyDecimals = useCurrencyDecimals(currencyCode);
  const currencyFormatter = useCurrencyFormatter({ currency: currencyCode });
  const permissions = usePermissions();
  const isEditing = Boolean(initialValues.id);
  const isLocked = isPaymentLocked(initialValues.status);
  const canMutate = permissions.has(Permissions.Invoicing.Payments.Edit);

  const initialKind = initialPaymentKind(initialValues);
  const [paymentKind, setPaymentKind] = useState(initialKind);
  const kindFields = paymentKindFields(paymentKind);
  const isEmployee = kindFields.party === "employeeId";
  const isCustomer = kindFields.party === "customerId";
  const isSupplier = kindFields.party === "supplierId";
  const currentType = kindFields.paymentType;

  // The deposit picker follows the selected party; picking a party clears a
  // document that belonged to the previous one. A customer deposit is taken by
  // a Receipt; a supplier prepayment by a Disbursement.
  const [customerId, setCustomerId] = useState(initialValues.customerId ?? "");
  const [supplierId, setSupplierId] = useState(initialValues.supplierId ?? "");
  const partyId = isCustomer ? customerId : isSupplier ? supplierId : "";
  // The advance was netted for the payment as it was seeded: it says nothing
  // about another party, type or currency.
  const netsHeldAdvance =
    heldAdvance > 0 &&
    paymentKind === initialKind &&
    currencyCode === initialValues.currencyCode &&
    partyId ===
      (isSupplier ? initialValues.supplierId : initialValues.customerId);
  const initialDeposit = initialValues.rentalAgreementId
    ? depositValue({
        kind: "rentalAgreement",
        id: initialValues.rentalAgreementId
      })
    : initialValues.salesOrderId
      ? depositValue({ kind: "salesOrder", id: initialValues.salesOrderId })
      : initialValues.customerContractId
        ? depositValue({
            kind: "customerContract",
            id: initialValues.customerContractId
          })
        : initialValues.purchaseOrderId
          ? depositValue({
              kind: "purchaseOrder",
              id: initialValues.purchaseOrderId
            })
          : "";
  const [deposit, setDeposit] = useState(initialDeposit);
  // UI-only controlled fields are seeded through the form defaults so the
  // registered value matches what is shown on first render.
  const defaultValues = {
    ...initialValues,
    paymentKind: initialKind,
    depositDocument: initialDeposit
  };
  const showDepositPicker =
    (isCustomer || isSupplier) && depositDocuments !== undefined;
  const takesDeposit = isCustomer
    ? currentType === "Receipt"
    : currentType === "Disbursement";
  const keepsDocument = isEditing && currentType === initialValues.paymentType;
  const depositOptions = useMemo(() => {
    if (!showDepositPicker) return [];
    return (depositDocuments ?? [])
      .filter(
        (doc) =>
          doc.partyId === partyId &&
          (doc.kind === "purchaseOrder") === isSupplier &&
          ((keepsDocument && depositValue(doc) === initialDeposit) ||
            (takesDeposit
              ? doc.open
              : !doc.refundableCurrencyCodes ||
                doc.refundableCurrencyCodes.includes(currencyCode)))
      )
      .map((doc) => ({
        value: depositValue(doc),
        label: doc.readableId,
        helper: `${
          doc.kind === "rentalAgreement"
            ? t`Rental Agreement`
            : doc.kind === "customerContract"
              ? t`Contract`
              : doc.kind === "purchaseOrder"
                ? t`Purchase Order`
                : t`Sales Order`
        } · ${doc.status}`
      }));
  }, [
    showDepositPicker,
    depositDocuments,
    partyId,
    isSupplier,
    takesDeposit,
    keepsDocument,
    currencyCode,
    initialDeposit,
    t
  ]);
  if (
    showDepositPicker &&
    deposit &&
    !depositOptions.some((option) => option.value === deposit)
  ) {
    setDeposit("");
  }
  // With no picker the saved link round-trips untouched — a payment keeps its
  // deposit until its party changes.
  const depositIds = parseDepositValue(
    showDepositPicker
      ? deposit
      : (isCustomer && customerId === initialValues.customerId) ||
          (isSupplier && supplierId === initialValues.supplierId)
        ? initialDeposit
        : ""
  );
  const typeOptions = [
    { label: t`Payment from Customer`, value: "customer-payment" },
    { label: t`Payment to Supplier`, value: "supplier-payment" },
    { label: t`Refund to Customer`, value: "customer-refund" },
    { label: t`Refund from Supplier`, value: "supplier-refund" },
    { label: t`Reimbursement to Employee`, value: "employee-payment" }
  ];

  return (
    <ValidatedForm
      data-testid={getTestId("form", "payment")}
      method="post"
      validator={isEditing ? paymentUpdateValidator : paymentValidator}
      defaultValues={defaultValues}
      isDisabled={isEditing && isLocked}
      className="flex flex-col gap-4 w-full pt-2 pb-4"
    >
      {/* Each Hidden renders a wrapper; keep them out of the flex gap. */}
      <div className="hidden">
        <Hidden name="id" />
        <Hidden name="paymentType" value={currentType} />
        {/* Exactly one party field is mounted, and the other two are
            blanked — the validator's one-of-three refine (and the DB's
            widened payment_party_check) rejects anything else. */}
        {kindFields.blank.map((field) => (
          <Hidden key={field} name={field} value="" />
        ))}
        <Hidden name="salesOrderId" value={depositIds.salesOrderId} />
        <Hidden name="rentalAgreementId" value={depositIds.rentalAgreementId} />
        <Hidden
          name="customerContractId"
          value={depositIds.customerContractId}
        />
        <Hidden name="purchaseOrderId" value={depositIds.purchaseOrderId} />
        {isEditing && <Hidden name="paymentId" />}
        {financingRequestId && (
          <Hidden name="financingRequestId" value={financingRequestId} />
        )}
        {seedInvoiceIds && seedInvoiceIds.length > 0 && (
          <Hidden name="seedInvoiceIds" value={seedInvoiceIds.join(",")} />
        )}
      </div>
      <div className="grid w-full gap-x-8 gap-y-4 grid-cols-1 @xl:grid-cols-2">
        {!isEditing && (
          <SequenceOrCustomId
            name="paymentId"
            label={t`Payment ID`}
            table="payment"
          />
        )}
        <SelectControlled
          autoFocus={!isEditing}
          name="paymentKind"
          label={t`Type`}
          options={typeOptions}
          value={paymentKind}
          onChange={(opt) => {
            if (opt) setPaymentKind(opt.value);
          }}
        />
        {isEmployee ? (
          <Employee name="employeeId" label={t`Employee`} />
        ) : isCustomer ? (
          <Customer
            name="customerId"
            label={t`Customer`}
            onChange={(option) => {
              const next = option?.value ?? "";
              if (next !== customerId) setDeposit("");
              setCustomerId(next);
            }}
          />
        ) : (
          <Supplier
            name="supplierId"
            label={t`Supplier`}
            onChange={(option) => {
              const next = option?.value ?? "";
              if (next !== supplierId) setDeposit("");
              setSupplierId(next);
            }}
          />
        )}
        {showDepositPicker && (
          <Combobox
            name="depositDocument"
            label={
              isSupplier
                ? takesDeposit
                  ? t`Prepayment for`
                  : t`Refund prepayment for`
                : takesDeposit
                  ? t`Deposit for`
                  : t`Refund deposit for`
            }
            helperText={
              isSupplier
                ? takesDeposit
                  ? t`Unapplied cash is held as a supplier prepayment for this order instead of on-account credit.`
                  : t`Takes the prepayment held for this order back out of supplier prepayments.`
                : takesDeposit
                  ? t`Unapplied cash is held as a customer prepayment for this document instead of on-account credit.`
                  : t`Pays the deposit held for this document back out of customer prepayments.`
            }
            options={depositOptions}
            value={deposit}
            isOptional
            placeholder={t`No document`}
            onChange={(option) => setDeposit(option?.value ?? "")}
          />
        )}
        <DatePicker name="paymentDate" label={t`Payment Date`} />
        <Currency
          name="currencyCode"
          label={t`Currency`}
          onChange={(option) => {
            if (!option || option.value === currencyCode) return;
            setCurrencyCode(option.value);
            // A rate belongs to its currency. React Aria renders NaN as blank.
            setExchangeRate(
              option.value === company.baseCurrencyCode ? 1 : NaN
            );
          }}
        />
        <Number
          name="exchangeRate"
          label={t`Exchange Rate`}
          value={exchangeRate}
          onChange={setExchangeRate}
          isReadOnly={changedCurrency && !isForeign}
          isRequired={isEditing && changedCurrency && isForeign}
          step={INPUT_STEP.exchangeRate}
          formatOptions={INPUT_FORMAT.exchangeRate}
        />
        <Number
          name="totalAmount"
          label={t`Total Amount`}
          formatOptions={INPUT_FORMAT.money(currencyCode, currencyDecimals)}
          helperText={
            netsHeldAdvance
              ? isSupplier
                ? t`Net of ${currencyFormatter.format(heldAdvance)} already paid as a prepayment.`
                : t`Net of ${currencyFormatter.format(heldAdvance)} already received as a deposit.`
              : undefined
          }
        />
        <Account
          name="bankAccount"
          label={
            isSupplier ? t`Bank, Cash or Card Account` : t`Bank / Cash Account`
          }
          classes={ASSET_CLASSES}
          includeTypes={isSupplier ? CARD_TYPES : undefined}
        />
        <Input name="reference" label={t`Reference`} />
        <CustomFormFields table="payment" />
      </div>
      <FormFold
        title={t`Payment method and check number`}
        defaultOpen={Boolean(
          initialValues.paymentMethod || initialValues.checkNumber
        )}
        fieldNames={["paymentMethod", "checkNumber"]}
      >
        <div className="grid w-full gap-x-8 gap-y-4 grid-cols-1 @xl:grid-cols-2">
          <PaymentMethodFields />
        </div>
      </FormFold>
      <TextArea name="memo" label={t`Memo`} />
      <div className="flex gap-2">
        <Submit
          variant={isEditing && !isLocked ? "secondary" : undefined}
          isDisabled={
            isEditing
              ? isLocked || !canMutate
              : !permissions.has(Permissions.Invoicing.Payments.Create)
          }
        >
          <Trans>Save</Trans>
        </Submit>
        {isEditing && !isLocked && (
          <Submit
            name="intent"
            value="post"
            shortcut={false}
            isDisabled={!canMutate}
          >
            <Trans>Save and Post</Trans>
          </Submit>
        )}
      </div>
    </ValidatedForm>
  );
};

export default PaymentForm;
