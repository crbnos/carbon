// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What the MES pick label downloads share: who may download, the size asked
// for, and the read. Each route keeps only its format's own steps.

import { authorize } from "@carbon/auth/auth.server";
import type { Database } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { PICK_LABEL_REFUSALS } from "@carbon/database/pick-labels";
import { DEFAULT_PICK_LABEL_SIZE_ID } from "@carbon/documents/labels";
import {
  loadPickLabelDocument,
  type PickLabelDocument
} from "@carbon/lib/pick-label-document.server";
import { getLogger } from "@carbon/logger";
import { type LabelSize, labelSizes } from "@carbon/utils/labels";
import type { SupabaseClient } from "@supabase/supabase-js";

const log = getLogger("mes", "pick-label");

/** A download the person may make: the line, and the label size asked for. */
export type PickLabelDownload = {
  client: SupabaseClient<Database>;
  companyId: string;
  pickingListLineId: string;
  labelSize: LabelSize;
};

/**
 * Who may download a pick label, and at which size (`?labelSize`, 4" x 2" by
 * default). It needs the MES Picking screen and Inventory → Picking Lists, the
 * page that owns the line: the same page printing one needs. The line is then
 * read as the service role, so the download is the label a printer prints,
 * customer and picker included, whatever else the person may read.
 *
 * @throws a 400 Response for a label size it does not know.
 */
export async function authorizePickLabelDownload(
  request: Request,
  params: { id?: string }
): Promise<PickLabelDownload> {
  const { client, companyId } = await authorize(
    request,
    Permissions.all(
      Permissions.Mes.Picking.View,
      Permissions.Inventory.PickingLists.View
    ),
    { bypassRls: true }
  );

  const pickingListLineId = params.id;
  if (!pickingListLineId) throw new Error("Could not find id");

  const labelSizeId =
    new URL(request.url).searchParams.get("labelSize") ||
    DEFAULT_PICK_LABEL_SIZE_ID;
  const labelSize = labelSizes.find((size) => size.id === labelSizeId);
  if (!labelSize) {
    refusePickLabelSize(
      { companyId, pickingListLineId, labelSizeId },
      `Unknown label size ${labelSizeId}`
    );
  }

  return { client, companyId, pickingListLineId, labelSize };
}

/**
 * Logs a refused label size and throws its 400.
 *
 * @throws a 400 Response with `message`, always.
 */
export function refusePickLabelSize(
  download: {
    companyId: string;
    pickingListLineId: string;
    labelSizeId: string;
  },
  message: string
): never {
  log.warning("Refused a pick label download's label size", {
    ...download,
    message
  });
  throw new Response(message, { status: 400 });
}

/**
 * The line's pick label document.
 *
 * @throws a 500 Response when the line cannot be read, and a 404 naming why
 * when the line has no label.
 */
export async function requirePickLabelDocument({
  client,
  companyId,
  pickingListLineId
}: PickLabelDownload): Promise<PickLabelDocument> {
  const read = await loadPickLabelDocument(client, {
    pickingListLineId,
    companyId
  });
  if (read.error) {
    log.error("Failed to read the picking list line for a pick label", {
      companyId,
      pickingListLineId,
      error: read.error
    });
    throw new Response(
      `Could not read picking list line ${pickingListLineId}`,
      {
        status: 500
      }
    );
  }
  if (read.refusal) {
    throw new Response(`No pick label: ${PICK_LABEL_REFUSALS[read.refusal]}`, {
      status: 404
    });
  }
  return read.document;
}
