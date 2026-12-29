// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { Trans } from "@lingui/react/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { UserAttributesForm } from "~/modules/users/ui/UserAttributes";
import { getAttributeCategoryWithValues } from "~/modules/users/users.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.People.Employees.View
  );

  const { personId, categoryId } = params;
  if (!personId) throw new Error("Could not find personId");
  if (!categoryId) throw new Error("Could not find categoryId");

  const category = await getAttributeCategoryWithValues(
    client,
    categoryId,
    personId,
    companyId
  );

  if (category.error || !category.data) {
    throw redirect(
      path.to.person(personId),
      await flash(
        request,
        error(category.error, "Failed to load attribute category")
      )
    );
  }

  return {
    category: category.data
  };
}

export default function PersonAttributeCategoryRoute() {
  const { category } = useLoaderData<typeof loader>();

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {category.emoji ? <span>{category.emoji}</span> : null}{" "}
          {category.name}
        </CardTitle>
        <CardDescription>
          <Badge variant={category.public ? "default" : "secondary"}>
            {category.public ? <Trans>Public</Trans> : <Trans>Private</Trans>}
          </Badge>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <UserAttributesForm attributeCategory={category} />
      </CardContent>
    </Card>
  );
}
