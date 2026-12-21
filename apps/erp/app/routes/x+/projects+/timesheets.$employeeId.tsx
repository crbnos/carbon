// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import {
  type ActionFunctionArgs,
  data,
  type LoaderFunctionArgs,
  useLoaderData
} from "react-router";
import { timesheetCellValidator } from "~/modules/projects/projects.models";
import TimesheetGrid from "~/modules/projects/ui/Timesheet/TimesheetGrid";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Timesheet`,
  to: path.to.projectTimesheetApprovals
};

export async function loader({ request, params }: LoaderFunctionArgs) {
  // Another employee's week is changed from Approvals: the same page
  // `saveTimesheetEntry` and RLS on `timesheetEntry` ask for.
  const { api, userId } = await authorize(
    request,
    Permissions.Projects.Approvals.Edit
  );
  const { employeeId } = params;
  if (!employeeId) throw new Error("Could not find employeeId");
  // Your own week is My Time, where you certify it.
  if (employeeId === userId) throw redirect(path.to.timesheet);

  const url = new URL(request.url);
  const weekOffset = Number.parseInt(url.searchParams.get("week") ?? "0", 10);
  const {
    week,
    isDcaa,
    today,
    settings,
    revisedEntryIds,
    employeeName,
    absenceDays
  } = dataOrThrow(
    await api.projects.getTimesheetApprovalView({
      employeeId,
      weekOffset: Number.isFinite(weekOffset) ? weekOffset : 0
    })
  );

  const controls = isDcaa
    ? {
        today,
        windowDays: settings?.timesheetEntryWindowDays ?? 0,
        revisedEntryIds,
        // Only the employee certifies and reviews.
        certificationText: null,
        pendingReview: []
      }
    : null;

  return {
    ...week,
    controls,
    employee: {
      id: employeeId,
      name: employeeName ?? "",
      absenceDays
    }
  };
}

/**
 * Saves one cell of the employee's week as an approver
 * (`saveTimesheetEntry`, which checks who may change the week). The server
 * function needs a reason, sets the entry to Pending Employee Review, and
 * refuses a new entry on a day with no recorded absence. Answers `{ error }`,
 * which the grid reads. A budget overrun comes back as `warning` and never
 * refuses the entry.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { employeeId } = params;
  if (!employeeId) throw new Error("Could not find employeeId");

  const validation = await validator(timesheetCellValidator).validate(
    await request.formData()
  );
  if (validation.error) {
    const message =
      Object.values(validation.error.fieldErrors)[0] ?? "The hours are invalid";
    return data({ error: { message } }, { status: 400 });
  }

  const { api } = await authorize(request);
  const result = await api.projects.saveTimesheetEntry({
    ...validation.data,
    employeeId
  });
  if (result.error) {
    return data(
      { error: { message: result.error.message } },
      { status: result.error.category === "forbidden" ? 403 : 400 }
    );
  }

  const { warning, ...saved } = result.data;
  return data({ error: null, data: saved, warning });
}

export default function EmployeeTimesheetRoute() {
  const data = useLoaderData<typeof loader>();
  return <TimesheetGrid {...data} />;
}
