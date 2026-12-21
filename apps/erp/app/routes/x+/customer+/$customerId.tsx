// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { cn, RecordOutlet } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { usePermissions } from "~/hooks";
import { CustomerHeader, CustomerSidebar } from "~/modules/sales/ui/Customer";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Customers`, to: path.to.customers },
    (data) => data?.customer?.name
  )
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.customer?.name, "Customer");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Sales.Customers.View);

  const { customerId } = params;
  if (!customerId) throw new Error("Could not find customerId");

  const [customer, contacts, locations, tags, customerTax] = await Promise.all([
    api.sales.getCustomer({ customerId }),
    api.sales.getCustomerContacts({ customerId }),
    api.sales.getCustomerLocations({ customerId }),
    api.shared.getTagsList({ table: "customer" }),
    api.sales.getCustomerTax({ customerId })
  ]);

  if (customer.error) {
    throw redirect(
      path.to.customers,
      await flash(
        request,
        error(customer.error, "Failed to load customer summary")
      )
    );
  }

  return {
    customer: customer.data,
    contacts: contacts.data ?? [],
    locations: locations.data ?? [],
    tags: tags.data ?? [],
    customerTax: customerTax.data
  };
}

export default function CustomerRoute() {
  const permissions = usePermissions();
  const isEmployee = permissions.is("employee");
  return (
    <>
      <CustomerHeader />
      <div
        className={cn(
          "grid grid-cols-1 h-full w-full gap-4 max-md:h-auto max-md:gap-0",
          {
            "md:grid-cols-[1fr_4fr]": isEmployee
          }
        )}
      >
        {isEmployee && <CustomerSidebar />}
        <RecordOutlet />
      </div>
    </>
  );
}
