// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import { getLocalTimeZone, now, toCalendarDate } from "@internationalized/date";
import { msg } from "@lingui/core/macro";
import type { ActionFunctionArgs } from "react-router";
import { NewRecordPage } from "~/components/NewRecordPage";
import { useUrlParams, useUser } from "~/hooks";
import { quoteValidator } from "~/modules/sales/sales.models";
import { insertQuote } from "~/modules/sales/sales.service";
import type { QuotationStatusType } from "~/modules/sales/types";
import { QuoteForm } from "~/modules/sales/ui/Quotes";
import { requireCompanyRecord } from "~/modules/shared/shared.service";
import { setCustomFields } from "~/utils/form";
import type { Handle } from "~/utils/handle";
import { newRecordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const meta = newRecordMeta("Quote");

export const handle: Handle = {
  breadcrumb: msg`Quotes`,
  to: path.to.quotes
};

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, companyGroupId, userId } = await authorize(
    request,
    Permissions.Sales.Quotes.Create,
    { bypassRls: true }
  );

  const formData = await request.formData();
  const validation = await validator(quoteValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id: _id, ...data } = validation.data;

  // `client` is the service role (bypassRls): insertQuote copies the customer's
  // payment and shipping terms, so the customer must belong to this company —
  // and every contact/location id must hang off that customer, in this company.
  const customerId = data.customerId;
  await Promise.all([
    requireCompanyRecord(client, "customer", companyId, { id: customerId }),
    requireCompanyRecord(client, "location", companyId, {
      id: data.locationId
    }),
    data.customerContactId
      ? requireCompanyRecord(client, "customerContact", companyId, {
          id: data.customerContactId,
          customerId
        })
      : null,
    data.customerEngineeringContactId
      ? requireCompanyRecord(client, "customerContact", companyId, {
          id: data.customerEngineeringContactId,
          customerId
        })
      : null,
    data.customerLocationId
      ? requireCompanyRecord(client, "customerLocation", companyId, {
          id: data.customerLocationId,
          customerId
        })
      : null,
    data.salesPersonId
      ? requireCompanyRecord(client, "employee", companyId, {
          id: data.salesPersonId
        })
      : null,
    data.estimatorId
      ? requireCompanyRecord(client, "employee", companyId, {
          id: data.estimatorId
        })
      : null
  ]);

  const result = await insertQuote(client, {
    ...data,
    quoteId: data.quoteId || undefined,
    companyId,
    companyGroupId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });

  if (result.error || !result.data) {
    throw redirect(
      path.to.quotes,
      await flash(request, error(result.error, "Failed to insert quote"))
    );
  }

  throw redirect(path.to.quote(result.data.id));
}

export default function QuoteNewRoute() {
  const { id: userId, defaults } = useUser();
  const [params] = useUrlParams();
  const customerId = params.get("customerId");
  const initialValues = {
    customerContactId: "",
    customerId: customerId ?? "",
    customerReference: "",
    expirationDate: toCalendarDate(
      now(getLocalTimeZone()).add({ days: 30 })
    ).toString(),
    dueDate: "",
    locationId: defaults?.locationId ?? "",
    quoteId: undefined,
    status: "Draft" as QuotationStatusType,
    salesPersonId: userId,
    currencyCode: undefined,
    exchangeRate: undefined,
    exchangeRateUpdatedAt: ""
  };

  return (
    <NewRecordPage>
      <QuoteForm initialValues={initialValues} />
    </NewRecordPage>
  );
}
