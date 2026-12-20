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
import { useParams } from "react-router";
import type { z } from "zod";
import {
  CustomFormFields,
  DatePicker,
  Employee,
  Hidden,
  Location,
  SequenceOrCustomId,
  Submit,
  Suppliers
} from "~/components/Form";
import { usePermissions, useRouteData } from "~/hooks";
import {
  isRfqLocked,
  purchasingRfqValidator
} from "~/modules/purchasing/purchasing.models";
import type { PurchasingRFQ } from "~/modules/purchasing/types";
import { path } from "~/utils/path";

type PurchasingRFQFormValues = z.infer<typeof purchasingRfqValidator>;

type PurchasingRFQFormProps = {
  initialValues: PurchasingRFQFormValues;
};

const PurchasingRFQForm = ({ initialValues }: PurchasingRFQFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const { rfqId } = useParams();
  const routeData = useRouteData<{
    rfqSummary: PurchasingRFQ;
  }>(path.to.purchasingRfq(rfqId!));
  const isEditing = initialValues.id !== undefined;
  const isLocked = isRfqLocked(routeData?.rfqSummary?.status);

  return (
    <Card>
      <ValidatedForm
        method="post"
        validator={purchasingRfqValidator}
        defaultValues={initialValues}
        isDisabled={isEditing && isLocked}
      >
        <CardHeader>
          <CardTitle aria-level={isEditing ? undefined : 1}>
            {isEditing ? "Purchasing RFQ" : "New Purchasing RFQ"}
          </CardTitle>
          {!isEditing && (
            <CardDescription>
              A purchasing request for quote (RFQ) is sent to suppliers to
              request pricing on a set of items and quantities.
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          {isEditing && <Hidden name="rfqId" />}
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
                  name="rfqId"
                  label={t`RFQ ID`}
                  table="purchasingRfq"
                />
              )}
              <Suppliers
                autoFocus={!isEditing}
                name="supplierIds"
                label={t`Suppliers`}
                termId="purchasing-rfq-suppliers"
              />
              <DatePicker name="rfqDate" label={t`RFQ Date`} />
              <DatePicker
                name="expirationDate"
                label={t`Due Date`}
                termId="purchasing-rfq-due-date"
              />
              <Location name="locationId" label={t`Receiving Location`} />
              <Employee
                name="employeeId"
                label={t`Buyer`}
                termId="purchasing-rfq-buyer"
                isOptional
              />
              <CustomFormFields table="purchasingRfq" />
            </div>
          </VStack>
        </CardContent>
        <CardFooter sticky={!isEditing}>
          <Submit
            isDisabled={
              isLocked ||
              (isEditing
                ? !permissions.has(Permissions.Purchasing.Rfqs.Edit)
                : !permissions.has(Permissions.Purchasing.Rfqs.Create))
            }
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
};

export default PurchasingRFQForm;
