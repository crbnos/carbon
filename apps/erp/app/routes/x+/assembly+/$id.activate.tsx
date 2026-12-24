// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { activateAssemblyInstructionVersion } from "~/modules/production/production.service";
import { getDatabaseClient } from "~/services/database.server";
import { path, requestReferrer } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Production.Assemblies.Edit
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const update = await activateAssemblyInstructionVersion(client, {
    id,
    companyId,
    userId,
    db: getDatabaseClient()
  });

  if (update.error) {
    throw redirect(
      requestReferrer(request) ?? path.to.assemblyInstruction(id),
      await flash(
        request,
        error(update.error, "Failed to make assembly instruction active")
      )
    );
  }

  throw redirect(
    requestReferrer(request) ?? path.to.assemblyInstruction(id),
    await flash(request, success("Made assembly instruction active"))
  );
}
