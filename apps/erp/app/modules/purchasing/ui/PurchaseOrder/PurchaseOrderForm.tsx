// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { Select, ValidatedForm } from "@carbon/form";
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
import { useParams } from "react-router";
import type { z } from "zod";
import {
  Currency,
  CustomFormFields,
  Hidden,
  Input,
  Location,
  SequenceOrCustomId,
  Submit,
  Supplier,
  SupplierContact,
  SupplierLocation
} from "~/components/Form";
import {
  usePermissions,
  useRouteData,
  useSupplierApprovalRequired
} from "~/hooks";
import {
  purchaseOrderTypeType,
  purchaseOrderValidator
} from "~/modules/purchasing/purchasing.models";
import {
  isPurchaseOrderAmendable,
  isPurchaseOrderEditLocked
} from "~/modules/purchasing/purchasing.models";
import { useSupplierAutofill } from "~/modules/purchasing/ui/Supplier/useSupplierAutofill";
import { path } from "~/utils/path";

type PurchaseOrderFormValues = z.infer<typeof purchaseOrderValidator>;

type PurchaseOrderFormProps = {
  initialValues: PurchaseOrderFormValues;
};

const PurchaseOrderForm = ({ initialValues }: PurchaseOrderFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const supplierApprovalRequired = useSupplierApprovalRequired();
  const [supplier, setSupplier] = useState<{
    id: string | undefined;
    currencyCode: string | undefined;
    supplierContactId: string | undefined;
  }>({
    id: initialValues.supplierId,
    currencyCode: initialValues.currencyCode,
    supplierContactId: initialValues.supplierContactId
  });
  const isEditing = initialValues.id !== undefined;

  const { orderId } = useParams();
  const routeData = useRouteData<{ purchaseOrder: { status: string } }>(
    orderId ? path.to.purchaseOrder(orderId) : ""
  );
  const isLocked = isPurchaseOrderEditLocked(routeData?.purchaseOrder?.status);
  // A released order never changes who it buys from or in what currency.
  const isPartyLocked =
    isEditing && isPurchaseOrderAmendable(routeData?.purchaseOrder?.status);

  // Picking a supplier clears the fields that belong to the previous one;
  // the supplier's currency and contact then fill in.
  const onSupplierChange = (newValue: { value: string | undefined } | null) => {
    setSupplier({
      id: newValue?.value,
      currencyCode: undefined,
      supplierContactId: undefined
    });
  };
  const supplierAutofill = useSupplierAutofill(supplier, setSupplier);

  return (
    <Card>
      <ValidatedForm
        method="post"
        data-testid={getTestId("form", "purchaseOrder")}
        validator={purchaseOrderValidator}
        defaultValues={initialValues}
        className="w-full"
        isDisabled={isEditing && isLocked}
      >
        <CardHeader>
          <CardTitle aria-level={isEditing ? undefined : 1}>
            {isEditing ? "Purchase Order" : "New Purchase Order"}
          </CardTitle>
          {!isEditing && (
            <CardDescription>
              A purchase order contains information about the agreement between
              the company and a specific supplier for parts and services.
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          {isEditing && <Hidden name="purchaseOrderId" />}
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
                  name="purchaseOrderId"
                  label={t`Purchase Order ID`}
                  table="purchaseOrder"
                />
              )}
              <Supplier
                autoFocus={!isEditing}
                name="supplierId"
                label={t`Supplier`}
                isReadOnly={isPartyLocked}
                isLoading={supplierAutofill.isFetching}
                onChange={onSupplierChange}
                onlyApproved={supplierApprovalRequired}
              />
              <Input
                name="supplierReference"
                label={t`Supplier Order Number`}
                termId="purchase-order-supplier-order-number"
              />
              <SupplierLocation
                name="supplierLocationId"
                label={t`Supplier Location`}
                supplier={supplier.id}
              />
              <SupplierContact
                name="supplierContactId"
                label={t`Supplier Contact`}
                supplier={supplier.id}
                value={supplier.supplierContactId}
              />

              <Location
                name="locationId"
                label={t`Delivery Location`}
                termId="purchase-order-delivery-location"
              />
              <Currency
                name="currencyCode"
                label={t`Currency`}
                isReadOnly={isPartyLocked}
                value={supplier.currencyCode}
                onChange={(newValue) => {
                  if (newValue?.value) {
                    setSupplier((prevSupplier) => ({
                      ...prevSupplier,
                      currencyCode: newValue.value
                    }));
                  }
                }}
              />
              <Select
                name="purchaseOrderType"
                label={t`Type`}
                termId="purchase-order-type"
                options={purchaseOrderTypeType.map((type) => ({
                  label: type,
                  value: type
                }))}
              />
              <CustomFormFields table="purchaseOrder" />
            </div>
          </VStack>
        </CardContent>
        <CardFooter sticky={!isEditing}>
          <Submit
            isDisabled={
              isEditing
                ? !permissions.has(Permissions.Purchasing.PurchaseOrders.Edit)
                : !permissions.has(Permissions.Purchasing.PurchaseOrders.Create)
            }
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
};

export default PurchaseOrderForm;
