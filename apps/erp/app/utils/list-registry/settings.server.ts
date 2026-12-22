// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  API_KEYS_PAGING,
  CUSTOM_FIELD_TABLES_PAGING,
  getApiKeys,
  getCustomFieldsTables,
  getItemSerialSequences,
  getSequences,
  getWebhooks,
  ITEM_SERIAL_SEQUENCES_PAGING,
  SEQUENCES_PAGING,
  WEBHOOKS_PAGING
} from "~/modules/settings/settings.service";
import type { ApiKey } from "~/modules/settings/types";
import type { ListDefinition } from "./index.server";
import { searchList } from "./index.server";

export const apiKeysList = {
  key: "api-keys",
  gate: Permissions.Settings.ApiKeys.Edit,
  ...API_KEYS_PAGING,
  query: (
    client,
    companyId,
    { params, limit, cursor, exactCount, sorts, filters }
  ) =>
    getApiKeys(client, companyId, {
      search: params.get("search"),
      limit,
      cursor,
      exactCount,
      sorts,
      filters
    }),
  // The column counts the grants; the table's own `scopes` column is unused.
  exportValues: {
    scopes: (row: ApiKey) => {
      const grants = (row.permission ?? []).filter(
        (grant) => grant.level !== "None"
      ).length;
      return grants === 0 ? "No Access" : `${grants} grants`;
    }
  }
} satisfies ListDefinition;

export const sequencesList = searchList({
  key: "sequences",
  gate: Permissions.Settings.Sequences.View,
  paging: SEQUENCES_PAGING,
  service: getSequences
});

export const itemSerialSequencesList = searchList({
  key: "serial-numbers",
  gate: Permissions.Settings.SerialNumbers.View,
  paging: ITEM_SERIAL_SEQUENCES_PAGING,
  service: getItemSerialSequences,
  // The stored timing; none means the company's default.
  exportValues: {
    serialNumberTiming: (row) => row.serialNumberTiming ?? "Company default"
  }
});

export const webhooksList = searchList({
  key: "webhooks",
  gate: Permissions.Settings.Webhooks.View,
  paging: WEBHOOKS_PAGING,
  service: getWebhooks
});

export const customFieldTablesList = searchList({
  key: "custom-field-tables",
  gate: Permissions.Settings.CustomFields.View,
  paging: CUSTOM_FIELD_TABLES_PAGING,
  service: getCustomFieldsTables
});

/** The settings lists. Each entry follows `sales.server.ts`. */
export const settingsLists: Record<string, ListDefinition> = {
  [apiKeysList.key]: apiKeysList,
  [customFieldTablesList.key]: customFieldTablesList,
  [sequencesList.key]: sequencesList,
  [itemSerialSequencesList.key]: itemSerialSequencesList,
  [webhooksList.key]: webhooksList
};
