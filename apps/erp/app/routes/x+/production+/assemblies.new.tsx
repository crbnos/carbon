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
import { assemblyInstructionFromItemValidator } from "~/modules/production/production.models";
import AssemblyInstructionForm from "~/modules/production/ui/Assemblies/AssemblyInstructionForm";
import { path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Production.Assemblies.Create);

  const url = new URL(request.url);

  return {
    initialValues: {
      itemId: url.searchParams.get("itemId") ?? ""
    }
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(assemblyInstructionFromItemValidator).request(
    args
  );
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.production.createAssemblyInstruction({
    itemId: input.data.itemId,
    modelUploadId: input.data.modelUploadId
  });
  // A model-backed instruction generates its steps on open: the explorer
  // sees ?autogen=1 and submits Generate once. A refusal stays on the form.
  const url = new URL(args.request.url);
  return respond(args.request, result).redirect(
    result.data
      ? `${path.to.assemblyInstruction(result.data.id)}${result.data.autogen ? "?autogen=1" : ""}`
      : `${url.pathname}${url.search}`,
    { message: "Assembly instruction created" }
  );
}

export default function NewAssemblyInstructionRoute() {
  const { initialValues } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.assemblyInstructions);

  return (
    <AssemblyInstructionForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
