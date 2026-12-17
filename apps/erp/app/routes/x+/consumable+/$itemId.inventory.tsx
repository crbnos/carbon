// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { getStorageRulesDataForTarget } from "@carbon/ee/rules.server";
import { validationError, validator } from "@carbon/form";
import { VStack } from "@carbon/react";
import { pluckUnique } from "@carbon/utils/arrays";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { useStorageUnits } from "~/components/Form/StorageUnit";
import { useRouteData } from "~/hooks";
import { getTrackedEntityExpirations } from "~/modules/inventory/inventory.service";
import { InventoryDetails } from "~/modules/inventory/ui";
import RuleAssignmentsList from "~/modules/inventory/ui/StorageRules/RuleAssignmentsList";
import {
  pickMethodWithShelfLifeValidator,
  type shelfLifeModes
} from "~/modules/items/items.models";
import {
  upsertPickMethod,
  upsertPickMethodWithShelfLife
} from "~/modules/items/items.service";
import { getItemStorageUnitQuantities } from "~/modules/items/items.utils";
import type { Consumable, UnitOfMeasureListItem } from "~/modules/items/types";
import { PickMethodForm } from "~/modules/items/ui/Item";
import { getUserDefaults } from "~/modules/users/users.service";
import { getDatabaseClient } from "~/services/database.server";
import { useItems } from "~/stores/items";
import type { ListItem } from "~/types";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, userId, api } = await authorize(request, {
    "parts.consumables": "View"
  });

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const url = new URL(request.url);
  const searchParams = new URLSearchParams(url.search);
  let locationId = searchParams.get("location");

  // Three waits at most: what needs no location is read while the
  // default location is, and everything that needs it is read together.
  const [
    userDefaults,
    shelfLife,
    itemStorage,
    bomHasShelfLifeManagedInput,
    rulesData
  ] = await Promise.all([
    locationId ? null : getUserDefaults(client, userId, companyId),
    api.items.getItemShelfLife({ itemId }),
    api.items.getItemStorage({ itemId }).then(dataOrThrow),
    api.items.getBomHasShelfLifeManagedInput({ itemId }).then(dataOrThrow),
    getStorageRulesDataForTarget(client, {
      targetType: "item",
      targetId: itemId,
      companyId
    })
  ]);

  if (userDefaults) {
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

  let [consumableInventory, quantities, itemStorageUnitQuantities] =
    await Promise.all([
      api.items.getPickMethod({ itemId, locationId }),
      api.items.getItemQuantities({ itemId, locationId }),
      getItemStorageUnitQuantities(client, itemId, companyId, locationId)
    ]);

  if (consumableInventory.error || !consumableInventory.data) {
    const insertPickMethod = await upsertPickMethod(client, {
      itemId,
      companyId,
      locationId,
      customFields: {},
      createdBy: userId
    });

    if (insertPickMethod.error) {
      throw redirect(
        path.to.consumable(itemId),
        await flash(
          request,
          error(insertPickMethod.error, "Failed to insert consumable inventory")
        )
      );
    }

    consumableInventory = await api.items.getPickMethod({ itemId, locationId });
    if (consumableInventory.error || !consumableInventory.data) {
      throw redirect(
        path.to.consumable(itemId),
        await flash(
          request,
          error(
            consumableInventory.error,
            "Failed to load consumable inventory"
          )
        )
      );
    }
  }

  if (quantities.error) {
    throw redirect(
      path.to.items,
      await flash(
        request,
        error(quantities.error, "Failed to load consumable quantities")
      )
    );
  }

  if (itemStorageUnitQuantities.error || !itemStorageUnitQuantities.data) {
    throw redirect(
      path.to.items,
      await flash(
        request,
        error(
          itemStorageUnitQuantities.error,
          "Failed to load consumable quantities"
        )
      )
    );
  }

  const trackedEntityIds = pluckUnique(
    itemStorageUnitQuantities.data,
    (row) => row.trackedEntityId
  );

  const trackedEntityExpirations = await getTrackedEntityExpirations(
    client,
    trackedEntityIds
  );

  return {
    consumableInventory: consumableInventory.data,
    itemStorageUnitQuantities: itemStorageUnitQuantities.data,
    quantities: quantities.data,
    shelfLife: shelfLife.data,
    storageTypeId: itemStorage?.storageTypeId ?? null,
    bomHasShelfLifeManagedInput,
    trackedEntityExpirations,
    itemId,
    locationId,
    ruleAssignments: rulesData.assignments,
    ruleLibrary: rulesData.library
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(request, {
    "parts.consumables": "Edit"
  });

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const formData = await request.formData();
  const validation = await validator(pickMethodWithShelfLifeValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const {
    shelfLifeMode,
    shelfLifeDays,
    shelfLifeTriggerProcessId,
    shelfLifeTriggerTiming,
    shelfLifeCalculateFromBom,
    storageTypeId,
    ...pickMethodFields
  } = validation.data;

  try {
    await upsertPickMethodWithShelfLife(getDatabaseClient(), {
      itemId,
      locationId: pickMethodFields.locationId,
      defaultStorageUnitId: pickMethodFields.defaultStorageUnitId,
      sortMethod: pickMethodFields.sortMethod,
      customFields: setCustomFields(formData),
      companyId,
      userId,
      shelfLife: {
        mode: shelfLifeMode,
        days: shelfLifeDays,
        triggerProcessId: shelfLifeTriggerProcessId,
        triggerTiming: shelfLifeTriggerTiming,
        calculateFromBom: shelfLifeCalculateFromBom
      },
      storageTypeId: storageTypeId ?? null
    });
  } catch (err) {
    throw redirect(
      path.to.consumable(itemId),
      await flash(request, error(err, "Failed to update consumable inventory"))
    );
  }

  throw redirect(
    path.to.consumableInventoryLocation(itemId, pickMethodFields.locationId),
    await flash(request, success("Updated consumable inventory"))
  );
}

export default function ConsumableInventoryRoute() {
  const sharedConsumablesData = useRouteData<{
    locations: ListItem[];
    unitOfMeasures: UnitOfMeasureListItem[];
  }>(path.to.consumableRoot);

  const {
    consumableInventory,
    itemStorageUnitQuantities,
    quantities,
    shelfLife,
    storageTypeId,
    bomHasShelfLifeManagedInput,
    trackedEntityExpirations,
    itemId,
    ruleAssignments,
    ruleLibrary
  } = useLoaderData<typeof loader>();

  const consumableData = useRouteData<{
    consumableSummary: Consumable;
  }>(path.to.consumable(itemId));
  if (!consumableData) throw new Error("Could not find consumable data");
  const itemUnitOfMeasureCode =
    consumableData?.consumableSummary?.unitOfMeasureCode;

  const initialValues = {
    ...consumableInventory,
    defaultStorageUnitId: consumableInventory.defaultStorageUnitId ?? undefined,
    shelfLifeMode: shelfLife?.mode as
      | (typeof shelfLifeModes)[number]
      | undefined,
    shelfLifeDays: shelfLife?.days ?? undefined,
    shelfLifeTriggerProcessId: shelfLife?.triggerProcessId ?? undefined,
    shelfLifeTriggerTiming: shelfLife?.triggerTiming ?? undefined,
    shelfLifeCalculateFromBom: shelfLife?.calculateFromBom ?? false,
    storageTypeId: storageTypeId ?? undefined,
    ...getCustomFields(consumableInventory.customFields ?? {})
  };

  const storageUnits = useStorageUnits(consumableInventory?.locationId);

  const [items] = useItems();
  const item = items.find((i) => i.id === itemId);
  const itemTrackingType = item?.itemTrackingType;
  const replenishmentSystem = item?.replenishmentSystem ?? null;

  return (
    <VStack spacing={4} className="p-4">
      <PickMethodForm
        key={`${initialValues.itemId}-${itemTrackingType ?? "Inventory"}`}
        initialValues={initialValues}
        locations={sharedConsumablesData?.locations ?? []}
        storageUnits={storageUnits.options}
        type="Part"
        itemTrackingType={itemTrackingType ?? "Inventory"}
        replenishmentSystem={replenishmentSystem}
        bomHasShelfLifeManagedInput={bomHasShelfLifeManagedInput}
      />
      <InventoryDetails
        itemStorageUnitQuantities={itemStorageUnitQuantities}
        itemUnitOfMeasureCode={itemUnitOfMeasureCode ?? "EA"}
        itemTrackingType={itemTrackingType ?? "Inventory"}
        itemShelfLife={shelfLife ?? null}
        trackedEntityExpirations={trackedEntityExpirations}
        pickMethod={initialValues}
        quantities={quantities}
        storageUnits={storageUnits.options}
      />
      <RuleAssignmentsList
        targetType="item"
        targetId={itemId}
        assignments={ruleAssignments as never}
        library={ruleLibrary as never}
      />
    </VStack>
  );
}
