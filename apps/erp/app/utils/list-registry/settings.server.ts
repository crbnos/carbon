// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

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
  gate: { "settings.apiKeys": "Edit" },
  ...API_KEYS_PAGING,
  // The key hash never leaves the server: not to the page, not to an export.
  query: async (
    client,
    companyId,
    { params, limit, cursor, exactCount, sorts, filters }
  ) => {
    const result = await getApiKeys(client, companyId, {
      search: params.get("search"),
      limit,
      cursor,
      exactCount,
      sorts,
      filters
    });
    return {
      ...result,
      data: result.data?.map(({ keyHash: _keyHash, ...rest }) => rest) ?? null
    };
  },
  // The column counts the grants; the table's own `scopes` column is unused.
  exportValues: {
    scopes: (row: Omit<ApiKey, "keyHash">) => {
      const grants = (row.permission ?? []).filter(
        (grant) => grant.level !== "None"
      ).length;
      return grants === 0 ? "No Access" : `${grants} grants`;
    }
  }
} satisfies ListDefinition;

export const sequencesList = searchList({
  key: "sequences",
  gate: { "settings.sequences": "View" },
  paging: SEQUENCES_PAGING,
  service: getSequences
});

export const itemSerialSequencesList = searchList({
  key: "serial-numbers",
  gate: { "settings.serialNumbers": "View" },
  paging: ITEM_SERIAL_SEQUENCES_PAGING,
  service: getItemSerialSequences,
  // The stored timing; none means the company's default.
  exportValues: {
    serialNumberTiming: (row) => row.serialNumberTiming ?? "Company default"
  }
});

export const webhooksList = searchList({
  key: "webhooks",
  gate: { "settings.webhooks": "View" },
  paging: WEBHOOKS_PAGING,
  service: getWebhooks
});

export const customFieldTablesList = searchList({
  key: "custom-field-tables",
  gate: { "settings.customFields": "View" },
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
