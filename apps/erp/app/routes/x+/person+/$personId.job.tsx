// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { employeeJobValidator } from "~/modules/people/people.models";
import { PersonJob } from "~/modules/people/ui/Person";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api, client, companyId } = await authorize(
    request,
    Permissions.People.Employees.View
  );

  const { personId } = params;
  if (!personId) throw new Error("Could not find personId");

  // Project time adds fields to a job, shown only once the company uses it:
  // it has a labor category.
  const [job, laborCategories] = await Promise.all([
    api.people.getEmployeeJob({ employeeId: personId }),
    client
      .from("laborCategory")
      .select("id", { count: "exact", head: true })
      .eq("companyId", companyId)
  ]);
  if (job.error) {
    // notFound (PGRST116 through unwrap): the person has no job record in this company.
    const message =
      job.error.category === "notFound"
        ? "This person has no job record in this company"
        : `Failed to load job: ${job.error.message}`;
    throw redirect(
      path.to.people,
      await flash(request, error(job.error, message))
    );
  }

  return {
    job: job.data,
    usesProjectTime: (laborCategories.count ?? 0) > 0
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(employeeJobValidator).request(args, {
    params: ["personId"]
  });
  if ("invalid" in input) return input.invalid;
  const { personId } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.people.updatePersonJob({
    ...input.data,
    // A flag, shown or hidden (`employeeJobHiddenFields`), posts only when it is
    // on, so here a missing value is "off". (The validator keeps them optional
    // for API callers, where a missing value keeps the stored flag.)
    isOfficer: input.data.isOfficer ?? false,
    timesheetRequired: input.data.timesheetRequired ?? false,
    employeeId: personId,
    customFields: input.formData && setCustomFields(input.formData)
  });
  return respond(args.request, result).redirect(path.to.personJob(personId), {
    message: "Successfully updated job"
  });
}

export default function PersonJobRoute() {
  const { job, usesProjectTime } = useLoaderData<typeof loader>();
  const { personId } = useParams();

  const initialValues = {
    title: job.title ?? "",
    startDate: job.startDate ?? "",
    locationId: job.locationId ?? "",
    shiftId: job.shiftId ?? "",
    departmentId: job.departmentId ?? "",
    managerId: job.managerId ?? "",
    laborCategoryId: job.laborCategoryId ?? "",
    flsaStatus: job.flsaStatus ?? undefined,
    isOfficer: job.isOfficer ?? false,
    timesheetRequired: job.timesheetRequired ?? true,
    ...getCustomFields(job.customFields)
  };

  return (
    <PersonJob
      key={personId}
      initialValues={initialValues}
      usesProjectTime={usesProjectTime}
    />
  );
}
