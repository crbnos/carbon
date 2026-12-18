// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { redirect, redirectBeforeLoaders } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { LoaderFunctionArgs } from "react-router";
import { MesEmptyState } from "#/components/MesEmptyState";
import { allowedQueues, QUEUES } from "#/utils/queues";

/** The first queue the person may open; with none, the page below. */
export async function loader({ request }: LoaderFunctionArgs) {
  const { permissions, companyId } = await authorize(request, {});
  const [first] = allowedQueues(permissions, companyId);
  return first ? redirect(QUEUES[first].to) : null;
}

export const middleware = [redirectBeforeLoaders(loader)];

export default function NoQueuesRoute() {
  const { t } = useLingui();
  return (
    <MesEmptyState
      className="flex-1 w-full h-[calc(100dvh-var(--header-height)*2-40px-var(--announcement-height,0px))]"
      title={t`No MES screens are shared with you. Ask your admin for access.`}
    />
  );
}
