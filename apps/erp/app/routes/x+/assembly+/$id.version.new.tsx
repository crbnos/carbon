// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { assemblyInstructionVersionValidator } from "~/modules/production/production.models";
import { copyAssemblyInstructionAsVersion } from "~/modules/production/production.service";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Production.Assemblies.Create
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const validation = await validator(
    assemblyInstructionVersionValidator
  ).validate(await request.formData());

  if (validation.error) {
    return validationError(validation.error);
  }

  const copy = await copyAssemblyInstructionAsVersion(client, {
    copyFromId: validation.data.copyFromId,
    companyId,
    userId
  });

  if (copy.error || !copy.data?.id) {
    return data(
      {},
      await flash(
        request,
        error(copy.error, "Failed to create new assembly instruction version")
      )
    );
  }

  throw redirect(path.to.assemblyInstruction(copy.data.id));
}
