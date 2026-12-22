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
import { getTestId } from "@carbon/testing";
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
  Submit
} from "~/components/Form";
import { useCurrencyDecimals, usePermissions, useRouteData } from "~/hooks";
import {
  isPurchaseInvoiceLocked,
  purchaseInvoiceDeliveryValidator
} from "~/modules/invoicing/invoicing.models";
import type { PurchaseInvoice } from "~/modules/invoicing/types";
import { incoterms } from "~/modules/shared/shared.models";
import type { action } from "~/routes/x+/purchase-invoice+/$invoiceId.delivery";
import { path } from "~/utils/path";

type PurchaseInvoiceDeliveryFormProps = {
  initialValues: z.infer<typeof purchaseInvoiceDeliveryValidator>;
  currencyCode: string;
  defaultCollapsed?: boolean;
};

export type PurchaseInvoiceDeliveryFormRef = {
  focusShippingCost: () => void;
};

const PurchaseInvoiceDeliveryForm = forwardRef<
  PurchaseInvoiceDeliveryFormRef,
  PurchaseInvoiceDeliveryFormProps
>(({ initialValues, currencyCode, defaultCollapsed = false }, ref) => {
  const { t } = useLingui();
  // Settlement amount — digits follow the document currency's own decimals.
  const currencyDecimals = useCurrencyDecimals(currencyCode);
  const { invoiceId } = useParams();
  if (!invoiceId) {
    throw new Error("invoiceId not found");
  }

  const routeData = useRouteData<{
    purchaseInvoice: PurchaseInvoice;
  }>(path.to.purchaseInvoice(invoiceId));

  const isEditable = !isPurchaseInvoiceLocked(
    routeData?.purchaseInvoice?.status
  );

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
        data-testid={getTestId("form", "purchaseInvoice.delivery")}
        method="post"
        action={path.to.purchaseInvoiceDelivery(invoiceId)}
        validator={purchaseInvoiceDeliveryValidator}
        defaultValues={initialValues}
        fetcher={fetcher}
        isDisabled={!isEditable}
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
              isClearable
              options={incoterms.map((i) => ({ value: i, label: i }))}
              onChange={(v) => setIncoterm(v?.value as string)}
            />
            {incoterm && (
              <Input name="incotermLocation" label={t`Incoterm Location`} />
            )}
            <CustomFormFields table="purchaseInvoiceDelivery" />
          </div>
        </CardContent>
        <CardFooter>
          <Submit
            isDisabled={
              !permissions.has(Permissions.Invoicing.PurchaseInvoices.Edit)
            }
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
});

PurchaseInvoiceDeliveryForm.displayName = "PurchaseInvoiceDeliveryForm";

export default PurchaseInvoiceDeliveryForm;
