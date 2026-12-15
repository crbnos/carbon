// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Alert, AlertTitle } from "@carbon/react";
import type { ReactNode } from "react";
import { LuInfo, LuTriangleAlert } from "react-icons/lu";

type ReportNoticeProps = {
  variant: "info" | "warning";
  children: ReactNode;
};

/** What the reader has to know before reading the figures below it. */
const ReportNotice = ({ variant, children }: ReportNoticeProps) => (
  <Alert variant={variant}>
    {variant === "info" ? <LuInfo /> : <LuTriangleAlert />}
    <AlertTitle className="leading-4">{children}</AlertTitle>
  </Alert>
);

export default ReportNotice;
