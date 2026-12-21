// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { LoaderFunctionArgs } from "react-router";
import { getProductionRecordDownload } from "~/utils/production-record.server";

/** The production record as JSON; the record carries its own formatVersion. */
export async function loader(args: LoaderFunctionArgs) {
  const {
    data: { jobReadableId, record, selected }
  } = await getProductionRecordDownload(args, "JSON");
  const status = selected?.status ?? "Live";
  const version = selected?.version ?? null;

  const body = JSON.stringify(
    { jobId: jobReadableId, version, status, ...record },
    null,
    2
  );
  return new Response(body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename=${jobReadableId}-production-record-${version ?? "live"}.json`
    }
  });
}
