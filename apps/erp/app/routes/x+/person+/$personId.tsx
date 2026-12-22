// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { accountProfileValidator } from "@carbon/account";
import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { RecordOutlet } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction
} from "react-router";
import { data, useLoaderData } from "react-router";
import { PersonPreview, PersonSidebar } from "~/modules/people/ui/Person";
import {
  getAllAttributeCategories,
  scimOwnedChangeRefusal,
  updatePublicAccount
} from "~/modules/users/users.service";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`People`, to: path.to.people },
    (data) => data?.employeeSummary?.name
  )
  // Required for Recently Viewed: the recorder only captures a match whose
  // handle has BOTH a detail breadcrumb and a module (mirrors every other detail
  // route, e.g. tool+/$itemId.tsx). Without it, viewing a person never records.
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.employeeSummary?.name, "Person");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.People.Employees.View
  );

  const { personId } = params;
  if (!personId) throw new Error("Could not find personId");

  const [employeeSummary, attributeCategories, companySettings] =
    await Promise.all([
      api.people.getEmployeeSummary({ employeeId: personId }),
      getAllAttributeCategories(client, personId, companyId),
      api.settings.getCompanySettings({})
    ]);

  if (employeeSummary.error) {
    throw redirect(
      path.to.people,
      await flash(
        request,
        error(employeeSummary.error, "Failed to load employee summary")
      )
    );
  }

  return {
    employeeSummary: employeeSummary.data,
    attributeCategories: attributeCategories.data ?? [],
    timeCardEnabled: companySettings.data?.timeCardEnabled ?? false
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.People.Employees.Edit
  );
  const { personId } = params;
  if (!personId) throw new Error("No person ID provided");

  const validation = await validator(accountProfileValidator).validate(
    await request.formData()
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { firstName, lastName, about, phone } = validation.data;

  const scimRefusal = await scimOwnedChangeRefusal(
    getCarbonServiceRole(),
    companyId,
    personId,
    { firstName, lastName }
  );
  if (scimRefusal) {
    return data({}, await flash(request, error(null, scimRefusal)));
  }

  const updateAccount = await updatePublicAccount(client, {
    id: personId,
    firstName,
    lastName,
    about,
    phone
  });
  if (updateAccount.error)
    return data(
      {},
      await flash(
        request,
        error(updateAccount.error, "Failed to update profile")
      )
    );

  return data({}, await flash(request, success("Updated profile")));
}

export default function PersonRoute() {
  const { attributeCategories, timeCardEnabled } =
    useLoaderData<typeof loader>();

  return (
    <>
      <PersonPreview />
      <div className="grid grid-cols-1 md:grid-cols-[1fr_4fr] h-full w-full gap-4 max-md:h-auto max-md:gap-0">
        <PersonSidebar
          attributeCategories={attributeCategories}
          timeCardEnabled={timeCardEnabled}
        />
        <RecordOutlet />
      </div>
    </>
  );
}
