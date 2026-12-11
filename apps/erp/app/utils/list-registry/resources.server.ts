// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import { maintenanceDispatchStatuses } from "~/modules/resources/resources.models";
import {
  ABILITIES_PAGING,
  CONTRACTORS_PAGING,
  FAILURE_MODES_PAGING,
  getAbilities,
  getContractors,
  getFailureModes,
  getLocations,
  getLocationsList,
  getMaintenanceDispatches,
  getMaintenanceDispatchesByLocation,
  getMaintenanceSchedulesByLocation,
  getProcesses,
  getSuggestions,
  getTrainings,
  getWorkCenters,
  LOCATIONS_PAGING,
  MAINTENANCE_DISPATCHES_PAGING,
  MAINTENANCE_SCHEDULES_PAGING,
  PROCESSES_PAGING,
  SUGGESTIONS_PAGING,
  TRAININGS_PAGING,
  WORK_CENTERS_PAGING
} from "~/modules/resources/resources.service";
import type {
  MaintenanceDispatch,
  MaintenanceDispatchByLocation
} from "~/modules/resources/types";
import type { ListDefinition, ListQueryResult } from "./index.server";
import { searchList } from "./index.server";

/**
 * The location a maintenance list shows: `?location=`, else the company's
 * first location. Null when the company has no location.
 */
export async function resolveMaintenanceLocationId(
  client: SupabaseClient<Database>,
  companyId: string,
  params: URLSearchParams
) {
  const locationId = params.get("location");
  if (locationId) return locationId;
  const locations = await getLocationsList(client, companyId);
  return locations.data?.[0]?.id ?? null;
}

export const abilitiesList = searchList({
  key: "abilities",
  gate: { "resources.abilities": "View" },
  paging: ABILITIES_PAGING,
  service: getAbilities
});

export const failureModesList = searchList({
  key: "failure-modes",
  gate: { "resources.failureModes": "View" },
  paging: FAILURE_MODES_PAGING,
  service: getFailureModes
});

export const locationsList = searchList({
  key: "locations",
  gate: { "resources.locations": "View" },
  paging: LOCATIONS_PAGING,
  service: getLocations
});

export const maintenanceDispatchesList = {
  key: "maintenance-dispatches",
  gate: { "resources.dispatches": "View" },
  ...MAINTENANCE_DISPATCHES_PAGING,
  query: async (
    client,
    companyId,
    { params, limit, cursor, exactCount, sorts, filters }
  ): Promise<
    ListQueryResult<MaintenanceDispatch | MaintenanceDispatchByLocation>
  > => {
    const args = {
      search: params.get("search"),
      // An unknown status filters nothing, as before it was applied.
      status: maintenanceDispatchStatuses.find(
        (status) => status === params.get("status")
      ),
      limit,
      cursor,
      exactCount,
      sorts,
      filters
    };
    // `?location=all`: every location, as the dashboard counts them.
    if (params.get("location") === "all") {
      return getMaintenanceDispatches(client, companyId, args);
    }
    const locationId = await resolveMaintenanceLocationId(
      client,
      companyId,
      params
    );
    if (!locationId) return { data: [], error: null, count: 0 };
    return getMaintenanceDispatchesByLocation(
      client,
      companyId,
      locationId,
      args
    );
  }
} satisfies ListDefinition;

export const maintenanceSchedulesList = {
  key: "maintenance-schedules",
  gate: { "resources.schedules": "View" },
  ...MAINTENANCE_SCHEDULES_PAGING,
  query: async (
    client,
    companyId,
    { params, limit, cursor, exactCount, sorts, filters }
  ) => {
    const locationId = await resolveMaintenanceLocationId(
      client,
      companyId,
      params
    );
    if (!locationId) return { data: [], error: null, count: 0 };
    return getMaintenanceSchedulesByLocation(client, companyId, locationId, {
      search: params.get("search"),
      limit,
      cursor,
      exactCount,
      sorts,
      filters
    });
  }
} satisfies ListDefinition;

export const processesList = searchList({
  key: "processes",
  gate: { "resources.processes": "View" },
  paging: PROCESSES_PAGING,
  service: getProcesses,
  exportNames: { workCenters: "workCenter" },
  exportValues: {
    suppliers: (row) =>
      ((row.suppliers ?? []) as { name?: string | null }[])
        .map((supplier) => supplier.name)
        .filter(Boolean)
        .join(", ")
  }
});

export const suggestionsList = searchList({
  key: "suggestions",
  gate: { "resources.suggestions": "View" },
  paging: SUGGESTIONS_PAGING,
  service: getSuggestions,
  exportValues: { employee: (row) => row.employeeName }
});

export const trainingsList = searchList({
  key: "trainings",
  gate: { "resources.training": "View" },
  paging: TRAININGS_PAGING,
  service: getTrainings
});

export const workCentersList = searchList({
  key: "work-centers",
  gate: { "resources.workCenters": "View" },
  paging: WORK_CENTERS_PAGING,
  service: getWorkCenters
});

export const contractorsList = searchList({
  key: "contractors",
  gate: { "resources.abilities": "View" },
  paging: CONTRACTORS_PAGING,
  service: getContractors
});

/** The resources lists. Each entry follows `sales.server.ts`. */
export const resourcesLists: Record<string, ListDefinition> = {
  [abilitiesList.key]: abilitiesList,
  [contractorsList.key]: contractorsList,
  [failureModesList.key]: failureModesList,
  [locationsList.key]: locationsList,
  [maintenanceDispatchesList.key]: maintenanceDispatchesList,
  [maintenanceSchedulesList.key]: maintenanceSchedulesList,
  [processesList.key]: processesList,
  [suggestionsList.key]: suggestionsList,
  [trainingsList.key]: trainingsList,
  [workCentersList.key]: workCentersList
};
