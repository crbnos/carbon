// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import {
  deleteSuggestion,
  getSuggestion
} from "~/modules/resources/resources.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Resources.Suggestions.Full
  );
  const { suggestionId } = params;
  if (!suggestionId) throw notFound("suggestionId was not found");

  const suggestion = await getSuggestion(client, suggestionId);

  if (suggestion.error) {
    throw redirect(
      path.to.suggestions,
      await flash(request, error(suggestion.error, "Failed to get suggestion"))
    );
  }

  return {
    suggestion: suggestion.data
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client } = await authorize(
    request,
    Permissions.Resources.Suggestions.Full
  );

  const { suggestionId } = params;
  if (!suggestionId) throw notFound("suggestionId was not found");

  const result = await deleteSuggestion(client, suggestionId);

  if (result.error) {
    throw redirect(
      path.to.suggestions,
      await flash(request, error(result.error, "Failed to delete suggestion"))
    );
  }

  throw redirect(path.to.suggestions);
}

export default function DeleteSuggestionRoute() {
  const { suggestion } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.suggestions);
  const { suggestionId } = useParams();

  const { t } = useLingui();
  return (
    <ConfirmDelete
      action={path.to.deleteSuggestion(suggestionId!)}
      name={`Suggestion: ${suggestion.suggestion?.slice(0, 50)}...`}
      text={t`Are you sure you want to delete this suggestion? This action cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
