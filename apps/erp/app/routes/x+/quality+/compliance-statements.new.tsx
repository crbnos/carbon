// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { validationError, validator } from "@carbon/form";
import { isUniqueViolation } from "@carbon/utils/errors";
import { redirect } from "@carbon/utils/redirect";
import {
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
  useNavigate
} from "react-router";
import { complianceStatementValidator } from "~/modules/quality/quality.models";
import { upsertComplianceStatement } from "~/modules/quality/quality.service";
import ComplianceStatementForm from "~/modules/quality/ui/ComplianceStatements/ComplianceStatementForm";
import { getDatabaseClient } from "~/services/database.server";
import { getParams, path, requestReferrer } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, {
    "quality.complianceStatements": "Create"
  });

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(request, {
    "quality.complianceStatements": "Create"
  });

  const formData = await request.formData();
  const validation = await validator(complianceStatementValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  // biome-ignore lint/correctness/noUnusedVariables: suppressed due to migration
  const { id, ...d } = validation.data;

  const insertStatement = await upsertComplianceStatement(getDatabaseClient(), {
    ...d,
    companyId,
    userId
  });
  if (insertStatement.error && isUniqueViolation(insertStatement.error)) {
    return validationError({
      fieldErrors: {
        name: "A compliance statement with this name already exists"
      }
    });
  }
  if (insertStatement.error) {
    throw redirect(
      requestReferrer(request) ??
        `${path.to.complianceStatements}?${getParams(request)}`,
      await flash(
        request,
        error(insertStatement.error, "Failed to insert compliance statement")
      )
    );
  }

  throw redirect(
    `${path.to.complianceStatements}?${getParams(request)}`,
    await flash(request, success("Compliance statement created"))
  );
}

export default function NewComplianceStatementRoute() {
  const navigate = useNavigate();
  const initialValues = {
    name: "",
    content: "",
    appliesToAllCustomers: false,
    active: true,
    customerIds: [],
    itemIds: []
  };

  return (
    <ComplianceStatementForm
      initialValues={initialValues}
      onClose={() => navigate(-1)}
    />
  );
}
