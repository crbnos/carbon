// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import type {
  PanelAssemblyLineInput,
  PanelItemRow,
  StandardSources
} from "@carbon/ee";
import {
  buildAssemblyLineStatuses,
  buildPartStatuses,
  describeBomPayload,
  externalIdForAssembly,
  externalIdForBomLine,
  hasIdentityOverride,
  identityValue,
  missingBomColumnsMessage,
  normalizeConfiguration,
  parseBomTree,
  parseProperties,
  sourceLabel,
  withIdentitySources
} from "@carbon/ee";
import type { OnshapeDocument } from "@carbon/ee/onshape";
import {
  getOnshapeClient,
  loadReleasedRevisions,
  loadStandardSources,
  ONSHAPE_V2_INTEGRATION_ID,
  OnshapeWVMType,
  onshapeFailure,
  selectInBatches
} from "@carbon/ee/onshape";
import { readPartProperties } from "@carbon/ee/onshape.server";
import { authorizePanel } from "@carbon/ee/onshape/panel-session.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";

// The root's own part number and name as Onshape stores them, spaces kept.
const ROOT_TEXT = { trim: false };

export const config = {
  runtime: "nodejs"
};

const logger = getLogger("erp", "integrations-onshape-panel-status");

/** Carbon status for the current Onshape element: its parts or its BOM. */
export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, userId } = await authorizePanel(
    request,
    Permissions.Parts.Parts.View
  );

  const url = new URL(request.url);
  const documentId = url.searchParams.get("documentId");
  const wv = url.searchParams.get("wv");
  const wvId = url.searchParams.get("wvId");
  const elementId = url.searchParams.get("elementId");
  // Part of every identity key: a configured part's part number depends on it.
  const configuration = normalizeConfiguration(
    url.searchParams.get("configuration")
  );

  if (
    !documentId ||
    !wvId ||
    !elementId ||
    (wv !== "w" && wv !== "v" && wv !== "m")
  ) {
    return data({ error: "Missing Onshape context" }, { status: 400 });
  }

  const onshape = await getOnshapeClient(
    getCarbonServiceRole(),
    companyId,
    userId,
    ONSHAPE_V2_INTEGRATION_ID
  );
  if (onshape.error || !onshape.client) {
    return data(
      { error: "Onshape is not connected for this company" },
      { status: 422 }
    );
  }

  const wvm =
    wv === "w"
      ? OnshapeWVMType.WORKSPACE
      : wv === "v"
        ? OnshapeWVMType.VERSION
        : OnshapeWVMType.MICROVERSION;
  const document: OnshapeDocument = { documentId, wvm, wvmId: wvId };

  let kind: "partstudio" | "assembly" | "other";
  try {
    const elements = await onshape.client.getElementsIn(document);
    const element = elements.find((e) => e.id === elementId);
    kind =
      element?.elementType === "ASSEMBLY"
        ? "assembly"
        : element?.elementType === "PARTSTUDIO"
          ? "partstudio"
          : "other";
  } catch (error) {
    const failure = onshapeFailure(error);
    return data(failure.body, { status: failure.status });
  }

  if (kind === "other") {
    return data({ kind }, { headers: { "Cache-Control": "no-store" } });
  }

  // The company's choice of property for part number, revision, Item, …
  let sources: StandardSources;
  try {
    sources = await loadStandardSources(getCarbonServiceRole(), companyId);
  } catch (error) {
    logger.error("Failed to read the Onshape property map", {
      companyId,
      error
    });
    return data(
      { error: "Failed to read the Onshape property map" },
      { status: 500 }
    );
  }

  if (kind === "assembly") {
    let bom: unknown;
    try {
      bom = await onshape.client.getBillOfMaterialsIn(
        document,
        elementId,
        configuration
      );
    } catch (error) {
      const failure = onshapeFailure(error, "bom");
      return data(failure.body, { status: failure.status });
    }

    const {
      root: bomRoot,
      lines,
      missingColumns,
      blankColumns
    } = parseBomTree(bom, sources);
    // Without its required columns every line would read "Not in Carbon".
    if (missingColumns.length > 0) {
      const diagnostics = {
        request: { documentId, wv, wvId, elementId, configuration },
        onshapeApi: onshape.client.apiOrigin,
        missingColumns,
        bom: describeBomPayload(bom)
      };
      logger.warning("Onshape BOM is missing required columns", {
        companyId,
        ...diagnostics
      });
      return data(
        {
          error: missingBomColumnsMessage(missingColumns, blankColumns),
          diagnostics
        },
        { status: 422 }
      );
    }
    let rootPartNumber = bomRoot?.partNumber ?? null;
    let rootName = bomRoot?.name ?? null;
    // Non-fatal: the BOM itself read fine.
    let rootIdentityUnavailable = false;
    try {
      const metadata = await onshape.client.getElementMetadata(
        document,
        elementId,
        configuration
      );
      const properties = parseProperties(metadata);
      rootPartNumber =
        identityValue(properties, "partNumber", sources, ROOT_TEXT) ??
        rootPartNumber;
      rootName =
        identityValue(properties, "name", sources, ROOT_TEXT) ?? rootName;
    } catch {
      rootIdentityUnavailable = true;
    }
    const flat: PanelAssemblyLineInput[] = [];
    const walk = (nodes: ReturnType<typeof parseBomTree>["lines"]) => {
      for (const node of nodes) {
        flat.push({
          index: node.index,
          level: node.level,
          partNumber: node.partNumber,
          name: node.name,
          quantity: node.quantity,
          itemSource: node.itemSource
        });
        walk(node.children);
      }
    };
    walk(lines);

    const partNumbers = [
      ...new Set(
        [rootPartNumber, ...flat.map((l) => l.partNumber)].filter(
          (n): n is string => !!n
        )
      )
    ];
    // A child's mapping is keyed by the part studio it came from, not by this
    // assembly element, so the lookup is over the lines' own source keys.
    const lineExternalIds = [
      ...new Set(
        flat
          .map((line) => externalIdForBomLine(line.itemSource))
          .filter((id): id is string => !!id)
      )
    ];

    const [rootMapping, lineMappings, items] = await Promise.all([
      client
        .from("externalIntegrationMapping")
        .select("entityId, externalId, lastSyncedAt")
        .eq("companyId", companyId)
        .eq("integration", ONSHAPE_V2_INTEGRATION_ID)
        .eq("entityType", "item")
        .eq(
          "externalId",
          externalIdForAssembly(documentId, elementId, configuration)
        )
        .maybeSingle(),
      selectInBatches(lineExternalIds, (batch) =>
        client
          .from("externalIntegrationMapping")
          .select("entityId, externalId, lastSyncedAt")
          .eq("companyId", companyId)
          .eq("integration", ONSHAPE_V2_INTEGRATION_ID)
          .eq("entityType", "item")
          .in("externalId", batch)
      ),
      selectInBatches(partNumbers, (batch) =>
        client
          .from("item")
          .select("id, readableId, revision, name")
          .eq("companyId", companyId)
          .in("readableId", batch)
      )
    ]);

    if (lineMappings.error || rootMapping.error || items.error) {
      return data(
        {
          error: "Carbon couldn't read its items for this assembly. Try again."
        },
        { status: 500 }
      );
    }

    // entityId has no foreign key, so a mapping can outlive its item. Load the
    // mapped items to tell a live link from a stale row.
    const assemblyItems = (items.data ?? []) as PanelItemRow[];
    const mappedItemIds = [
      ...new Set(
        [
          ...(lineMappings.data ?? []),
          ...(rootMapping.data ? [rootMapping.data] : [])
        ]
          .map((m) => m.entityId)
          .filter((id) => !assemblyItems.some((i) => i.id === id))
      )
    ];
    const mappedResult = await selectInBatches(mappedItemIds, (batch) =>
      client
        .from("item")
        .select("id, readableId, revision, name")
        .eq("companyId", companyId)
        .in("id", batch)
    );
    if (mappedResult.error) {
      return data(
        {
          error: "Carbon couldn't read its items for this assembly. Try again."
        },
        { status: 500 }
      );
    }
    const mappedItems = mappedResult.data as PanelItemRow[];
    const allItems = [...assemblyItems, ...mappedItems];
    let released: Awaited<ReturnType<typeof loadReleasedRevisions>>;
    try {
      released = await loadReleasedRevisions(client, companyId, assemblyItems);
    } catch {
      return data(
        {
          error: "Carbon couldn't read its items for this assembly. Try again."
        },
        { status: 500 }
      );
    }

    const itemByReadableId = new Map(
      assemblyItems.map((i) => [i.readableId, i])
    );
    const rootItem = rootPartNumber
      ? itemByReadableId.get(rootPartNumber)
      : undefined;
    const rootLinkedItem = rootMapping.data
      ? allItems.find((i) => i.id === rootMapping.data?.entityId)
      : undefined;
    const rootReleased = rootPartNumber
      ? released.get(rootPartNumber)
      : undefined;

    return data(
      {
        kind,
        assembly: {
          root: {
            partNumber: rootPartNumber,
            partNumberSource: sourceLabel("partNumber", sources),
            name: rootName,
            identityUnavailable: rootIdentityUnavailable,
            state: rootReleased
              ? ("released" as const)
              : rootLinkedItem
                ? ("linked" as const)
                : rootItem
                  ? ("matched" as const)
                  : ("missing" as const),
            itemId:
              rootReleased?.itemId ??
              rootLinkedItem?.id ??
              rootItem?.id ??
              null,
            ...(rootReleased
              ? { releasedRevision: rootReleased.revision }
              : {}),
            lastSyncedAt:
              rootLinkedItem && !rootReleased
                ? (rootMapping.data?.lastSyncedAt ?? null)
                : null
          },
          lines: buildAssemblyLineStatuses({
            lines: flat,
            mappings: lineMappings.data ?? [],
            items: allItems,
            released
          })
        }
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  let parts: Awaited<ReturnType<typeof onshape.client.getPartsInElement>>;
  try {
    parts = await onshape.client.getPartsInElement(
      document,
      elementId,
      configuration
    );
    // A part number from another property: one metadata read, only then.
    if (hasIdentityOverride(sources)) {
      parts = withIdentitySources(
        parts,
        await readPartProperties(
          onshape.client,
          document,
          elementId,
          parts.filter((part) => !part.isHidden).map((part) => part.partId),
          configuration
        ),
        sources
      );
    }
  } catch (error) {
    const failure = onshapeFailure(error);
    return data(failure.body, { status: failure.status });
  }

  const [mappings, matches] = await Promise.all([
    client
      .from("externalIntegrationMapping")
      .select("entityId, externalId, lastSyncedAt")
      .eq("companyId", companyId)
      .eq("integration", ONSHAPE_V2_INTEGRATION_ID)
      .eq("entityType", "item")
      .like("externalId", `${documentId}:${elementId}:%`),
    (async () => {
      const partNumbers = parts
        .map((p) => p.partNumber)
        .filter((n): n is string => !!n);
      return selectInBatches(partNumbers, (batch) =>
        client
          .from("item")
          .select("id, readableId, revision, name")
          .eq("companyId", companyId)
          .in("readableId", batch)
      );
    })()
  ]);

  if (mappings.error || matches.error) {
    return data(
      {
        error: "Carbon couldn't read its items for these parts. Try again."
      },
      { status: 500 }
    );
  }

  const mappedItemIds = (mappings.data ?? [])
    .map((m) => m.entityId)
    .filter((id) => !(matches.data ?? []).some((i) => i.id === id));
  const mappedResult = await selectInBatches(mappedItemIds, (batch) =>
    client
      .from("item")
      .select("id, readableId, revision, name")
      .eq("companyId", companyId)
      .in("id", batch)
  );
  if (mappedResult.error) {
    return data(
      {
        error: "Carbon couldn't read its items for these parts. Try again."
      },
      { status: 500 }
    );
  }
  const mappedItems = mappedResult.data as PanelItemRow[];
  let released: Awaited<ReturnType<typeof loadReleasedRevisions>>;
  try {
    released = await loadReleasedRevisions(
      client,
      companyId,
      (matches.data ?? []) as PanelItemRow[]
    );
  } catch {
    return data(
      {
        error: "Carbon couldn't read its items for these parts. Try again."
      },
      { status: 500 }
    );
  }

  const statuses = buildPartStatuses({
    documentId,
    elementId,
    configuration,
    parts,
    mappings: mappings.data ?? [],
    items: [...((matches.data ?? []) as PanelItemRow[]), ...mappedItems],
    released
  });

  return data(
    { kind, parts: statuses },
    { headers: { "Cache-Control": "no-store" } }
  );
}
