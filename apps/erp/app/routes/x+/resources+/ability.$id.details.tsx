// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { useParams } from "react-router";
import { useRouteData } from "~/hooks";
import { abilityRecertifyValidator } from "~/modules/resources/resources.models";
import { updateAbility } from "~/modules/resources/resources.service";
import type { Ability } from "~/modules/resources/types";
import { AbilityForm } from "~/modules/resources/ui";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client } = await authorize(
    request,
    Permissions.Resources.Abilities.Edit
  );

  const { id } = params;
  if (!id) throw notFound("Invalid ability id");

  const formData = await request.formData();
  const validation = await validator(abilityRecertifyValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { recertifyEveryDays } = validation.data;

  const update = await updateAbility(client, id, {
    recertifyEveryDays: recertifyEveryDays ?? null
  });
  if (update.error) {
    throw redirect(
      path.to.ability(id),
      await flash(request, error(update.error, "Failed to update ability"))
    );
  }

  throw redirect(
    path.to.ability(id),
    await flash(request, success("Updated ability"))
  );
}

export default function AbilityDetailsRoute() {
  const { id } = useParams();
  if (!id) throw new Error("Invalid ability id");

  const dialog = useRouteDialog(path.to.ability(id));
  const routeData = useRouteData<{ ability: Ability }>(path.to.ability(id));
  const ability = routeData?.ability;

  const initialValues = {
    id: ability?.id,
    name: ability?.name ?? "",
    recertifyEveryDays: ability?.recertifyEveryDays ?? undefined
  };

  return (
    <AbilityForm
      key={initialValues.id}
      open={dialog.open}
      onClose={dialog.close}
      initialValues={initialValues}
    />
  );
}
