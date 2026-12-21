// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { useRouteData } from "~/hooks";
import { itemPlanningValidator } from "~/modules/items/items.models";
import { ItemPlanningForm } from "~/modules/items/ui/Item";
import { ItemPlanningChart } from "~/modules/items/ui/Item/ItemPlanningChart";
import { getUserDefaults } from "~/modules/users/users.service";
import type { ListItem } from "~/types";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, userId, api } = await authorize(
    request,
    Permissions.Parts.Consumables.View
  );

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const url = new URL(request.url);
  const searchParams = new URLSearchParams(url.search);
  let locationId = searchParams.get("location");

  if (!locationId) {
    const userDefaults = await getUserDefaults(client, userId, companyId);
    if (userDefaults.error) {
      throw redirect(
        path.to.consumable(itemId),
        await flash(
          request,
          error(userDefaults.error, "Failed to load default location")
        )
      );
    }

    locationId = userDefaults.data?.locationId ?? null;
  }

  if (!locationId) {
    const locations = await api.resources.getLocationsList({});
    if (locations.error || !locations.data?.length) {
      throw redirect(
        path.to.consumable(itemId),
        await flash(
          request,
          error(locations.error, "Failed to load any locations")
        )
      );
    }
    locationId = locations.data?.[0].id as string;
  }

  const consumablePlanning = await api.items.getItemPlanning({
    itemId,
    locationId
  });

  if (consumablePlanning.error || !consumablePlanning.data) {
    throw redirect(
      path.to.consumable(itemId),
      await flash(
        request,
        error(consumablePlanning.error, "Failed to load consumable planning")
      )
    );
  }

  const { locationPlanningTimeFenceDays, ...planning } =
    consumablePlanning.data;
  return {
    consumablePlanning: planning,
    // the placeholder of the item's empty fence; a failed read shows none
    locationTimeFenceDays: locationPlanningTimeFenceDays ?? undefined,
    locationId
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(itemPlanningValidator).request(args, {
    params: ["itemId"]
  });
  if ("invalid" in input) return input.invalid;
  const { itemId } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.items.updateItemPlanning({
    ...input.data,
    // the form always posts the fence and the check: an emptied field inherits
    planningTimeFenceDays: input.data.planningTimeFenceDays ?? null,
    deliveryDateControl: input.data.deliveryDateControl ?? null,
    itemId,
    customFields: input.formData && setCustomFields(input.formData)
  });
  if (result.error?.category === "rule") {
    return validationError({
      fieldErrors: { responsibleEmployee: result.error.message }
    });
  }
  return respond(args.request, result).redirect(
    path.to.consumablePlanningLocation(itemId, input.data.locationId),
    {
      message: "Updated consumable planning",
      onError: path.to.consumable(itemId)
    }
  );
}

export default function ConsumablePlanningRoute() {
  const sharedConsumablesData = useRouteData<{
    locations: ListItem[];
  }>(path.to.consumableRoot);

  const { consumablePlanning, locationTimeFenceDays, locationId } =
    useLoaderData<typeof loader>();

  if (!sharedConsumablesData)
    throw new Error("Could not load shared consumables data");

  return (
    <VStack spacing={4} className="p-4">
      <ItemPlanningForm
        key={consumablePlanning.itemId}
        initialValues={{
          ...consumablePlanning,
          ...getCustomFields(consumablePlanning.customFields)
        }}
        locationTimeFenceDays={locationTimeFenceDays}
        locations={sharedConsumablesData.locations ?? []}
        type="Consumable"
      />
      <ItemPlanningChart
        itemId={consumablePlanning.itemId}
        locationId={locationId}
        safetyStock={
          consumablePlanning.reorderingPolicy === "Demand-Based Reorder"
            ? (consumablePlanning.demandAccumulationSafetyStock ?? 0)
            : undefined
        }
      />
    </VStack>
  );
}
