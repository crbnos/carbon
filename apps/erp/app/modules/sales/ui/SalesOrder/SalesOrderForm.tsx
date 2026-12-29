// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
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
import { useFetcher } from "react-router";
import type { z } from "zod";
import {
  Currency,
  Customer,
  CustomerContact,
  CustomerLocation,
  CustomFormFields,
  DatePicker,
  Employee,
  Hidden,
  Input,
  Location,
  SequenceOrCustomId,
  Submit
} from "~/components/Form";
import ExchangeRate from "~/components/Form/ExchangeRate";
import { usePermissions, useRouteData, useUser } from "~/hooks";
import {
  isSalesOrderLocked,
  salesOrderValidator
} from "~/modules/sales/sales.models";
import { useCustomerAutofill } from "~/modules/sales/ui/Customer/useCustomerAutofill";
import { path } from "~/utils/path";

type SalesOrderFormValues = z.infer<typeof salesOrderValidator>;

type SalesOrderFormProps = {
  initialValues: SalesOrderFormValues & {
    originatedFromQuote: boolean;
    digitalQuoteAcceptedBy: string | undefined;
    digitalQuoteAcceptedByEmail: string | undefined;
  };
};

const SalesOrderForm = ({ initialValues }: SalesOrderFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const { company } = useUser();
  const [customer, setCustomer] = useState<{
    id: string | undefined;
    currencyCode: string | undefined;
    customerContactId: string | undefined;
    customerLocationId: string | undefined;
  }>({
    id: initialValues.customerId,
    currencyCode: initialValues.currencyCode,
    customerContactId: initialValues.customerContactId,
    customerLocationId: initialValues.customerLocationId
  });
  const isEditing = initialValues.id !== undefined;
  const isCustomer = permissions.is("customer");

  const orderId = initialValues.id;
  const routeData = useRouteData<{ salesOrder: { status: string } }>(
    orderId ? path.to.salesOrder(orderId) : ""
  );
  const isLocked = isSalesOrderLocked(routeData?.salesOrder?.status);

  const exchangeRateFetcher = useFetcher<{ exchangeRate: number }>();

  // Picking a customer clears the fields that belong to the previous one;
  // the customer's currency, contact and location then fill in.
  const onCustomerChange = (newValue: { value: string | undefined } | null) => {
    setCustomer({
      id: newValue?.value,
      currencyCode: undefined,
      customerContactId: undefined,
      customerLocationId: undefined
    });
  };
  const customerAutofill = useCustomerAutofill(customer, setCustomer);

  return (
    <Card>
      <ValidatedForm
        data-testid={getTestId("form", "salesOrder")}
        method="post"
        validator={salesOrderValidator}
        defaultValues={initialValues}
        isDisabled={isEditing && isLocked}
      >
        <CardHeader>
          <CardTitle aria-level={isEditing ? undefined : 1}>
            {isEditing ? (
              <Trans>Sales Order</Trans>
            ) : (
              <Trans>New Sales Order</Trans>
            )}
          </CardTitle>
          {!isEditing && (
            <CardDescription>
              <Trans>
                A sales order contains information about the agreement between
                the company and a specific customer for parts and services.
              </Trans>
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          {isEditing && <Hidden name="salesOrderId" />}
          <Hidden name="status" />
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
                  name="salesOrderId"
                  label={t`Sales Order ID`}
                  table="salesOrder"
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
                label={t`Customer PO Number`}
                termId="customer-document-reference"
              />

              <CustomerContact
                name="customerContactId"
                label={t`Purchasing Contact`}
                customer={customer.id}
                value={customer.customerContactId}
                onChange={(contact) =>
                  setCustomer((c) => ({ ...c, customerContactId: contact?.id }))
                }
              />
              <CustomerContact
                name="customerEngineeringContactId"
                label={t`Engineering Contact`}
                customer={customer.id}
              />
              <CustomerLocation
                name="customerLocationId"
                label={t`Customer Location`}
                customer={customer.id}
                value={customer.customerLocationId}
                onChange={(location) =>
                  setCustomer((c) => ({
                    ...c,
                    customerLocationId: location?.id
                  }))
                }
              />

              {initialValues.originatedFromQuote &&
                initialValues.digitalQuoteAcceptedBy &&
                initialValues.digitalQuoteAcceptedByEmail && (
                  <>
                    <Input
                      name="digitalQuoteAcceptedBy"
                      label={t`Quote Accepted By`}
                      isDisabled
                    />
                    <Input
                      name="digitalQuoteAcceptedByEmail"
                      label={t`Quote Accepted By Email`}
                      isDisabled
                    />
                  </>
                )}

              <DatePicker
                name="requestedDate"
                label={t`Requested Date`}
                helperText={t`The date the customer expects to receive the goods`}
                isDisabled={isCustomer}
                termId="sales-order-requested-date"
              />

              <DatePicker
                name="promisedDate"
                label={t`Promised Date`}
                helperText={t`The date the customer expects to receive the goods`}
                isDisabled={isCustomer}
                termId="sales-order-promised-date"
              />

              <Location
                name="locationId"
                label={t`Shipping Location`}
                termId="sales-order-fulfillment-location"
              />

              <Employee name="salesPersonId" label={t`Sales Person`} />

              <Currency
                name="currencyCode"
                label={t`Currency`}
                value={customer.currencyCode}
                onChange={(newValue) => {
                  if (newValue?.value) {
                    setCustomer((prevCustomer) => ({
                      ...prevCustomer,
                      currencyCode: newValue.value
                    }));
                  }
                }}
                isReadOnly={initialValues.originatedFromQuote}
              />

              {isEditing &&
                !!customer.currencyCode &&
                customer.currencyCode !== company.baseCurrencyCode && (
                  <ExchangeRate
                    name="exchangeRate"
                    value={initialValues.exchangeRate ?? 1}
                    exchangeRateUpdatedAt={initialValues.exchangeRateUpdatedAt}
                    isReadOnly
                    onRefresh={
                      !initialValues.originatedFromQuote
                        ? () => {
                            const formData = new FormData();
                            formData.append(
                              "currencyCode",
                              customer.currencyCode ?? ""
                            );
                            exchangeRateFetcher.submit(formData, {
                              method: "post",
                              action: path.to.salesOrderExchangeRate(
                                initialValues.id ?? ""
                              )
                            });
                          }
                        : undefined
                    }
                  />
                )}

              <CustomFormFields table="salesOrder" />
            </div>
          </VStack>
        </CardContent>
        <CardFooter sticky={!isEditing}>
          <Submit
            isDisabled={
              isEditing
                ? !permissions.has(Permissions.Sales.SalesOrders.Edit)
                : !permissions.has(Permissions.Sales.SalesOrders.Create)
            }
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
};

export default SalesOrderForm;
