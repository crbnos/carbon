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
import { usePermissions, useRouteData } from "~/hooks";
import {
  isSalesReturnOrderLocked,
  salesReturnOrderValidator
} from "~/modules/sales/sales.models";
import { useCustomerAutofill } from "~/modules/sales/ui/Customer/useCustomerAutofill";
import { path } from "~/utils/path";

type SalesReturnOrderFormValues = z.infer<typeof salesReturnOrderValidator>;

type SalesReturnOrderFormProps = {
  initialValues: SalesReturnOrderFormValues;
};

const SalesReturnOrderForm = ({ initialValues }: SalesReturnOrderFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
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

  const orderId = initialValues.id;
  const routeData = useRouteData<{ salesReturnOrder: { status: string } }>(
    orderId ? path.to.salesReturnOrder(orderId) : ""
  );
  const isLocked = isSalesReturnOrderLocked(
    routeData?.salesReturnOrder?.status
  );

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
        method="post"
        validator={salesReturnOrderValidator}
        defaultValues={initialValues}
        isDisabled={isEditing && isLocked}
      >
        <CardHeader>
          <CardTitle aria-level={isEditing ? undefined : 1}>
            {isEditing ? <Trans>RMA</Trans> : <Trans>New RMA</Trans>}
          </CardTitle>
          {!isEditing && (
            <CardDescription>
              <Trans>
                A return merchandise authorization (RMA) authorizes a customer
                to return goods for credit, replacement, or repair.
              </Trans>
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          {isEditing && <Hidden name="salesReturnOrderId" />}
          <Hidden name="status" />
          <Hidden name="salesOrderId" />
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
                  name="salesReturnOrderId"
                  label={t`RMA ID`}
                  table="salesReturnOrder"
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
                label={t`Customer Reference`}
                termId="customer-document-reference"
              />

              <CustomerContact
                name="customerContactId"
                label={t`Customer Contact`}
                customer={customer.id}
                value={customer.customerContactId}
                onChange={(contact) =>
                  setCustomer((c) => ({ ...c, customerContactId: contact?.id }))
                }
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

              <DatePicker name="orderDate" label={t`Order Date`} />

              <DatePicker
                name="expirationDate"
                label={t`Expiration Date`}
                helperText={t`The date the return authorization expires`}
              />

              <Location
                name="locationId"
                label={t`Return Location`}
                helperText={t`The location where the goods will be received`}
              />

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
              />

              <CustomFormFields table="salesReturnOrder" />
            </div>
          </VStack>
        </CardContent>
        <CardFooter sticky={!isEditing}>
          <Submit
            isDisabled={
              isEditing
                ? !permissions.has(Permissions.Sales.Returns.Edit)
                : !permissions.has(Permissions.Sales.Returns.Create)
            }
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
};

export default SalesReturnOrderForm;
