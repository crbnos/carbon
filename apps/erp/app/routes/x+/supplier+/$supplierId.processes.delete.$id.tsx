// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs } from "react-router";
import { useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { useRouteData } from "~/hooks";
import { deleteSupplierProcess } from "~/modules/purchasing/purchasing.service";
import type { SupplierProcess } from "~/modules/purchasing/types";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client } = await authorize(
    request,
    Permissions.Purchasing.Suppliers.Full
  );

  const { supplierId, id } = params;
  if (!supplierId) throw new Error("Could not find supplierId");
  if (!id) throw new Error("Could not find id");

  const update = await deleteSupplierProcess(client, id);

  if (update.error) {
    throw redirect(
      path.to.supplierProcesses(supplierId),
      await flash(
        request,
        error(update.error, "Failed to delete supplier process")
      )
    );
  }

  return redirect(path.to.supplierProcesses(supplierId));
}

export default function DeleteSupplierProcessRoute() {
  const dialog = useRouteDialog();
  const { supplierId, id } = useParams();
  if (!supplierId) throw new Error("Could not find supplier id");
  if (!id) throw new Error("Could not find id");
  const routeData = useRouteData<{ processes: SupplierProcess[] }>(
    path.to.supplierProcesses(supplierId)
  );

  const process = routeData?.processes.find((process) => process.id === id);
  if (!process) throw new Error("Could not find process");

  const { t } = useLingui();

  return (
    <ConfirmDelete
      action={`${path.to.deleteSupplierProcess(supplierId, id)}?processId=${
        process?.processId
      }`}
      isOpen={dialog.open}
      name={process.processName!}
      text={t`Are you sure you want to permanently delete the supplier process?`}
      onCancel={dialog.close}
    />
  );
}
