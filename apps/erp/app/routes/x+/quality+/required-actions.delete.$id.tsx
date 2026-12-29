// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { deleteRequiredAction } from "~/modules/quality/quality.service";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { id } = params;
  if (!id) throw new Error("Required action ID is required");

  const { client } = await authorize(
    request,
    Permissions.Quality.ActionTypes.Full
  );

  const deleteResult = await deleteRequiredAction(client, id);

  if (deleteResult.error) {
    return redirect(
      path.to.requiredActions,
      await flash(
        request,
        error(deleteResult.error, "Failed to delete required action")
      )
    );
  }

  return redirect(
    path.to.requiredActions,
    await flash(request, success("Required action deleted successfully"))
  );
}
