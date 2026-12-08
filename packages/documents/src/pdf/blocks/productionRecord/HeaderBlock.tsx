// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Header } from "../../components";
import type { ProductionRecordPdfData } from "./types";

/** The footer, not the header, carries the job and version. */
export function HeaderBlock({ data }: { data: ProductionRecordPdfData }) {
  return (
    <Header
      company={data.company}
      title={data.documentTitle}
      locale={data.locale}
      options={data.headerOptions}
    />
  );
}
