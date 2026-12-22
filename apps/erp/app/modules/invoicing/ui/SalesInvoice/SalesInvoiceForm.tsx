// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { useAutofillQuery, ValidatedForm } from "@carbon/form";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  cn,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { z } from "zod";
import {
  Currency,
  Customer,
  CustomerContact,
  CustomerLocation,
  CustomFormFields,
  DatePicker,
  Hidden,
  Input,
  Location,
  SequenceOrCustomId,
  Submit
} from "~/components/Form";
import PaymentTerm from "~/components/Form/PaymentTerm";
import { usePermissions, useRouteData } from "~/hooks";
import { salesInvoiceValidator } from "~/modules/invoicing/invoicing.models";
import { isSalesInvoiceLocked } from "~/modules/invoicing/invoicing.models";
import { path } from "~/utils/path";

type SalesInvoiceFormValues = z.infer<typeof salesInvoiceValidator>;

type SalesInvoiceFormProps = {
  initialValues: SalesInvoiceFormValues;
};

const SalesInvoiceForm = ({ initialValues }: SalesInvoiceFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const { carbon } = useCarbon();
  const isEditing = initialValues.id !== undefined;

  const invoiceId = initialValues.id;
  const routeData = useRouteData<{ salesInvoice: { status: string } }>(
    invoiceId ? path.to.salesInvoice(invoiceId) : ""
  );
  const isLocked = isSalesInvoiceLocked(routeData?.salesInvoice?.status);

  const [invoiceCustomer, setInvoiceCustomer] = useState<{
    id: string | undefined;
    invoiceCustomerContactId: string | undefined;
    invoiceCustomerLocationId: string | undefined;
    currencyCode: string | undefined;
    paymentTermId: string | undefined;
  }>({
    id: initialValues.invoiceCustomerId,
    invoiceCustomerContactId: initialValues.invoiceCustomerContactId,
    invoiceCustomerLocationId: initialValues.invoiceCustomerLocationId,
    currencyCode: initialValues.currencyCode,
    paymentTermId: initialValues.paymentTermId
  });

  const onCustomerChange = (
    newValue: {
      value: string | undefined;
    } | null
  ) => {
    if (newValue?.value !== invoiceCustomer.id) {
      onInvoiceCustomerChange(newValue);
    }
  };

  // Picking an invoice customer clears the fields that belong to the previous
  // one; its contact, location, currency and payment terms then fill in.
  const onInvoiceCustomerChange = (
    newValue: {
      value: string | undefined;
    } | null
  ) => {
    // The same customer again has nothing new to fill.
    if (newValue?.value && newValue.value === invoiceCustomer.id) return;
    setInvoiceCustomer({
      id: newValue?.value || undefined,
      currencyCode: undefined,
      paymentTermId: undefined,
      invoiceCustomerContactId: undefined,
      invoiceCustomerLocationId: undefined
    });
  };

  const customerAutofill = useAutofillQuery({
    key: ["sales-invoice-customer", invoiceCustomer.id],
    enabled: Boolean(invoiceCustomer.id),
    query: async () => {
      const customerId = invoiceCustomer.id ?? "";
      const [customerData, paymentTermData] = await Promise.all([
        // instantiation-depth cliff — the cliff shifts as unrelated modules
        // join the program (same class as the purchasing.service
        // suppression). ts-ignore, not ts-expect-error: an unused
        // expect-error directive fails the typecheck when the cliff recedes.
        carbon
          .from("customer")
          .select(
            "currencyCode, salesContactId, customerShipping!customerShipping_customerId_fkey(shippingCustomerLocationId)"
          )
          .eq("id", customerId)
          .single(),
        carbon
          .from("customerPayment")
          .select("*")
          .eq("customerId", customerId)
          .single()
      ]);
      if (customerData.error) throw customerData.error;
      if (paymentTermData.error) throw paymentTermData.error;
      return { customer: customerData.data, payment: paymentTermData.data };
    },
    values: invoiceCustomer,
    fields: ({ customer, payment }) => ({
      invoiceCustomerContactId:
        payment.invoiceCustomerContactId ??
        customer.salesContactId ??
        undefined,
      invoiceCustomerLocationId:
        payment.invoiceCustomerLocationId ??
        customer.customerShipping?.[0]?.shippingCustomerLocationId ??
        undefined,
      currencyCode: customer.currencyCode ?? undefined,
      paymentTermId: payment.paymentTermId ?? undefined
    }),
    onFill: (patch) => setInvoiceCustomer((prev) => ({ ...prev, ...patch }))
  });

  return (
    <ValidatedForm
      data-testid={getTestId("form", "salesInvoice")}
      method="post"
      validator={salesInvoiceValidator}
      defaultValues={initialValues}
      isDisabled={isEditing && isLocked}
    >
      <Card>
        <CardHeader>
          <CardTitle aria-level={isEditing ? undefined : 1}>
            {isEditing ? (
              <Trans>Sales Invoice</Trans>
            ) : (
              <Trans>New Sales Invoice</Trans>
            )}
          </CardTitle>
          {!isEditing && (
            <CardDescription>
              <Trans>
                A sales invoice is a document that specifies the products or
                services sold to a customer and the corresponding cost.
              </Trans>
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          <Hidden name="id" />
          {isEditing && <Hidden name="invoiceId" />}
          <VStack>
            <div
              className={cn(
                "grid w-full gap-x-8 gap-y-4",
                isEditing
                  ? "grid-cols-1 lg:grid-cols-3"
                  : "grid-cols-1 md:grid-cols-2"
              )}
            >
              {!isEditing && (
                <SequenceOrCustomId
                  name="invoiceId"
                  label={t`Invoice ID`}
                  table="salesInvoice"
                />
              )}
              <Customer
                autoFocus={!isEditing}
                name="customerId"
                label={t`Customer`}
                isLoading={customerAutofill.isFetching}
                onChange={onCustomerChange}
              />
              <Input
                name="customerReference"
                label={t`Customer Invoice Number`}
              />

              <Customer
                name="invoiceCustomerId"
                label={t`Invoice Customer`}
                value={invoiceCustomer.id}
                isLoading={customerAutofill.isFetching}
                onChange={onInvoiceCustomerChange}
              />
              <CustomerLocation
                name="invoiceCustomerLocationId"
                label={t`Invoice Customer Location`}
                customer={invoiceCustomer.id}
                value={invoiceCustomer.invoiceCustomerLocationId}
                onChange={(newValue) => {
                  if (newValue?.id) {
                    setInvoiceCustomer((prevCustomer) => ({
                      ...prevCustomer,
                      invoiceCustomerLocationId: newValue.id
                    }));
                  }
                }}
              />
              <CustomerContact
                name="invoiceCustomerContactId"
                label={t`Invoice Customer Contact`}
                customer={invoiceCustomer.id}
                value={invoiceCustomer.invoiceCustomerContactId}
                onChange={(newValue) => {
                  if (newValue?.id) {
                    setInvoiceCustomer((prevCustomer) => ({
                      ...prevCustomer,
                      invoiceCustomerContactId: newValue.id
                    }));
                  }
                }}
              />

              <DatePicker name="dateDue" label={t`Due Date`} />
              <DatePicker name="dateIssued" label={t`Date Issued`} />

              <PaymentTerm
                name="paymentTermId"
                label={t`Payment Terms`}
                value={invoiceCustomer?.paymentTermId}
                onChange={(newValue) => {
                  if (newValue?.value) {
                    setInvoiceCustomer((prevCustomer) => ({
                      ...prevCustomer,
                      paymentTermId: newValue.value
                    }));
                  }
                }}
              />
              <Currency
                name="currencyCode"
                label={t`Currency`}
                value={invoiceCustomer?.currencyCode}
                onChange={(newValue) => {
                  if (newValue?.value) {
                    setInvoiceCustomer((prevCustomer) => ({
                      ...prevCustomer,
                      currencyCode: newValue.value
                    }));
                  }
                }}
              />
              <Location name="locationId" label={t`Shipping Location`} />
              <CustomFormFields table="salesInvoice" />
            </div>
          </VStack>
        </CardContent>
        <CardFooter sticky={!isEditing}>
          <Submit
            isDisabled={
              isEditing
                ? isLocked ||
                  !permissions.has(Permissions.Invoicing.SalesInvoices.Edit)
                : !permissions.has(Permissions.Invoicing.SalesInvoices.Create)
            }
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </Card>
    </ValidatedForm>
  );
};

export default SalesInvoiceForm;
