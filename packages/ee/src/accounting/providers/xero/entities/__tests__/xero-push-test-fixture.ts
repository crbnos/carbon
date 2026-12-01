// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { vi } from "vitest";
import {
  accountMappingRows,
  fakeDatabase
} from "../../../../core/fake-database-test-fixture";
import { TAX_CODE_MAPPING_ENTITY_TYPE } from "../../../../core/tax-mapping";
import type { SyncContext } from "../../../../core/types";
import { jsonResponse, xeroProvider } from "../../../provider-test-fixture";
import type { Xero } from "../../models";
// The barrel registers the syncers a document's dependencies resolve through.
import "../../index";

type Row = Record<string, unknown>;

/** A tax-code mapping: `taxCodeId:direction` → the Xero TaxType and its rate. */
export const taxMapping = (
  entityId: string,
  externalId: string,
  externalRate: number
) => ({ entityId, externalId, externalRate });

/**
 * One syncer over stored rows and a real XeroProvider on a stubbed `fetch`.
 * Every mapping another company or provider holds names the wrong remote, so a
 * read that drops its scope sends it. `request` answers what `/TaxRates` and
 * `/Accounts` do not; unanswered, it fails the push.
 */
export function xeroPush<Local, Remote>(
  Syncer: new (context: SyncContext) => unknown,
  entityType: SyncContext["entityType"],
  options: {
    /** Carbon account id → the Xero code it maps to. */
    accounts?: Record<string, string>;
    taxMappings?: ReturnType<typeof taxMapping>[];
    /** Carbon records already in Xero, `type:id` → remote id. */
    linked?: Record<string, string>;
    taxRates?: Xero.TaxRate[];
    chart?: Row[];
    rows?: Record<string, Row[]>;
    request?: (method: string, url: string) => unknown;
  } = {}
) {
  const elsewhere = [
    { companyId: "company-2", integration: "xero" },
    { companyId: "company-1", integration: "quickbooks" }
  ];
  const own = { companyId: "company-1", integration: "xero" };
  const mappingRows = (scope: typeof own, remote: (id: string) => string) => [
    ...accountMappingRows(
      Object.fromEntries(
        Object.entries(options.accounts ?? {}).map(([id, code]) => [
          id,
          remote(code)
        ])
      ),
      scope.integration,
      scope.companyId
    ),
    ...(options.taxMappings ?? []).map(
      ({ entityId, externalId, externalRate }) => ({
        ...scope,
        entityType: TAX_CODE_MAPPING_ENTITY_TYPE,
        entityId,
        externalId: remote(externalId),
        metadata: { externalName: externalId, externalRate }
      })
    ),
    ...Object.entries(options.linked ?? {}).map(([key, externalId]) => ({
      ...scope,
      entityType: key.split(":")[0],
      entityId: key.split(":")[1],
      externalId: remote(externalId),
      metadata: null
    }))
  ];
  const db = fakeDatabase({
    company: [
      { id: "company-2", baseCurrencyCode: "GBP", companyGroupId: "group-2" },
      { id: "company-1", baseCurrencyCode: "USD", companyGroupId: "group-1" }
    ],
    ...options.rows,
    externalIntegrationMapping: [
      ...mappingRows(own, (id) => id),
      ...elsewhere.flatMap((scope) => mappingRows(scope, () => "elsewhere"))
    ]
  });
  const requests: { method: string; path: string }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = String(url).replace("https://api.xero.com/api.xro/2.0", "");
    requests.push({ method, path });
    if (path === "/TaxRates")
      return jsonResponse({
        TaxRates: (options.taxRates ?? []).map((rate) => ({
          Status: "ACTIVE",
          ...rate
        }))
      });
    if (path === "/Accounts")
      return jsonResponse({
        Accounts: (options.chart ?? []).map((account) => ({
          Status: "ACTIVE",
          ...account
        }))
      });
    const body = options.request?.(method, path);
    return body
      ? jsonResponse(body)
      : jsonResponse({ Message: "unexpected" }, 500);
  });
  const syncer = new Syncer({
    database: db.database,
    companyId: "company-1",
    provider: xeroProvider(),
    config: { enabled: true, direction: "two-way", owner: "carbon" },
    entityType
  }) as {
    mapToRemote(local: Local): Promise<Remote>;
    upsertRemote(data: unknown, localId: string): Promise<string>;
    upsertRemoteBatch(
      data: { localId: string; payload: unknown }[]
    ): Promise<unknown>;
    shouldSync(context: {
      direction: "push" | "pull";
      localEntity: Local;
      isFirstSync: boolean;
      entityId: string;
    }): boolean | string;
  };
  return {
    db,
    syncer,
    requests,
    map: (local: Local) => syncer.mapToRemote(local)
  };
}

/** Failure of a push that stops with a retryable Warning. */
export const warning = (errorCode: string, rest: Row = {}) => ({
  failure: { errorCode, warning: true, ...rest }
});
