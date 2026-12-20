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
  CustomFormFields,
  DatePicker,
  Hidden,
  Input,
  Location,
  SequenceOrCustomId,
  Submit,
  Supplier,
  SupplierContact,
  SupplierLocation
} from "~/components/Form";
import { usePermissions, useRouteData } from "~/hooks";
import {
  isPurchaseReturnOrderLocked,
  purchaseReturnOrderValidator
} from "~/modules/purchasing/purchasing.models";
import { useSupplierAutofill } from "~/modules/purchasing/ui/Supplier/useSupplierAutofill";
import { path } from "~/utils/path";

type PurchaseReturnOrderFormValues = z.infer<
  typeof purchaseReturnOrderValidator
>;

type PurchaseReturnOrderFormProps = {
  initialValues: PurchaseReturnOrderFormValues;
};

const PurchaseReturnOrderForm = ({
  initialValues
}: PurchaseReturnOrderFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const [supplier, setSupplier] = useState<{
    id: string | undefined;
    currencyCode: string | undefined;
    supplierContactId: string | undefined;
    supplierLocationId: string | undefined;
  }>({
    id: initialValues.supplierId,
    currencyCode: initialValues.currencyCode,
    supplierContactId: initialValues.supplierContactId,
    supplierLocationId: initialValues.supplierLocationId
  });
  const isEditing = initialValues.id !== undefined;

  const orderId = initialValues.id;
  const routeData = useRouteData<{ purchaseReturnOrder: { status: string } }>(
    orderId ? path.to.purchaseReturnOrder(orderId) : ""
  );
  const isLocked = isPurchaseReturnOrderLocked(
    routeData?.purchaseReturnOrder?.status
  );

  // Picking a supplier clears the fields that belong to the previous one;
  // the supplier's currency and contact then fill in.
  const onSupplierChange = (newValue: { value: string | undefined } | null) => {
    setSupplier({
      id: newValue?.value,
      currencyCode: undefined,
      supplierContactId: undefined,
      supplierLocationId: undefined
    });
  };
  const supplierAutofill = useSupplierAutofill(supplier, setSupplier);

  return (
    <Card>
      <ValidatedForm
        method="post"
        validator={purchaseReturnOrderValidator}
        defaultValues={initialValues}
        isDisabled={isEditing && isLocked}
      >
        <CardHeader>
          <CardTitle aria-level={isEditing ? undefined : 1}>
            {isEditing ? (
              <Trans>Supplier Return</Trans>
            ) : (
              <Trans>New Supplier Return</Trans>
            )}
          </CardTitle>
          {!isEditing && (
            <CardDescription>
              <Trans>
                A supplier return sends previously received goods back to the
                supplier for credit or replacement.
              </Trans>
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          {isEditing && <Hidden name="purchaseReturnOrderId" />}
          <Hidden name="status" />
          <Hidden name="purchaseOrderId" />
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
                  name="purchaseReturnOrderId"
                  label={t`Return ID`}
                  table="purchaseReturnOrder"
                />
              )}
              <Supplier
                autoFocus={!isEditing}
                name="supplierId"
                label={t`Supplier`}
                isLoading={supplierAutofill.isFetching}
                onChange={onSupplierChange}
              />
              <Input
                name="supplierReference"
                label={t`Supplier RMA #`}
                helperText={t`The supplier's return authorization number`}
              />

              <SupplierContact
                name="supplierContactId"
                label={t`Supplier Contact`}
                supplier={supplier.id}
                value={supplier.supplierContactId}
              />
              <SupplierLocation
                name="supplierLocationId"
                label={t`Supplier Location`}
                supplier={supplier.id}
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
                helperText={t`The location the goods will be shipped from`}
              />

              <Currency
                name="currencyCode"
                label={t`Currency`}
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

              <CustomFormFields table="purchaseReturnOrder" />
            </div>
          </VStack>
        </CardContent>
        <CardFooter sticky={!isEditing}>
          <Submit
            isDisabled={
              isEditing
                ? !permissions.has(Permissions.Purchasing.Returns.Edit)
                : !permissions.has(Permissions.Purchasing.Returns.Create)
            }
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
};

export default PurchaseReturnOrderForm;
