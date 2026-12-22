// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { duplicateJobOperationStep } from "~/modules/production/production.service";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Production.Jobs.Create
  );

  const { id } = params;
  if (!id) {
    throw new Error("id not found");
  }

  const duplicate = await duplicateJobOperationStep(client, {
    id,
    companyId,
    createdBy: userId
  });
  if (duplicate.error) {
    return data(
      { id: null },
      await flash(
        request,
        error(duplicate.error, "Failed to duplicate job operation step")
      )
    );
  }

  return { id: duplicate.data?.id ?? null };
}
