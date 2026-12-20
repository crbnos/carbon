// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { deleteAssemblyInstructionStepSlide } from "~/modules/production/production.service";

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Production.Assemblies.Full
  );

  const { slideId } = params;
  if (!slideId) throw new Error("slideId is not found");

  const deleteSlide = await deleteAssemblyInstructionStepSlide(client, slideId);
  if (deleteSlide.error) {
    return data(
      { success: false },
      await flash(request, error(deleteSlide.error, "Failed to delete slide"))
    );
  }

  return { success: true };
}
