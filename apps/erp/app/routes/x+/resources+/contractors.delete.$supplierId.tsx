// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { deleteContractor } from "~/modules/resources/resources.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Resources.Abilities.View
  );

  const { supplierId } = params;
  if (!supplierId) throw notFound("supplierId not found");

  const contractor = await api.resources.getContractor({
    contractorId: supplierId
  });
  if (contractor.error) {
    throw redirect(
      path.to.contractors,
      await flash(request, error(contractor.error, "Failed to get contractor"))
    );
  }

  return {
    contractor: contractor.data
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Resources.Abilities.Full
  );

  const { supplierId } = params;
  if (!supplierId) {
    throw redirect(
      path.to.contractors,
      await flash(request, error(null, "Failed to get contractor id"))
    );
  }

  const { error: deleteContractorError } = await deleteContractor(
    client,
    supplierId
  );
  if (deleteContractorError) {
    throw redirect(
      path.to.contractors,
      await flash(
        request,
        error(deleteContractorError, "Failed to delete contractor")
      )
    );
  }

  throw redirect(
    path.to.contractors,
    await flash(request, success("Successfully deleted contractor"))
  );
}

export default function DeleteContractorRoute() {
  const { t } = useLingui();
  const { contractor } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.contractors);

  if (!contractor.supplierContactId)
    throw notFound("supplierContactId not found");

  const name = contractor.fullName ?? contractor.email ?? "Unknown";

  return (
    <ConfirmDelete
      action={path.to.deleteContractor(contractor.supplierContactId)}
      name={name}
      text={t`Are you sure you want to delete the contractor: ${name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
