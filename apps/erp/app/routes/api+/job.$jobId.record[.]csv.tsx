// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  PRODUCTION_RECORD_CSV_COLUMNS,
  productionRecordCsvRows
} from "@carbon/database/production-record";
import { CSV_CONTENT_TYPE, encodeCsv } from "@carbon/files/csv";
import type { LoaderFunctionArgs } from "react-router";
import { getProductionRecordDownload } from "~/utils/production-record.server";

export async function loader(args: LoaderFunctionArgs) {
  const {
    data: { jobReadableId, record, selected }
  } = await getProductionRecordDownload(args, "CSV");
  const status = selected?.status ?? "Live";
  const version = selected?.version ?? null;

  // Papaparse leaves the last row unterminated; a CSV file ends with a newline.
  const csv = `${encodeCsv(
    productionRecordCsvRows(record, { version, status }),
    {
      fields: [...PRODUCTION_RECORD_CSV_COLUMNS]
    }
  )}\r\n`;
  return new Response(csv, {
    headers: {
      "Content-Type": CSV_CONTENT_TYPE,
      "Content-Disposition": `attachment; filename=${jobReadableId}-production-record-${version ?? "live"}.csv`
    }
  });
}
