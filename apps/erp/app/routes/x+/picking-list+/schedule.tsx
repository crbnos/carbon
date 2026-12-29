// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { RecordOutlet, useLocalStorage, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { useCallback, useMemo, useState } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import type {
  PickingDisplaySettings,
  PickingScheduleItem
} from "~/modules/inventory/ui/PickingLists";
import {
  defaultPickingDisplaySettings,
  PickingKanban,
  PickingListsHeader
} from "~/modules/inventory/ui/PickingLists";
import { getUserDefaults } from "~/modules/users/users.service";
import { makeDurations } from "~/utils/duration";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Picking Lists`,
  to: path.to.pickingLists
};

const DISPLAY_SETTINGS_KEY = "picking-schedule-display-settings";

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, userId, api } = await authorize(
    request,
    Permissions.Inventory.PickingLists.View
  );

  const url = new URL(request.url);
  const searchParams = new URLSearchParams(url.search);
  const search = searchParams.get("search");

  let locationId = searchParams.get("location");

  if (!locationId) {
    const userDefaults = await getUserDefaults(client, userId, companyId);
    if (userDefaults.error) {
      throw redirect(
        path.to.pickingSchedule,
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
        path.to.authenticatedRoot,
        await flash(
          request,
          error(locations.error, "Failed to load any locations")
        )
      );
    }
    locationId = locations.data[0].id as string;
  }

  const pickingSchedule = await api.inventory.getPickingSchedule({
    locationId,
    companyId,
    search
  });

  // A schedule that could not be read is not an empty one.
  if (pickingSchedule.error) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(
        request,
        error(pickingSchedule.error, "Failed to load the picking schedule")
      )
    );
  }

  return {
    pickingSchedule: pickingSchedule.data ?? [],
    locationId
  };
}

export default function PickingScheduleRoute() {
  const { pickingSchedule, locationId } = useLoaderData<typeof loader>();

  const [displaySettings, setDisplaySettings] =
    useLocalStorage<PickingDisplaySettings>(
      DISPLAY_SETTINGS_KEY,
      defaultPickingDisplaySettings
    );

  const mergedDisplaySettings = useMemo(
    () => ({ ...defaultPickingDisplaySettings, ...displaySettings }),
    [displaySettings]
  );

  const data = useMemo<PickingScheduleItem[]>(
    () =>
      pickingSchedule.map((op) => ({
        ...op,
        duration: makeDurations({
          setupTime: op.setupTime ?? 0,
          setupUnit: op.setupUnit ?? undefined,
          laborTime: op.laborTime ?? 0,
          laborUnit: op.laborUnit ?? undefined,
          machineTime: op.machineTime ?? 0,
          machineUnit: op.machineUnit ?? undefined,
          operationQuantity: op.operationQuantity ?? 0
        }).duration
      })),
    [pickingSchedule]
  );

  const [picked, setSelectedIds] = useState<Set<string>>(new Set());
  // Only what is still on the board: an operation another user has since put
  // on a list must not be counted or submitted.
  const selectedIds = useMemo(() => {
    const onBoard = new Set(data.map((op) => op.jobOperationId));
    return new Set([...picked].filter((id) => onBoard.has(id)));
  }, [picked, data]);

  const toggleSelection = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  return (
    <VStack spacing={0} className="h-full">
      <PickingListsHeader
        locationId={locationId}
        displaySettings={mergedDisplaySettings}
        onDisplaySettingChange={(key, value) =>
          setDisplaySettings((prev) => ({
            ...defaultPickingDisplaySettings,
            ...prev,
            [key]: value
          }))
        }
        selectedJobOperationIds={Array.from(selectedIds)}
      />
      <PickingKanban
        data={data}
        displaySettings={mergedDisplaySettings}
        selectedIds={selectedIds}
        onToggle={toggleSelection}
      />
      <RecordOutlet />
    </VStack>
  );
}
