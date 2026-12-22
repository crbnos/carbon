// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { abilityValidator } from "~/modules/resources/resources.models";
import { getProcessesWithoutAbility } from "~/modules/resources/resources.service";
import { AbilityForm } from "~/modules/resources/ui";
import { path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Resources.Abilities.Create
  );
  const processes = await getProcessesWithoutAbility(client, companyId);

  return {
    processes: (processes.data ?? []).map((p) => ({
      value: p.id,
      label: p.name
    }))
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(abilityValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.resources.createAbility(input.data);
  return respond(args.request, result).redirect(path.to.abilities, {
    message: "Created ability"
  });
}

export default function NewAbilityRoute() {
  const { processes } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.abilities);

  const initialValues = {
    processId: "",
    recertifyEveryDays: undefined as number | undefined
  };

  return (
    <AbilityForm
      open={dialog.open}
      onClose={dialog.close}
      initialValues={initialValues}
      processes={processes}
    />
  );
}
