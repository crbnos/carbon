// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle
} from "@carbon/react";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { useFetcher, useParams } from "react-router";
import type { z } from "zod";
import {
  Boolean,
  Customer,
  CustomerLocation,
  CustomFormFields,
  DatePicker,
  Hidden,
  Input,
  Location,
  Number,
  Select,
  ShippingMethod,
  Submit
} from "~/components/Form";
import { useCurrencyDecimals, usePermissions, useRouteData } from "~/hooks";
import {
  isPurchaseOrderEditLocked,
  purchaseOrderDeliveryValidator
} from "~/modules/purchasing/purchasing.models";
import type { PurchaseOrder } from "~/modules/purchasing/types";
import { incoterms } from "~/modules/shared/shared.models";
import type { action } from "~/routes/x+/purchase-order+/$orderId.delivery";
import { path } from "~/utils/path";

type PurchaseOrderDeliveryFormProps = {
  initialValues: z.infer<typeof purchaseOrderDeliveryValidator>;
  currencyCode: string;
  defaultCollapsed?: boolean;
};

export type PurchaseOrderDeliveryFormRef = {
  focusShippingCost: () => void;
};

const PurchaseOrderDeliveryForm = forwardRef<
  PurchaseOrderDeliveryFormRef,
  PurchaseOrderDeliveryFormProps
>(({ initialValues, currencyCode, defaultCollapsed = false }, ref) => {
  const { orderId } = useParams();
  if (!orderId) {
    throw new Error("orderId not found");
  }

  const routeData = useRouteData<{
    purchaseOrder: PurchaseOrder;
  }>(path.to.purchaseOrder(orderId));

  const isLocked = isPurchaseOrderEditLocked(routeData?.purchaseOrder?.status);

  const { t } = useLingui();
  // Settlement amount — digits follow the document currency's own decimals.
  const currencyDecimals = useCurrencyDecimals(currencyCode);
  const permissions = usePermissions();
  const fetcher = useFetcher<typeof action>();
  const [dropShip, setDropShip] = useState<boolean>(
    initialValues.dropShipment ?? false
  );
  const [customer, setCustomer] = useState<string | undefined>(
    initialValues.customerId
  );
  const [isCollapsed, setIsCollapsed] = useState(defaultCollapsed);
  const [incoterm, setIncoterm] = useState<string | undefined>(
    initialValues.incoterm || undefined
  );

  const shippingCostRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useImperativeHandle(ref, () => ({
    focusShippingCost: () => {
      setIsCollapsed(false);
      setTimeout(() => {
        cardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        shippingCostRef.current?.focus();
      }, 100);
    }
  }));

  const isSupplier = permissions.is("supplier");

  return (
    <Card
      ref={cardRef}
      isCollapsible
      defaultCollapsed={defaultCollapsed}
      isCollapsed={isCollapsed}
      onCollapsedChange={setIsCollapsed}
    >
      <ValidatedForm
        method="post"
        action={path.to.purchaseOrderDelivery(orderId)}
        validator={purchaseOrderDeliveryValidator}
        defaultValues={initialValues}
        fetcher={fetcher}
        isDisabled={isLocked}
      >
        <CardHeader>
          <CardTitle>
            <Trans>Shipping</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Hidden name="id" />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-x-8 gap-y-4 w-full">
            <Number
              name="supplierShippingCost"
              label={t`Shipping Cost`}
              minValue={0}
              formatOptions={INPUT_FORMAT.money(currencyCode, currencyDecimals)}
              ref={shippingCostRef}
            />
            <Location
              name="locationId"
              label={t`Delivery Location`}
              termId="purchase-order-delivery-location"
              isReadOnly={isSupplier}
              isClearable
            />
            <ShippingMethod
              name="shippingMethodId"
              label={t`Shipping Method`}
            />
            <Select
              name="incoterm"
              label={t`Incoterm`}
              termId="supplier-incoterm"
              isClearable
              options={incoterms.map((i) => ({ value: i, label: i }))}
              onChange={(v) => setIncoterm(v?.value as string)}
            />
            {incoterm && (
              <Input name="incotermLocation" label={t`Incoterm Location`} />
            )}

            <DatePicker
              name="receiptRequestedDate"
              label={t`Receipt Requested Date`}
              termId="purchase-order-delivery-requested-date"
            />
            <DatePicker
              name="receiptPromisedDate"
              label={t`Receipt Promised Date`}
              termId="purchase-order-delivery-promised-date"
            />
            <DatePicker
              name="expectedReceiptDate"
              label={t`Expected Receipt Date`}
              termId="purchase-order-delivery-expected-receipt-date"
            />
            <DatePicker
              name="shippedDate"
              label={t`Shipped Date`}
              termId="purchase-order-delivery-shipped-date"
            />
            <DatePicker
              name="deliveryDate"
              label={t`Delivery Date`}
              termId="purchase-order-delivery-actual-date"
            />

            <Input name="trackingNumber" label={t`Tracking Number`} />
            <div className="col-span-3 max-md:col-span-full">
              <Boolean
                name="dropShipment"
                label={t`Drop Shipment`}
                termId="drop-ship"
                bordered
                onChange={setDropShip}
              />
            </div>
            {dropShip && (
              <>
                <Customer
                  name="customerId"
                  label={t`Customer`}
                  onChange={(value) => setCustomer(value?.value as string)}
                />
                <CustomerLocation
                  name="customerLocationId"
                  label={t`Location`}
                  customer={customer}
                />
              </>
            )}
            <CustomFormFields table="purchaseOrderDelivery" />
          </div>
        </CardContent>
        <CardFooter>
          <Submit
            isDisabled={
              !permissions.has(Permissions.Purchasing.PurchaseOrders.Edit)
            }
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
});

PurchaseOrderDeliveryForm.displayName = "PurchaseOrderDeliveryForm";

export default PurchaseOrderDeliveryForm;
