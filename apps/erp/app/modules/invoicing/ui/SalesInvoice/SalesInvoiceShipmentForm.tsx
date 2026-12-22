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
  CustomFormFields,
  Hidden,
  Input,
  Location,
  Number,
  Select,
  ShippingMethod,
  ShipTo,
  Submit
} from "~/components/Form";
import { useCurrencyDecimals, usePermissions, useRouteData } from "~/hooks";
import { salesInvoiceShipmentValidator } from "~/modules/invoicing/invoicing.models";
import { isSalesInvoiceLocked } from "~/modules/invoicing/invoicing.models";
import type { SalesInvoice } from "~/modules/invoicing/types";
import { incoterms } from "~/modules/shared/shared.models";
import type { action } from "~/routes/x+/sales-invoice+/$invoiceId.shipment";
import { path } from "~/utils/path";

type SalesInvoiceShipmentFormProps = {
  initialValues: z.infer<typeof salesInvoiceShipmentValidator>;
  currencyCode: string;
  defaultCollapsed?: boolean;
};

export type SalesInvoiceShipmentFormRef = {
  focusShippingCost: () => void;
};

const SalesInvoiceShipmentForm = forwardRef<
  SalesInvoiceShipmentFormRef,
  SalesInvoiceShipmentFormProps
>(({ initialValues, currencyCode, defaultCollapsed = false }, ref) => {
  const { t } = useLingui();
  // Settlement amount — digits follow the document currency's own decimals.
  const currencyDecimals = useCurrencyDecimals(currencyCode);
  const { invoiceId } = useParams();
  if (!invoiceId) {
    throw new Error("invoiceId not found");
  }

  const routeData = useRouteData<{
    salesInvoice: SalesInvoice;
  }>(path.to.salesInvoice(invoiceId));

  const isLocked = isSalesInvoiceLocked(routeData?.salesInvoice?.status);
  const isEditable = !isLocked;

  const permissions = usePermissions();
  const fetcher = useFetcher<typeof action>();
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

  const isCustomer = permissions.is("customer");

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
        action={path.to.salesInvoiceShipment(invoiceId)}
        validator={salesInvoiceShipmentValidator}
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
              name="shippingCost"
              label={t`Shipping Cost`}
              minValue={0}
              formatOptions={INPUT_FORMAT.money(currencyCode, currencyDecimals)}
              ref={shippingCostRef}
            />
            <Location
              name="locationId"
              label={t`Shipment Location`}
              isReadOnly={isCustomer}
              isClearable
            />
            <ShipTo
              name="customerLocationId"
              customerId={routeData?.salesInvoice?.customerId ?? undefined}
              recalculateTaxesAction={path.to.salesInvoiceRecalculateTaxes(
                invoiceId
              )}
              recalculateTaxesText={t`Each line takes the tax code and rate its item gets at the invoice's ship-to on the issue date. This overwrites a tax code you cleared on a line. Rental and contract lines keep theirs.`}
              canRecalculateTaxes={
                permissions.has(Permissions.Invoicing.SalesInvoices.Edit) &&
                isEditable
              }
            />
            <ShippingMethod
              name="shippingMethodId"
              label={t`Shipping Method`}
            />
            <Select
              name="incoterm"
              label={t`Incoterm`}
              isClearable
              options={incoterms.map((i) => ({ value: i, label: i }))}
              onChange={(v) => setIncoterm(v?.value as string)}
            />
            {incoterm && (
              <Input name="incotermLocation" label={t`Incoterm Location`} />
            )}
            <CustomFormFields table="salesInvoiceShipment" />
          </div>
        </CardContent>
        <CardFooter>
          <Submit
            isDisabled={
              !permissions.has(Permissions.Invoicing.SalesInvoices.Edit) ||
              !isEditable
            }
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
});

SalesInvoiceShipmentForm.displayName = "SalesInvoiceShipmentForm";

export default SalesInvoiceShipmentForm;
