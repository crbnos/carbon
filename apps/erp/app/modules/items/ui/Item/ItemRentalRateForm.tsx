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
  CardTitle
} from "@carbon/react";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import type { z } from "zod";
import { Hidden, Number, Submit } from "~/components/Form";
import { useCurrencyDecimals, usePermissions } from "~/hooks";
import { itemRentalRateValidator } from "~/modules/sales/sales.models";

type ItemRentalRateFormProps = {
  initialValues: z.infer<typeof itemRentalRateValidator>;
};

// The item's day / week / month rates in one currency: what a rental unit's
// rate starts at for its frequency when no customer rate applies. A unit
// keeps its own rate, so editing these never touches an agreement.
const ItemRentalRateForm = ({ initialValues }: ItemRentalRateFormProps) => {
  const permissions = usePermissions();
  const { t } = useLingui();
  const currencyDecimals = useCurrencyDecimals(initialValues.currencyCode);
  const formatOptions = INPUT_FORMAT.rate(
    initialValues.currencyCode,
    currencyDecimals
  );

  return (
    <Card>
      <ValidatedForm
        method="post"
        validator={itemRentalRateValidator}
        defaultValues={initialValues}
      >
        <CardHeader>
          <CardTitle>
            <Trans>Rental Rates</Trans>
          </CardTitle>
          <CardDescription>
            <Trans>
              The starting rate when this part is rented, for each rate
              frequency. At least one is required.
            </Trans>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Hidden name="intent" value="rentalRate" />
          <Hidden name="itemId" />
          <Hidden name="currencyCode" />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-x-8 gap-y-4 w-full">
            <Number
              name="dayRate"
              label={t`Day Rate`}
              minValue={0}
              formatOptions={formatOptions}
            />
            <Number
              name="weekRate"
              label={t`Week Rate`}
              minValue={0}
              formatOptions={formatOptions}
            />
            <Number
              name="monthRate"
              label={t`Month Rate`}
              minValue={0}
              formatOptions={formatOptions}
            />
          </div>
        </CardContent>
        <CardFooter>
          <Submit
            isDisabled={
              !permissions.has(Permissions.Parts.Parts.Edit) ||
              !permissions.has(Permissions.Sales.RentalAgreements.Edit)
            }
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
};

export default ItemRentalRateForm;
