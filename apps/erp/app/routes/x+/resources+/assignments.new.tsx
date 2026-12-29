// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { trainingAssignmentValidator } from "~/modules/resources/resources.models";
import type { TrainingListItem } from "~/modules/resources/types";
import { TrainingAssignmentForm } from "~/modules/resources/ui";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`New Assignment`,
  to: path.to.newTrainingAssignment
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Resources.Assignments.Create
  );

  const trainings = await api.resources.getTrainingsList({});

  if (trainings.error) {
    throw redirect(
      path.to.trainingAssignments,
      await flash(request, error(trainings.error, "Error loading trainings"))
    );
  }

  return {
    trainings: (trainings.data ?? []) as TrainingListItem[]
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(trainingAssignmentValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.resources.createTrainingAssignment(input.data);
  // The drawer posts through a fetcher, which toasts a refusal.
  if (result.error) return result;
  return respond(args.request, result).redirect(path.to.trainingAssignments, {
    message: "Assignment created successfully"
  });
}

export default function NewTrainingAssignmentRoute() {
  const { trainings } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.trainingAssignments);

  const initialValues = {
    id: undefined,
    isExternal: false,
    trainingId: "",
    name: "",
    groupIds: [] as string[]
  };

  return (
    <TrainingAssignmentForm
      initialValues={initialValues}
      trainings={trainings}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
