// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useNavigate, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Accounting.TaxCodes.View
  );
  const { taxCodeId } = params;
  if (!taxCodeId) throw notFound("taxCodeId not found");

  const taxCode = await api.accounting.getTaxCode({ taxCodeId });
  if (taxCode.error) {
    throw redirect(
      `${path.to.taxCodes}?${getParams(request)}`,
      await flash(request, error(taxCode.error, "Failed to get tax code"))
    );
  }

  return { taxCode: taxCode.data };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator().request(args, { params: ["taxCodeId"] });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.accounting.deleteTaxCode({
    taxCodeId: input.params.taxCodeId
  });
  return respond(args.request, result).redirect(
    `${path.to.taxCodes}?${getParams(args.request)}`,
    { message: "Retired tax code" }
  );
}

export default function DeleteTaxCodeRoute() {
  const { t } = useLingui();
  const { taxCodeId } = useParams();
  const { taxCode } = useLoaderData<typeof loader>();
  const navigate = useNavigate();

  if (!taxCodeId || !taxCode) return null;

  const onCancel = () => navigate(path.to.taxCodes);

  return (
    <ConfirmDelete
      action={path.to.deleteTaxCode(taxCodeId)}
      name={taxCode.name}
      title={t`Retire ${taxCode.name}`}
      deleteText={t`Retire`}
      text={t`Retire the tax code ${taxCode.name}? It can no longer be chosen on new lines. Lines that already use it keep it. A code still assigned to a customer, a supplier or a ship-to location cannot be retired.`}
      onCancel={onCancel}
    />
  );
}
