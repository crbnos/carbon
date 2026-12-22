// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { Card, CardContent, CardHeader, CardTitle } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { Trans } from "@lingui/react/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import RichText from "~/components/RichText";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.People.Employees.View);

  const { personId } = params;
  if (!personId) throw new Error("Could not find personId");

  const notes = await api.shared.getNotes({ documentId: personId });
  if (notes.error) {
    throw redirect(
      path.to.people,
      await flash(request, error(notes.error, "Failed to load notes"))
    );
  }

  return {
    notes: notes.data
  };
}

export default function PersonNotesRoute() {
  const { notes } = useLoaderData<typeof loader>();
  const { personId } = useParams();

  if (!personId) throw new Error("personId not found");

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Trans>Notes</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <RichText documentId={personId} notes={notes} />
      </CardContent>
    </Card>
  );
}
