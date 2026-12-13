// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { ONSHAPE_PROPERTIES, onshapePropertyField } from "@carbon/ee";
import { getOnshapeClient } from "@carbon/ee/onshape";
import { getLogger } from "@carbon/logger";
import { getReadableIdWithRevision } from "@carbon/utils/items";
import type {
  LoaderFunctionArgs,
  ShouldRevalidateFunction
} from "react-router";

const logger = getLogger("erp", "integrations-onshape-d-did-v-vid-e-eid-bom");

export const shouldRevalidate: ShouldRevalidateFunction = () => {
  return false;
};

// The shape of Onshape's BOM response this route reads. The client returns it
// untyped.
type BomHeader = { id: string; name: string; propertyName: string };
type BomRow = { headerIdToValue: Record<string, any> };

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, userId } = await authorize(request);

  const { did } = params;
  if (!did) {
    return {
      data: [],
      error: "Document ID is required"
    };
  }

  const { vid } = params;
  if (!vid) {
    return {
      data: [],
      error: "Version ID is required"
    };
  }

  const { eid } = params;
  if (!eid) {
    return {
      data: [],
      error: "Element ID is required"
    };
  }

  const result = await getOnshapeClient(client, companyId, userId);

  if (result.error !== null) {
    return {
      data: [],
      error: result.error
    };
  }

  const onshapeClient = result.client;

  try {
    const response = await onshapeClient.getBillOfMaterials(did, vid, eid);
    if (
      "headers" in response &&
      Array.isArray(response.headers) &&
      "rows" in response &&
      Array.isArray(response.rows)
    ) {
      // Transform the BOM data into a structured array of objects
      const headers: BomHeader[] = response.headers;
      const rows: BomRow[] = response.rows;

      // Create an array of objects where each object represents a row with properties named after headers
      const flattenedData = rows.map((row) => {
        const rowData: Record<string, any> = {};

        // Map each header to its corresponding value in the row
        headers.forEach((header) => {
          const value = row.headerIdToValue[header.id];
          // Onshape's own columns keep their default label whatever a BOM
          // template calls them: matched by id or property name, never label.
          const field = onshapePropertyField({
            id: header.id,
            propertyName: header.propertyName
          });
          // Some columns (e.g. Material) come back as an object carrying a
          // displayName rather than a plain string — unwrap those so the
          // flattened value is usable downstream (Revision, State, etc.).
          rowData[field ? ONSHAPE_PROPERTIES[field].label : header.name] =
            value && typeof value === "object"
              ? value.displayName || ""
              : value || "";
        });

        return rowData;
      });

      const uniquePartNumbers = new Set(
        flattenedData.map((row) =>
          getReadableIdWithRevision(
            row["Part number"] || row["Name"],
            row["Revision"]
          )
        )
      );

      let itemsMap: Map<
        string | null,
        {
          itemId: string;
          defaultMethodType: string | null;
          replenishmentSystem: string;
        }
      > | null = null;

      if (uniquePartNumbers.size) {
        const items = await client
          .from("item")
          .select(
            "id, readableId, readableIdWithRevision, defaultMethodType, replenishmentSystem"
          )
          .in("readableIdWithRevision", Array.from(uniquePartNumbers))
          .eq("companyId", companyId);

        itemsMap = new Map(
          items.data?.map((item) => [
            item.readableIdWithRevision,
            {
              itemId: item.id,
              defaultMethodType: item.defaultMethodType,
              replenishmentSystem: item.replenishmentSystem
            }
          ])
        );
      }

      const flattenedDataWithMetadata = flattenedData.map((row) => {
        const item = itemsMap?.get(
          getReadableIdWithRevision(
            row["Part number"] || row["Name"],
            row["Revision"]
          )
        );
        let replenishmentSystem = item?.replenishmentSystem;
        let defaultMethodType = item?.defaultMethodType;

        if (!replenishmentSystem) {
          if (row["Purchasing Level"] === "Purchased") {
            replenishmentSystem = "Buy";
          } else {
            replenishmentSystem = "Make";
          }
        }

        if (!defaultMethodType) {
          defaultMethodType =
            row["Purchasing Level"] === "Purchased"
              ? "Pull from Inventory"
              : "Make to Order";
        }

        return {
          index: row["Item"] ?? "",
          readableId: row["Part number"],
          revision: row["Revision"],
          readableIdWithRevision: getReadableIdWithRevision(
            row["Part number"],
            row["Revision"]
          ),
          name: row["Name"] || row["Description"] || row["Part number"] || "",
          id: item?.itemId ?? undefined,
          replenishmentSystem,
          defaultMethodType,
          quantity: row["Quantity"],
          level: row["Item"]?.toString().split(".").length ?? 1,
          data: row
        };
      });

      return {
        data: {
          rows: flattenedDataWithMetadata
        },
        error: null
      };
    }
    return {
      data: [],
      error: "No BOM data found"
    };
  } catch (error) {
    logger.error("Failed to load the BOM from Onshape", {
      did,
      vid,
      eid,
      error
    });
    return {
      data: [],
      error: error instanceof Error ? error.message : String(error)
    };
  }
}
